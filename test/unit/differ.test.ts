import { describe, expect, test } from 'bun:test';
import { diff, reaches } from '../../src/core/differ';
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

function recordingFor(next = 'approver', threadId = 't1'): ThreadRecording {
  return {
    threadId,
    checkpoint: { next, values: { plan: 'planner', items: ['planner'] } },
    executionLog: [{ node: 'planner', firedEffects: [] }],
    recordedAt: '2026-12-17T00:00:00.000Z',
  };
}

function kinds(spec: GraphSpec): string[] {
  return Object.keys(spec.nodes);
}

describe('differ reflexivity', () => {
  test('diff of identical specs is empty', () => {
    expect(diff(baseSpec(), baseSpec(), { recordings: [] })).toEqual([]);
  });
  test('explicit lastValue reducers do not break reflexivity', () => {
    const a = baseSpec();
    const b = baseSpec();
    for (const field of b.stateFields) if (field.reducer === undefined) field.reducer = 'lastValue';
    expect(diff(a, b, { recordings: [] })).toEqual([]);
  });
  test('reflexivity holds with recordings attached', () => {
    expect(diff(baseSpec(), baseSpec(), { recordings: [recordingFor()] })).toEqual([]);
  });
});

describe('differ rename-node', () => {
  function renamed(): GraphSpec {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.approver;
    spec.nodes.reviewer = makeNode('Waits for human approval', [], true);
    spec.edges = spec.edges.map((edge) =>
      edge.from === 'approver' ? { from: 'reviewer', to: edge.to } : edge,
    );
    return spec;
  }
  test('a structural rename is detected', () => {
    const verdicts = diff(baseSpec(), renamed(), { recordings: [recordingFor()] });
    const rename = verdicts.find((v) => v.kind === 'rename-node');
    expect(rename).toBeDefined();
    expect(rename?.ruleId).toBe('RG-RENAME');
  });
  test('a rename is breaking and forces replay', () => {
    const rename = diff(baseSpec(), renamed(), { recordings: [] }).find(
      (v) => v.kind === 'rename-node',
    );
    expect(rename?.breaking).toBe(true);
    expect(rename?.forcesReplay).toBe(true);
  });
  test('rename evidence names both nodes', () => {
    const rename = diff(baseSpec(), renamed(), { recordings: [] }).find(
      (v) => v.kind === 'rename-node',
    );
    expect(rename?.evidence).toContain("node 'approver' renamed to 'reviewer'");
  });
  test('a changed description means delete plus add, not rename', () => {
    const spec = renamed();
    spec.nodes.reviewer = makeNode('Different description', [], true);
    const verdicts = diff(baseSpec(), spec, { recordings: [recordingFor()] });
    expect(verdicts.find((v) => v.kind === 'rename-node')).toBeUndefined();
    expect(verdicts.find((v) => v.kind === 'delete-node')).toBeDefined();
    expect(verdicts.find((v) => v.kind === 'add-node')).toBeDefined();
  });
  test('different effect keys mean no rename', () => {
    const spec = renamed();
    spec.nodes.reviewer = makeNode('Waits for human approval', ['other-key'], true);
    expect(
      diff(baseSpec(), spec, { recordings: [] }).find((v) => v.kind === 'rename-node'),
    ).toBeUndefined();
  });
  test('a changed interrupts flag means no rename', () => {
    const spec = renamed();
    spec.nodes.reviewer = makeNode('Waits for human approval', [], false);
    expect(
      diff(baseSpec(), spec, { recordings: [] }).find((v) => v.kind === 'rename-node'),
    ).toBeUndefined();
  });
  test('a rename produces no rewrite-edge verdict', () => {
    expect(
      diff(baseSpec(), renamed(), { recordings: [] }).find((v) => v.kind === 'rewrite-edge'),
    ).toBeUndefined();
  });
});

describe('differ delete-node', () => {
  function withoutCharger(): GraphSpec {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.charger;
    spec.edges = [
      { from: 'planner', to: 'approver' },
      { from: 'approver', to: 'emailer' },
    ];
    return spec;
  }
  test('a delete on the resume route is breaking', () => {
    const verdict = diff(baseSpec(), withoutCharger(), { recordings: [recordingFor()] }).find(
      (v) => v.kind === 'delete-node',
    );
    expect(verdict?.breaking).toBe(true);
    expect(verdict?.forcesReplay).toBe(true);
    expect(verdict?.ruleId).toBe('RG-DELETE');
  });
  test('delete evidence names the threads that would resume through it', () => {
    const verdict = diff(baseSpec(), withoutCharger(), { recordings: [recordingFor()] }).find(
      (v) => v.kind === 'delete-node',
    );
    expect(verdict?.evidence).toContain("thread(s) 't1' would resume through 'charger'");
  });
  test('every recording through the node is listed', () => {
    const verdicts = diff(baseSpec(), withoutCharger(), {
      recordings: [recordingFor('approver', 't1'), recordingFor('approver', 't2')],
    });
    expect(verdicts.find((v) => v.kind === 'delete-node')?.evidence).toContain("'t2'");
  });
  test('a delete off the resume route is safe', () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.planner;
    spec.startNode = 'approver';
    spec.edges = spec.edges.filter((edge) => edge.from !== 'planner');
    const verdict = diff(baseSpec(), spec, { recordings: [recordingFor('approver')] }).find(
      (v) => v.kind === 'delete-node',
    );
    expect(verdict?.breaking).toBe(false);
    expect(verdict?.forcesReplay).toBe(false);
  });
  test('a delete with no recordings is safe', () => {
    const verdict = diff(baseSpec(), withoutCharger(), { recordings: [] }).find(
      (v) => v.kind === 'delete-node',
    );
    expect(verdict?.breaking).toBe(false);
  });
  test('a safe delete does not force a replay', () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.emailer;
    spec.endNode = 'charger';
    spec.edges = spec.edges.filter((edge) => edge.to !== 'emailer');
    expect(
      diff(baseSpec(), spec, { recordings: [] }).find((v) => v.kind === 'delete-node')
        ?.forcesReplay,
    ).toBe(false);
  });
  test('splicing a deletion does not raise rewrite-edge', () => {
    expect(
      diff(baseSpec(), withoutCharger(), { recordings: [] }).find((v) => v.kind === 'rewrite-edge'),
    ).toBeUndefined();
  });
});

describe('differ add-node', () => {
  test('a node without effects is a safe add-node', () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes, auditor: makeNode('Audits the result') };
    spec.edges = [...spec.edges, { from: 'emailer', to: 'auditor' }];
    spec.endNode = 'auditor';
    const verdict = diff(baseSpec(), spec, { recordings: [] }).find((v) => v.kind === 'add-node');
    expect(verdict?.breaking).toBe(false);
    expect(verdict?.ruleId).toBe('RG-ADDITIVE');
  });
  test('effects after the interrupt gate stay safe', () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes, auditor: makeNode('Audits the result', ['audit-log']) };
    spec.edges = [...spec.edges, { from: 'emailer', to: 'auditor' }];
    spec.endNode = 'auditor';
    const verdicts = diff(baseSpec(), spec, { recordings: [] });
    expect(verdicts.find((v) => v.kind === 'add-early-side-effect')).toBeUndefined();
    expect(verdicts.find((v) => v.kind === 'add-node')?.breaking).toBe(false);
  });
  test('effects before the gate are add-early-side-effect', () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes, preflight: makeNode('Runs preflight checks', ['audit-log']) };
    spec.edges = [
      { from: 'planner', to: 'preflight' },
      { from: 'preflight', to: 'approver' },
      ...spec.edges.slice(1),
    ];
    const verdict = diff(baseSpec(), spec, { recordings: [] }).find(
      (v) => v.kind === 'add-early-side-effect',
    );
    expect(verdict?.ruleId).toBe('RG-EARLY-EFFECT');
    expect(verdict?.breaking).toBe(true);
    expect(verdict?.forcesReplay).toBe(true);
  });
  test('an interrupt node with effects is not flagged early', () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes, gate2: makeNode('Second gate', ['gate-log'], true) };
    spec.edges = [...spec.edges, { from: 'emailer', to: 'gate2' }];
    spec.endNode = 'gate2';
    expect(
      diff(baseSpec(), spec, { recordings: [] }).find((v) => v.kind === 'add-early-side-effect'),
    ).toBeUndefined();
  });
  test('no gate in the graph makes early effects the only reading', () => {
    const old: GraphSpec = {
      nodes: { planner: makeNode('Drafts'), emailer: makeNode('Emails', ['order-email-x']) },
      edges: [{ from: 'planner', to: 'emailer' }],
      stateFields: [{ name: 'plan', type: 'string' }],
      startNode: 'planner',
      endNode: 'emailer',
    };
    const spec: GraphSpec = {
      ...old,
      nodes: { ...old.nodes, charger: makeNode('Charges', ['order-pay-x']) },
      edges: [
        { from: 'planner', to: 'charger' },
        { from: 'charger', to: 'emailer' },
      ],
    };
    expect(
      diff(old, spec, { recordings: [] }).find((v) => v.kind === 'add-early-side-effect'),
    ).toBeDefined();
  });
});

describe('differ move-interrupt', () => {
  function moved(): GraphSpec {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    spec.nodes.approver = makeNode('Waits for human approval');
    spec.nodes.charger = makeNode('Charges the payment method', ['order-pay-x'], true);
    return spec;
  }
  test('a gate moving nodes is a move-interrupt', () => {
    const verdict = diff(baseSpec(), moved(), { recordings: [] }).find(
      (v) => v.kind === 'move-interrupt',
    );
    expect(verdict?.ruleId).toBe('RG-INTERRUPT-MOVE');
    expect(verdict?.breaking).toBe(true);
  });
  test('move evidence names loser and gainer', () => {
    const verdict = diff(baseSpec(), moved(), { recordings: [] }).find(
      (v) => v.kind === 'move-interrupt',
    );
    expect(verdict?.evidence).toBe("interrupt moved from 'approver' to 'charger'");
  });
  test('removing a gate without a gainer stays breaking', () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    spec.nodes.approver = makeNode('Waits for human approval');
    const verdict = diff(baseSpec(), spec, { recordings: [] }).find(
      (v) => v.kind === 'move-interrupt',
    );
    expect(verdict?.breaking).toBe(true);
    expect(verdict?.evidence).toContain("interrupt removed from 'approver'");
  });
  test('adding a gate without a loser is safe', () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    spec.nodes.emailer = makeNode('Sends the confirmation email', ['order-email-x'], true);
    const verdict = diff(baseSpec(), spec, { recordings: [] }).find(
      (v) => v.kind === 'move-interrupt',
    );
    expect(verdict?.breaking).toBe(false);
    expect(verdict?.evidence).toContain("interrupt added at 'emailer'");
  });
  test('a deleted loser is covered by delete-node instead', () => {
    const old = baseSpec();
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.approver;
    spec.nodes.charger = makeNode('Charges the payment method', ['order-pay-x'], true);
    spec.edges = [
      { from: 'planner', to: 'charger' },
      { from: 'charger', to: 'emailer' },
    ];
    const verdicts = diff(old, spec, { recordings: [recordingFor()] });
    expect(verdicts.find((v) => v.kind === 'move-interrupt' && v.breaking)).toBeUndefined();
    expect(verdicts.find((v) => v.kind === 'delete-node' && v.breaking)).toBeDefined();
  });
});

describe('differ rewrite-edge', () => {
  test('rewiring between survivors is breaking', () => {
    const spec = baseSpec();
    spec.edges = [
      { from: 'planner', to: 'approver' },
      { from: 'approver', to: 'emailer' },
      { from: 'emailer', to: 'charger' },
    ];
    spec.endNode = 'charger';
    const verdict = diff(baseSpec(), spec, { recordings: [] }).find(
      (v) => v.kind === 'rewrite-edge',
    );
    expect(verdict?.ruleId).toBe('RG-EDGE');
    expect(verdict?.breaking).toBe(true);
    expect(verdict?.forcesReplay).toBe(true);
  });
  test('evidence lists removed and added edges', () => {
    const spec = baseSpec();
    spec.edges = [
      { from: 'planner', to: 'approver' },
      { from: 'approver', to: 'emailer' },
      { from: 'emailer', to: 'charger' },
    ];
    spec.endNode = 'charger';
    const evidence = diff(baseSpec(), spec, { recordings: [] }).find(
      (v) => v.kind === 'rewrite-edge',
    )?.evidence;
    expect(evidence).toContain('charger->emailer');
    expect(evidence).toContain('emailer->charger');
  });
  test('rewiring to END is counted', () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.charger;
    delete spec.nodes.emailer;
    spec.edges = [{ from: 'planner', to: 'approver' }];
    spec.endNode = 'approver';
    const verdict = diff(baseSpec(), spec, { recordings: [] }).find(
      (v) => v.kind === 'rewrite-edge',
    );
    expect(verdict?.evidence).toContain('approver->END');
  });
  test('a start node change is counted as a rewrite', () => {
    const spec = baseSpec();
    spec.startNode = 'approver';
    expect(
      diff(baseSpec(), spec, { recordings: [] }).find((v) => v.kind === 'rewrite-edge'),
    ).toBeDefined();
  });
});

describe('differ state fields', () => {
  test('remove-state-field is breaking', () => {
    const spec = baseSpec();
    spec.stateFields = [{ name: 'plan', type: 'string' }];
    const verdict = diff(baseSpec(), spec, { recordings: [] }).find(
      (v) => v.kind === 'remove-state-field',
    );
    expect(verdict?.ruleId).toBe('RG-STATE-TIGHTEN');
    expect(verdict?.breaking).toBe(true);
    expect(verdict?.evidence).toBe("state field 'items' removed");
  });
  test('narrow-state-type is breaking', () => {
    const spec = baseSpec();
    spec.stateFields = [
      { name: 'plan', type: 'string' },
      { name: 'items', type: 'string' },
    ];
    const verdict = diff(baseSpec(), spec, { recordings: [] }).find(
      (v) => v.kind === 'narrow-state-type',
    );
    expect(verdict?.breaking).toBe(true);
    expect(verdict?.evidence).toBe("state field 'items' narrowed from array to string");
  });
  test('change-reducer append to lastValue is breaking', () => {
    const spec = baseSpec();
    spec.stateFields = [
      { name: 'plan', type: 'string' },
      { name: 'items', type: 'array', reducer: 'lastValue' },
    ];
    const verdict = diff(baseSpec(), spec, { recordings: [] }).find(
      (v) => v.kind === 'change-reducer',
    );
    expect(verdict?.ruleId).toBe('RG-REDUCER');
    expect(verdict?.breaking).toBe(true);
    expect(verdict?.evidence).toBe(
      "reducer for state field 'items' changed from append to lastValue",
    );
  });
  test('change-reducer lastValue to append is breaking', () => {
    const spec = baseSpec();
    spec.stateFields = [
      { name: 'plan', type: 'string', reducer: 'append' },
      { name: 'items', type: 'array', reducer: 'append' },
    ];
    expect(
      diff(baseSpec(), spec, { recordings: [] }).find((v) => v.kind === 'change-reducer'),
    ).toBeDefined();
  });
  test('add-optional-field is safe', () => {
    const spec = baseSpec();
    spec.stateFields = [...spec.stateFields, { name: 'note', type: 'string' }];
    const verdict = diff(baseSpec(), spec, { recordings: [] }).find(
      (v) => v.kind === 'add-optional-field',
    );
    expect(verdict?.breaking).toBe(false);
    expect(verdict?.forcesReplay).toBe(false);
    expect(verdict?.evidence).toBe("state field 'note' added (optional)");
  });
  test('remove and narrow share RG-STATE-TIGHTEN', () => {
    const removed = baseSpec();
    removed.stateFields = [{ name: 'plan', type: 'string' }];
    const narrowed = baseSpec();
    narrowed.stateFields = [
      { name: 'plan', type: 'string' },
      { name: 'items', type: 'string' },
    ];
    expect(diff(baseSpec(), removed, { recordings: [] })[0]?.ruleId).toBe('RG-STATE-TIGHTEN');
    expect(diff(baseSpec(), narrowed, { recordings: [] })[0]?.ruleId).toBe('RG-STATE-TIGHTEN');
  });
});

describe('differ verdict contract', () => {
  test('verdicts carry exactly the documented five keys', () => {
    const spec = baseSpec();
    spec.stateFields = [...spec.stateFields, { name: 'note', type: 'string' }];
    for (const verdict of diff(baseSpec(), spec, { recordings: [] })) {
      expect(Object.keys(verdict).sort()).toEqual([
        'breaking',
        'evidence',
        'forcesReplay',
        'kind',
        'ruleId',
      ]);
    }
  });
  test('verdict ordering is deterministic', () => {
    const spec = baseSpec();
    spec.nodes = { ...spec.nodes };
    delete spec.nodes.charger;
    spec.edges = [
      { from: 'planner', to: 'approver' },
      { from: 'approver', to: 'emailer' },
    ];
    spec.stateFields = [{ name: 'plan', type: 'string' }];
    const first = diff(baseSpec(), spec, { recordings: [] });
    const second = diff(baseSpec(), spec, { recordings: [] });
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });
  test('all ten change kinds are producible', () => {
    const produced = new Set<string>();
    const collect = (a: GraphSpec, b: GraphSpec) => {
      for (const verdict of diff(a, b, { recordings: [recordingFor()] }))
        produced.add(verdict.kind);
    };
    const renamed = baseSpec();
    renamed.nodes = { ...renamed.nodes };
    delete renamed.nodes.approver;
    renamed.nodes.reviewer = makeNode('Waits for human approval', [], true);
    renamed.edges = renamed.edges.map((e) =>
      e.from === 'approver' ? { from: 'reviewer', to: e.to } : e,
    );
    collect(baseSpec(), renamed);
    const deleted = baseSpec();
    deleted.nodes = { ...deleted.nodes };
    delete deleted.nodes.charger;
    deleted.edges = [
      { from: 'planner', to: 'approver' },
      { from: 'approver', to: 'emailer' },
    ];
    collect(baseSpec(), deleted);
    const earlyAdd = baseSpec();
    earlyAdd.nodes = { ...earlyAdd.nodes, preflight: makeNode('Checks', ['audit-log']) };
    earlyAdd.edges = [
      { from: 'planner', to: 'preflight' },
      { from: 'preflight', to: 'approver' },
      ...baseSpec().edges.slice(1),
    ];
    collect(baseSpec(), earlyAdd);
    const plainAdd = baseSpec();
    plainAdd.nodes = { ...plainAdd.nodes, auditor: makeNode('Audits') };
    plainAdd.edges = [...plainAdd.edges, { from: 'emailer', to: 'auditor' }];
    plainAdd.endNode = 'auditor';
    collect(baseSpec(), plainAdd);
    const moved = baseSpec();
    moved.nodes = { ...moved.nodes };
    moved.nodes.approver = makeNode('Waits for human approval');
    moved.nodes.charger = makeNode('Charges the payment method', ['order-pay-x'], true);
    collect(baseSpec(), moved);
    const rewired = baseSpec();
    rewired.edges = [
      { from: 'planner', to: 'approver' },
      { from: 'approver', to: 'emailer' },
      { from: 'emailer', to: 'charger' },
    ];
    rewired.endNode = 'charger';
    collect(baseSpec(), rewired);
    const removedField = baseSpec();
    removedField.stateFields = [{ name: 'plan', type: 'string' }];
    collect(baseSpec(), removedField);
    const narrowed = baseSpec();
    narrowed.stateFields = [
      { name: 'plan', type: 'string' },
      { name: 'items', type: 'string' },
    ];
    collect(baseSpec(), narrowed);
    const reduced = baseSpec();
    reduced.stateFields = [
      { name: 'plan', type: 'string' },
      { name: 'items', type: 'array', reducer: 'lastValue' },
    ];
    collect(baseSpec(), reduced);
    const addedField = baseSpec();
    addedField.stateFields = [...addedField.stateFields, { name: 'note', type: 'string' }];
    collect(baseSpec(), addedField);
    expect(produced.size).toBe(10);
  });
  test('reaches walks a chain from a node', () => {
    expect(reaches(baseSpec(), 'approver', 'emailer')).toBe(true);
    expect(reaches(baseSpec(), 'charger', 'approver')).toBe(false);
  });
  test('reaches from an unknown node is false', () => {
    expect(reaches(baseSpec(), 'ghost', 'emailer')).toBe(false);
  });
  test('kinds helper lists the base nodes', () => {
    expect(kinds(baseSpec()).length).toBe(4);
  });
});
