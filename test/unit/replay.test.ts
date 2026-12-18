import { describe, expect, test } from 'bun:test';
import { effectsOnRoute, recordThread, resumeThread, shapeOf } from '../../src/core/replay';
import type { GraphSpec, NodeSpec, ThreadRecording } from '../../src/core/types';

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

function manualRecording(next = 'approver', values: Record<string, unknown> = {}): ThreadRecording {
  return {
    threadId: 't1',
    checkpoint: {
      next,
      values: values.plan === undefined ? { plan: 'planner', items: ['planner'] } : values,
    },
    executionLog: [{ node: 'planner', firedEffects: [] }],
    recordedAt: '2026-12-17T00:00:00.000Z',
  };
}

describe('recordThread', () => {
  test('pauses at the interrupt node', async () => {
    const recording = await recordThread(baseSpec(), { threadId: 't-rec' });
    expect(recording.checkpoint.next).toBe('approver');
  });
  test('last completed node stamps scalar fields', async () => {
    const recording = await recordThread(baseSpec(), { threadId: 't-rec' });
    expect(recording.checkpoint.values.plan).toBe('planner');
  });
  test('append fields accumulate executed node names', async () => {
    const recording = await recordThread(baseSpec(), { threadId: 't-rec' });
    expect(recording.checkpoint.values.items).toEqual(['planner']);
  });
  test('execution log lists the completed nodes', async () => {
    const recording = await recordThread(baseSpec(), { threadId: 't-rec' });
    expect(recording.executionLog.map((entry) => entry.node)).toEqual(['planner']);
  });
  test('respects a provided thread id', async () => {
    const recording = await recordThread(baseSpec(), { threadId: 't-custom' });
    expect(recording.threadId).toBe('t-custom');
  });
  test('records an ISO timestamp', async () => {
    const recording = await recordThread(baseSpec());
    expect(Number.isNaN(Date.parse(recording.recordedAt))).toBe(false);
  });
  test('a graph without interrupts completes with an empty next', async () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    spec.nodes.approver = makeNode('Waits for human approval');
    const recording = await recordThread(spec, { threadId: 't-rec' });
    expect(recording.checkpoint.next).toBe('');
  });
  test('pre gate effect keys land in the log', async () => {
    const spec: GraphSpec = {
      nodes: {
        planner: makeNode('Drafts the payment plan'),
        charger: makeNode('Charges the payment method', ['order-pay-x']),
        approver: makeNode('Waits for human approval', [], true),
      },
      edges: [
        { from: 'planner', to: 'charger' },
        { from: 'charger', to: 'approver' },
      ],
      stateFields: [{ name: 'plan', type: 'string' }],
      startNode: 'planner',
      endNode: 'approver',
    };
    const recording = await recordThread(spec, { threadId: 't-rec' });
    expect(recording.executionLog).toEqual([
      { node: 'planner', firedEffects: [] },
      { node: 'charger', firedEffects: ['order-pay-x'] },
    ]);
  });
});

describe('resumeThread', () => {
  test('an unchanged spec resumes cleanly', async () => {
    const recording = await recordThread(baseSpec(), { threadId: 't1' });
    const outcome = await resumeThread(baseSpec(), recording, ['order-pay-x', 'order-email-x']);
    expect(outcome.resumed).toBe(true);
  });
  test('a clean resume completes', async () => {
    const recording = await recordThread(baseSpec(), { threadId: 't1' });
    const outcome = await resumeThread(baseSpec(), recording);
    expect(outcome.completed).toBe(true);
  });
  test('a clean resume pauses at the recorded node', async () => {
    const recording = await recordThread(baseSpec(), { threadId: 't1' });
    const outcome = await resumeThread(baseSpec(), recording);
    expect(outcome.pauseNode).toBe('approver');
  });
  test('a clean resume has no reexecutions', async () => {
    const recording = await recordThread(baseSpec(), { threadId: 't1' });
    const outcome = await resumeThread(baseSpec(), recording);
    expect(outcome.reexecutions).toEqual([]);
  });
  test('a clean resume has no divergences', async () => {
    const recording = await recordThread(baseSpec(), { threadId: 't1' });
    const outcome = await resumeThread(baseSpec(), recording, ['order-pay-x', 'order-email-x']);
    expect(outcome.divergences).toEqual([]);
  });
  test('post resume effect keys are reported', async () => {
    const recording = await recordThread(baseSpec(), { threadId: 't1' });
    const outcome = await resumeThread(baseSpec(), recording);
    expect(outcome.firedPostResume).toEqual(['order-pay-x', 'order-email-x']);
  });
  test('a missing recorded field blocks the resume', async () => {
    const spec = baseSpec();
    spec.stateFields = [{ name: 'plan', type: 'string' }];
    const outcome = await resumeThread(spec, manualRecording());
    expect(outcome.blocked).toBe(true);
    expect(outcome.resumed).toBe(false);
  });
  test('the missing field message names the field', async () => {
    const spec = baseSpec();
    spec.stateFields = [{ name: 'plan', type: 'string' }];
    const outcome = await resumeThread(spec, manualRecording());
    expect(outcome.divergences[0]).toBe('state field items missing from new spec');
  });
  test('a declared type against a recorded shape conflict blocks', async () => {
    const spec = baseSpec();
    spec.stateFields = [
      { name: 'plan', type: 'string' },
      { name: 'items', type: 'string' },
    ];
    const outcome = await resumeThread(spec, manualRecording());
    expect(outcome.blocked).toBe(true);
    expect(outcome.divergences[0]).toBe(
      'state field items declares type string but the recorded value has shape array',
    );
  });
  test('a blocked replay reports no pause node', async () => {
    const spec = baseSpec();
    spec.stateFields = [{ name: 'plan', type: 'string' }];
    const outcome = await resumeThread(spec, manualRecording());
    expect(outcome.pauseNode).toBeNull();
    expect(outcome.completed).toBe(false);
  });
  test('a removed resume node stalls the replay', async () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.approver;
    spec.nodes.reviewer = makeNode('Waits for human approval', [], true);
    spec.edges = [
      { from: 'planner', to: 'reviewer' },
      { from: 'reviewer', to: 'charger' },
      { from: 'charger', to: 'emailer' },
    ];
    const outcome = await resumeThread(spec, manualRecording());
    expect(outcome.resumed).toBe(false);
    expect(outcome.completed).toBe(false);
  });
  test('the stall message names checkpoint.next', async () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.approver;
    spec.nodes.reviewer = makeNode('Waits for human approval', [], true);
    spec.edges = [
      { from: 'planner', to: 'reviewer' },
      { from: 'reviewer', to: 'charger' },
      { from: 'charger', to: 'emailer' },
    ];
    const outcome = await resumeThread(spec, manualRecording());
    expect(outcome.divergences.join(' ')).toContain(
      'checkpoint.next names a node absent from the new spec',
    );
  });
  test('the stall reports where reconstruction paused', async () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.approver;
    spec.nodes.reviewer = makeNode('Waits for human approval', [], true);
    spec.edges = [
      { from: 'planner', to: 'reviewer' },
      { from: 'reviewer', to: 'charger' },
      { from: 'charger', to: 'emailer' },
    ];
    const outcome = await resumeThread(spec, manualRecording());
    expect(outcome.pauseNode).toBe('reviewer');
  });
  test('a reducer change surfaces a shape divergence', async () => {
    const spec = baseSpec();
    spec.stateFields = [
      { name: 'plan', type: 'string' },
      { name: 'items', type: 'array', reducer: 'lastValue' },
    ];
    const outcome = await resumeThread(spec, manualRecording());
    expect(outcome.divergences).toContain(
      'reducer changed for field items: recorded array but final string',
    );
  });
  test('an unfired expected key yields missing side effect', async () => {
    const recording = await recordThread(baseSpec(), { threadId: 't1' });
    const outcome = await resumeThread(baseSpec(), recording, [
      'order-pay-x',
      'order-email-x',
      'order-ship-x',
    ]);
    expect(outcome.divergences).toEqual(['missing side effect: order-ship-x']);
  });
  test('every unfired expected key is listed', async () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.charger;
    delete spec.nodes.emailer;
    spec.edges = [{ from: 'planner', to: 'approver' }];
    spec.endNode = 'approver';
    const recording = await recordThread(baseSpec(), { threadId: 't1' });
    const outcome = await resumeThread(spec, recording, ['order-pay-x', 'order-email-x']);
    expect(outcome.divergences).toEqual([
      'missing side effect: order-pay-x',
      'missing side effect: order-email-x',
    ]);
  });
  test('a rerun effect becomes a reexecution (the double payment catch)', async () => {
    const old: GraphSpec = {
      nodes: {
        planner: makeNode('Drafts the payment plan'),
        charger: makeNode('Charges the payment method', ['order-pay-x']),
        approver: makeNode('Waits for human approval', [], true),
      },
      edges: [
        { from: 'planner', to: 'charger' },
        { from: 'charger', to: 'approver' },
      ],
      stateFields: [{ name: 'plan', type: 'string' }],
      startNode: 'planner',
      endNode: 'approver',
    };
    const now: GraphSpec = {
      nodes: {
        planner: makeNode('Drafts the payment plan'),
        approver: makeNode('Waits for human approval', [], true),
        charger: makeNode('Charges the payment method', ['order-pay-x']),
      },
      edges: [
        { from: 'planner', to: 'approver' },
        { from: 'approver', to: 'charger' },
      ],
      stateFields: [{ name: 'plan', type: 'string' }],
      startNode: 'planner',
      endNode: 'charger',
    };
    const recording = await recordThread(old, { threadId: 't-pay' });
    const outcome = await resumeThread(
      now,
      recording,
      effectsOnRoute(old, recording.checkpoint.next),
    );
    expect(outcome.reexecutions).toEqual(['order-pay-x']);
  });
  test('first time fires are not reexecutions', async () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.charger;
    spec.edges = [
      { from: 'planner', to: 'approver' },
      { from: 'approver', to: 'emailer' },
    ];
    const recording = await recordThread(baseSpec(), { threadId: 't1' });
    const outcome = await resumeThread(spec, recording, ['order-email-x']);
    expect(outcome.reexecutions).toEqual([]);
    expect(outcome.firedPostResume).toEqual(['order-email-x']);
  });
  test('a recording that never paused is blocked', async () => {
    const outcome = await resumeThread(baseSpec(), manualRecording(''));
    expect(outcome.blocked).toBe(true);
    expect(outcome.divergences[0]).toBe('recording is not paused: checkpoint.next is empty');
  });
});

describe('effectsOnRoute', () => {
  test('collects keys along the chain', () => {
    expect(effectsOnRoute(baseSpec(), 'approver')).toEqual(['order-pay-x', 'order-email-x']);
  });
  test('includes the from node effects', () => {
    expect(effectsOnRoute(baseSpec(), 'charger')).toEqual(['order-pay-x', 'order-email-x']);
  });
  test('follows branches in alphabetical order', () => {
    const spec: GraphSpec = {
      nodes: {
        gate: makeNode('Gate', [], true),
        bnode: makeNode('B', ['eff-b']),
        anode: makeNode('A', ['eff-a']),
        tail: makeNode('Tail', ['eff-tail']),
      },
      edges: [
        { from: 'gate', to: 'bnode' },
        { from: 'gate', to: 'anode' },
        { from: 'anode', to: 'tail' },
      ],
      stateFields: [{ name: 'plan', type: 'string' }],
      startNode: 'gate',
      endNode: 'tail',
    };
    expect(effectsOnRoute(spec, 'gate')).toEqual(['eff-a', 'eff-tail', 'eff-b']);
  });
  test('survives cycles', () => {
    const spec: GraphSpec = {
      nodes: {
        a: makeNode('A', ['eff-a']),
        b: makeNode('B', ['eff-b']),
      },
      edges: [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'a' },
      ],
      stateFields: [{ name: 'plan', type: 'string' }],
      startNode: 'a',
      endNode: 'b',
    };
    expect(effectsOnRoute(spec, 'a')).toEqual(['eff-a', 'eff-b']);
  });
  test('an unknown from node yields no keys', () => {
    expect(effectsOnRoute(baseSpec(), 'ghost')).toEqual([]);
  });
});

describe('shapeOf', () => {
  test('classifies arrays', () => {
    expect(shapeOf(['a'])).toBe('array');
    expect(shapeOf([])).toBe('array');
  });
  test('classifies primitives', () => {
    expect(shapeOf('x')).toBe('string');
    expect(shapeOf(1)).toBe('number');
    expect(shapeOf(true)).toBe('boolean');
    expect(shapeOf(null)).toBe('object');
  });
});
