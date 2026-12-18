import { describe, expect, test } from 'bun:test';
import { describeReplay, runGuard } from '../../src/core/guard';
import { recordThread } from '../../src/core/replay';
import type { GraphSpec, NodeSpec, ReplayOutcome, ThreadRecording } from '../../src/core/types';

function makeNode(description: string, effects: string[] = [], interrupts = false): NodeSpec {
  const spec: NodeSpec = {
    description,
    sideEffects: effects.map((idempotencyKey) => ({ idempotencyKey })),
  };
  if (interrupts) spec.interrupts = true;
  return spec;
}

function baseSpec(): GraphSpec {
  return {
    nodes: {
      planner: makeNode('Drafts the payment plan'),
      approver: makeNode('Waits for human approval', [], true),
      charger: makeNode('Charges the payment method', ['order-pay-x']),
      emailer: makeNode('Sends the confirmation email', ['order-email-x']),
    },
    edges: [
      { from: 'planner', to: 'approver' },
      { from: 'approver', to: 'charger' },
      { from: 'charger', to: 'emailer' },
    ],
    stateFields: [
      { name: 'plan', type: 'string' },
      { name: 'items', type: 'array', reducer: 'append' },
    ],
    startNode: 'planner',
    endNode: 'emailer',
  };
}

async function recording(next = 'approver', threadId = 't1'): Promise<ThreadRecording> {
  return {
    threadId,
    checkpoint: { next, values: { plan: 'planner', items: ['planner'] } },
    executionLog: [{ node: 'planner', firedEffects: [] }],
    recordedAt: '2026-12-17T00:00:00.000Z',
  };
}

describe('runGuard', () => {
  test('safe changes pass with zero replays', async () => {
    const spec = baseSpec();
    spec.stateFields = [...spec.stateFields, { name: 'note', type: 'string' }];
    const outcome = await runGuard(baseSpec(), spec, [await recording()]);
    expect(outcome.status).toBe('PASS');
    expect(outcome.replays).toEqual([]);
  });
  test('the pass summary reports safe changes and zero forced replays', async () => {
    const spec = baseSpec();
    spec.stateFields = [...spec.stateFields, { name: 'note', type: 'string' }];
    const outcome = await runGuard(baseSpec(), spec, []);
    expect(outcome.summary).toBe('GUARD: PASS — 1 safe changes, 0 forced replays');
  });
  test('a pass emits no per thread lines', async () => {
    const spec = baseSpec();
    spec.stateFields = [...spec.stateFields, { name: 'note', type: 'string' }];
    const outcome = await runGuard(baseSpec(), spec, [await recording()]);
    expect(outcome.threadLines).toEqual([]);
  });
  test('no changes at all still passes', async () => {
    const outcome = await runGuard(baseSpec(), baseSpec(), []);
    expect(outcome.summary).toBe('GUARD: PASS — 0 safe changes, 0 forced replays');
  });
  test('breaking changes fail', async () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.charger;
    spec.edges = [
      { from: 'planner', to: 'approver' },
      { from: 'approver', to: 'emailer' },
    ];
    const outcome = await runGuard(baseSpec(), spec, [await recording()]);
    expect(outcome.status).toBe('FAIL');
    expect(outcome.breakingCount).toBeGreaterThan(0);
  });
  test('every recording is replayed once', async () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.charger;
    spec.edges = [
      { from: 'planner', to: 'approver' },
      { from: 'approver', to: 'emailer' },
    ];
    const outcome = await runGuard(baseSpec(), spec, [
      await recording('approver', 't1'),
      await recording('approver', 't2'),
    ]);
    expect(outcome.replays).toHaveLength(2);
    expect(outcome.replays.map((r) => r.threadId)).toEqual(['t1', 't2']);
  });
  test('thread lines start with the thread prefix', async () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.charger;
    spec.edges = [
      { from: 'planner', to: 'approver' },
      { from: 'approver', to: 'emailer' },
    ];
    const outcome = await runGuard(baseSpec(), spec, [await recording('approver', 't1')]);
    expect(outcome.threadLines[0]?.startsWith('thread t1: ')).toBe(true);
  });
  test('a blocked replay line says BLOCKED', async () => {
    const spec = baseSpec();
    spec.stateFields = [{ name: 'plan', type: 'string' }];
    const outcome = await runGuard(baseSpec(), spec, [await recording('approver', 't1')]);
    expect(outcome.threadLines[0]).toContain('BLOCKED');
    expect(outcome.threadLines[0]).toContain('state field items missing from new spec');
  });
  test('a stalled replay line says STALL', async () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.approver;
    spec.nodes.reviewer = makeNode('Waits for human approval', [], true);
    spec.edges = [
      { from: 'planner', to: 'reviewer' },
      { from: 'reviewer', to: 'charger' },
      { from: 'charger', to: 'emailer' },
    ];
    const outcome = await runGuard(baseSpec(), spec, [await recording('approver', 't1')]);
    expect(outcome.threadLines[0]).toContain('STALL');
  });
  test('a resumed line reports the reexecution count', async () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.charger;
    spec.edges = [
      { from: 'planner', to: 'approver' },
      { from: 'approver', to: 'emailer' },
    ];
    const outcome = await runGuard(baseSpec(), spec, [await recording('approver', 't1')]);
    expect(outcome.threadLines[0]).toContain('resumed, reexecutions=0');
    expect(outcome.threadLines[0]).toContain('missing side effect: order-pay-x');
  });
  test('breaking with no recordings fails with zero replays', async () => {
    const spec = baseSpec();
    spec.stateFields = [{ name: 'plan', type: 'string' }];
    const outcome = await runGuard(baseSpec(), spec, []);
    expect(outcome.status).toBe('FAIL');
    expect(outcome.replays).toHaveLength(0);
    expect(outcome.summary).toBe('GUARD: FAIL — 1 breaking, 0 safe changes, 0 replays');
  });
  test('mixed verdicts are counted separately', async () => {
    const spec = baseSpec();
    spec.stateFields = [...spec.stateFields, { name: 'note', type: 'string' }];
    spec.edges = [
      { from: 'planner', to: 'approver' },
      { from: 'approver', to: 'emailer' },
      { from: 'charger', to: 'emailer' },
    ];
    const outcome = await runGuard(baseSpec(), spec, []);
    expect(outcome.breakingCount).toBe(1);
    expect(outcome.safeCount).toBe(1);
    expect(outcome.summary).toBe('GUARD: FAIL — 1 breaking, 1 safe changes, 0 replays');
  });
  test('recordThread based guard run stays consistent', async () => {
    const real = await recordThread(baseSpec(), { threadId: 't-live' });
    const outcome = await runGuard(baseSpec(), baseSpec(), [real]);
    expect(outcome.status).toBe('PASS');
    expect(outcome.verdicts).toEqual([]);
  });
});

describe('describeReplay', () => {
  test('blocked outcomes render their divergences', () => {
    const outcome: ReplayOutcome = {
      threadId: 't1',
      blocked: true,
      resumed: false,
      completed: false,
      pauseNode: null,
      reexecutions: [],
      firedPostResume: [],
      divergences: ['a problem'],
    };
    expect(describeReplay(outcome)).toBe('BLOCKED — a problem');
  });
  test('clean resumes render none for divergences', () => {
    const outcome: ReplayOutcome = {
      threadId: 't1',
      blocked: false,
      resumed: true,
      completed: true,
      pauseNode: 'approver',
      reexecutions: [],
      firedPostResume: [],
      divergences: [],
    };
    expect(describeReplay(outcome)).toBe('resumed, reexecutions=0, divergences=none');
  });
});
