// Generates fixtures/scenarios/<name>/{old.json,new.json,recording.json,expected.json}
// plus fixtures/README.md. Recordings come from real recordThread runs against
// the old specs, so the corpus always matches the actual runtime behavior.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateSpec } from '../src/adapters/spec-io';
import { recordThread } from '../src/core/replay';
import type { GraphSpec, NodeSpec, StateFieldSpec, ThreadRecording } from '../src/core/types';

const ROOT = join(import.meta.dir, '..');
const FIXTURES = join(ROOT, 'fixtures', 'scenarios');

function node(description: string, effects: string[] = [], interrupts = false): NodeSpec {
  const spec: NodeSpec = {
    description,
    sideEffects: effects.map((idempotencyKey) => ({ idempotencyKey })),
  };
  if (interrupts) spec.interrupts = true;
  return spec;
}

function chain(names: string[]): Array<{ from: string; to: string }> {
  const edges: Array<{ from: string; to: string }> = [];
  for (let i = 0; i + 1 < names.length; i++) {
    const from = names[i];
    const to = names[i + 1];
    if (from !== undefined && to !== undefined) edges.push({ from, to });
  }
  return edges;
}

function graph(
  nodes: Record<string, NodeSpec>,
  order: string[],
  stateFields: StateFieldSpec[],
): GraphSpec {
  return {
    nodes,
    edges: chain(order),
    stateFields,
    startNode: order[0] ?? '',
    endNode: order[order.length - 1] ?? '',
  };
}

const FIELDS: StateFieldSpec[] = [
  { name: 'plan', type: 'string' },
  { name: 'items', type: 'array', reducer: 'append' },
  { name: 'approved', type: 'boolean' },
];

interface Expected {
  scenario: string;
  changeKind: string;
  ruleId: string;
  breaking: boolean;
  forcesReplay: boolean;
  expectResumed: boolean;
  expectCompleted: boolean;
  expectPauseNode: string | null;
  expectReexecutions: number;
  expectDivergenceContains: string | null;
  expectEvidenceContains: string | null;
}

interface ScenarioDef {
  name: string;
  oldSpec: GraphSpec;
  newSpec: GraphSpec;
  expected: Expected;
  expectedPause: string;
  expectedLog: string[];
}

function baseNodes(scenario: string): Record<string, NodeSpec> {
  return {
    planner: node('Drafts the payment plan'),
    approver: node('Waits for human approval', [], true),
    charger: node('Charges the payment method', [`order-pay-${scenario}`]),
    emailer: node('Sends the confirmation email', [`order-email-${scenario}`]),
  };
}

const SCENARIOS: ScenarioDef[] = [
  {
    name: 'add-node-safe',
    oldSpec: graph(
      {
        planner: node('Drafts the payment plan'),
        approver: node('Waits for human approval', [], true),
        charger: node('Charges the payment method', ['order-pay-add-node-safe']),
      },
      ['planner', 'approver', 'charger'],
      FIELDS,
    ),
    newSpec: graph(
      baseNodes('add-node-safe'),
      ['planner', 'approver', 'charger', 'emailer'],
      FIELDS,
    ),
    expected: {
      scenario: 'add-node-safe',
      changeKind: 'add-node',
      ruleId: 'RG-ADDITIVE',
      breaking: false,
      forcesReplay: false,
      expectResumed: true,
      expectCompleted: true,
      expectPauseNode: 'approver',
      expectReexecutions: 0,
      expectDivergenceContains: null,
      expectEvidenceContains: "node 'emailer' added",
    },
    expectedPause: 'approver',
    expectedLog: ['planner'],
  },
  {
    name: 'add-optional-field',
    oldSpec: graph(
      baseNodes('add-optional-field'),
      ['planner', 'approver', 'charger', 'emailer'],
      FIELDS,
    ),
    newSpec: graph(
      baseNodes('add-optional-field'),
      ['planner', 'approver', 'charger', 'emailer'],
      [...FIELDS, { name: 'note', type: 'string' }],
    ),
    expected: {
      scenario: 'add-optional-field',
      changeKind: 'add-optional-field',
      ruleId: 'RG-ADDITIVE',
      breaking: false,
      forcesReplay: false,
      expectResumed: true,
      expectCompleted: true,
      expectPauseNode: 'approver',
      expectReexecutions: 0,
      expectDivergenceContains: null,
      expectEvidenceContains: "state field 'note' added (optional)",
    },
    expectedPause: 'approver',
    expectedLog: ['planner'],
  },
  {
    name: 'rename-node',
    oldSpec: graph(baseNodes('rename-node'), ['planner', 'approver', 'charger', 'emailer'], FIELDS),
    newSpec: graph(
      {
        planner: node('Drafts the payment plan'),
        reviewer: node('Waits for human approval', [], true),
        charger: node('Charges the payment method', ['order-pay-rename-node']),
        emailer: node('Sends the confirmation email', ['order-email-rename-node']),
      },
      ['planner', 'reviewer', 'charger', 'emailer'],
      FIELDS,
    ),
    expected: {
      scenario: 'rename-node',
      changeKind: 'rename-node',
      ruleId: 'RG-RENAME',
      breaking: true,
      forcesReplay: true,
      expectResumed: false,
      expectCompleted: false,
      expectPauseNode: 'reviewer',
      expectReexecutions: 0,
      expectDivergenceContains: 'checkpoint.next names a node absent from the new spec',
      expectEvidenceContains: "renamed to 'reviewer'",
    },
    expectedPause: 'approver',
    expectedLog: ['planner'],
  },
  {
    name: 'delete-node',
    oldSpec: graph(baseNodes('delete-node'), ['planner', 'approver', 'charger', 'emailer'], FIELDS),
    newSpec: graph(
      {
        planner: node('Drafts the payment plan'),
        approver: node('Waits for human approval', [], true),
        emailer: node('Sends the confirmation email', ['order-email-delete-node']),
      },
      ['planner', 'approver', 'emailer'],
      FIELDS,
    ),
    expected: {
      scenario: 'delete-node',
      changeKind: 'delete-node',
      ruleId: 'RG-DELETE',
      breaking: true,
      forcesReplay: true,
      expectResumed: true,
      expectCompleted: true,
      expectPauseNode: 'approver',
      expectReexecutions: 0,
      expectDivergenceContains: 'missing side effect: order-pay-delete-node',
      expectEvidenceContains: "would resume through 'charger'",
    },
    expectedPause: 'approver',
    expectedLog: ['planner'],
  },
  {
    name: 'remove-state-field',
    oldSpec: graph(
      baseNodes('remove-state-field'),
      ['planner', 'approver', 'charger', 'emailer'],
      FIELDS,
    ),
    newSpec: graph(
      baseNodes('remove-state-field'),
      ['planner', 'approver', 'charger', 'emailer'],
      [
        { name: 'plan', type: 'string' },
        { name: 'approved', type: 'boolean' },
      ],
    ),
    expected: {
      scenario: 'remove-state-field',
      changeKind: 'remove-state-field',
      ruleId: 'RG-STATE-TIGHTEN',
      breaking: true,
      forcesReplay: true,
      expectResumed: false,
      expectCompleted: false,
      expectPauseNode: null,
      expectReexecutions: 0,
      expectDivergenceContains: 'state field items missing from new spec',
      expectEvidenceContains: "state field 'items' removed",
    },
    expectedPause: 'approver',
    expectedLog: ['planner'],
  },
  {
    name: 'narrow-state-type',
    oldSpec: graph(
      baseNodes('narrow-state-type'),
      ['planner', 'approver', 'charger', 'emailer'],
      FIELDS,
    ),
    newSpec: graph(
      baseNodes('narrow-state-type'),
      ['planner', 'approver', 'charger', 'emailer'],
      [
        { name: 'plan', type: 'string' },
        { name: 'items', type: 'string', reducer: 'append' },
        { name: 'approved', type: 'boolean' },
      ],
    ),
    expected: {
      scenario: 'narrow-state-type',
      changeKind: 'narrow-state-type',
      ruleId: 'RG-STATE-TIGHTEN',
      breaking: true,
      forcesReplay: true,
      expectResumed: false,
      expectCompleted: false,
      expectPauseNode: null,
      expectReexecutions: 0,
      expectDivergenceContains:
        'state field items declares type string but the recorded value has shape array',
      expectEvidenceContains: 'narrowed from array to string',
    },
    expectedPause: 'approver',
    expectedLog: ['planner'],
  },
  {
    name: 'change-reducer',
    oldSpec: graph(
      baseNodes('change-reducer'),
      ['planner', 'approver', 'charger', 'emailer'],
      FIELDS,
    ),
    newSpec: graph(
      baseNodes('change-reducer'),
      ['planner', 'approver', 'charger', 'emailer'],
      [
        { name: 'plan', type: 'string' },
        { name: 'items', type: 'array', reducer: 'lastValue' },
        { name: 'approved', type: 'boolean' },
      ],
    ),
    expected: {
      scenario: 'change-reducer',
      changeKind: 'change-reducer',
      ruleId: 'RG-REDUCER',
      breaking: true,
      forcesReplay: true,
      expectResumed: true,
      expectCompleted: true,
      expectPauseNode: 'approver',
      expectReexecutions: 0,
      expectDivergenceContains: 'reducer changed for field items',
      expectEvidenceContains: 'changed from append to lastValue',
    },
    expectedPause: 'approver',
    expectedLog: ['planner'],
  },
  {
    name: 'move-interrupt',
    oldSpec: graph(
      baseNodes('move-interrupt'),
      ['planner', 'approver', 'charger', 'emailer'],
      FIELDS,
    ),
    newSpec: graph(
      {
        planner: node('Drafts the payment plan'),
        approver: node('Waits for human approval'),
        charger: node('Charges the payment method', ['order-pay-move-interrupt'], true),
        emailer: node('Sends the confirmation email', ['order-email-move-interrupt']),
      },
      ['planner', 'approver', 'charger', 'emailer'],
      FIELDS,
    ),
    expected: {
      scenario: 'move-interrupt',
      changeKind: 'move-interrupt',
      ruleId: 'RG-INTERRUPT-MOVE',
      breaking: true,
      forcesReplay: true,
      expectResumed: true,
      expectCompleted: true,
      expectPauseNode: 'charger',
      expectReexecutions: 0,
      expectDivergenceContains: null,
      expectEvidenceContains: "interrupt moved from 'approver' to 'charger'",
    },
    expectedPause: 'approver',
    expectedLog: ['planner'],
  },
  {
    name: 'approval-payment-rerun',
    oldSpec: graph(
      {
        planner: node('Drafts the payment plan'),
        charger: node('Charges the payment method', ['order-pay-approval-payment-rerun']),
        approver: node('Waits for human approval', [], true),
      },
      ['planner', 'charger', 'approver'],
      FIELDS,
    ),
    newSpec: graph(
      {
        planner: node('Drafts the payment plan'),
        approver: node('Waits for human approval', [], true),
        charger: node('Charges the payment method', ['order-pay-approval-payment-rerun']),
      },
      ['planner', 'approver', 'charger'],
      FIELDS,
    ),
    expected: {
      scenario: 'approval-payment-rerun',
      changeKind: 'rewrite-edge',
      ruleId: 'RG-EDGE',
      breaking: true,
      forcesReplay: true,
      expectResumed: true,
      expectCompleted: true,
      expectPauseNode: 'approver',
      expectReexecutions: 1,
      expectDivergenceContains: null,
      expectEvidenceContains: 'edges rewired',
    },
    expectedPause: 'approver',
    expectedLog: ['planner', 'charger'],
  },
  {
    name: 'rewrite-edge',
    oldSpec: graph(
      baseNodes('rewrite-edge'),
      ['planner', 'approver', 'charger', 'emailer'],
      FIELDS,
    ),
    newSpec: graph(
      {
        planner: node('Drafts the payment plan'),
        approver: node('Waits for human approval', [], true),
      },
      ['planner', 'approver'],
      FIELDS,
    ),
    expected: {
      scenario: 'rewrite-edge',
      changeKind: 'rewrite-edge',
      ruleId: 'RG-EDGE',
      breaking: true,
      forcesReplay: true,
      expectResumed: true,
      expectCompleted: true,
      expectPauseNode: 'approver',
      expectReexecutions: 0,
      expectDivergenceContains: 'missing side effect: order-pay-rewrite-edge',
      expectEvidenceContains: 'edges rewired',
    },
    expectedPause: 'approver',
    expectedLog: ['planner'],
  },
  {
    name: 'add-early-effect',
    oldSpec: graph(
      {
        planner: node('Drafts the payment plan'),
        approver: node('Waits for human approval', [], true),
        charger: node('Charges the payment method', ['order-pay-add-early-effect']),
      },
      ['planner', 'approver', 'charger'],
      FIELDS,
    ),
    newSpec: graph(
      {
        planner: node('Drafts the payment plan'),
        preflight: node('Runs preflight checks', ['audit-log-add-early-effect']),
        approver: node('Waits for human approval', [], true),
        charger: node('Charges the payment method', ['order-pay-add-early-effect']),
      },
      ['planner', 'preflight', 'approver', 'charger'],
      FIELDS,
    ),
    expected: {
      scenario: 'add-early-effect',
      changeKind: 'add-early-side-effect',
      ruleId: 'RG-EARLY-EFFECT',
      breaking: true,
      forcesReplay: true,
      expectResumed: true,
      expectCompleted: true,
      expectPauseNode: 'approver',
      expectReexecutions: 0,
      expectDivergenceContains: null,
      expectEvidenceContains: 'before the interrupt gate',
    },
    expectedPause: 'approver',
    expectedLog: ['planner'],
  },
];

async function main(): Promise<void> {
  for (const scenario of SCENARIOS) {
    for (const [label, spec] of [
      ['old', scenario.oldSpec],
      ['new', scenario.newSpec],
    ] as Array<[string, GraphSpec]>) {
      const validated = validateSpec(spec);
      if (!validated.ok)
        throw new Error(`${scenario.name} ${label} spec invalid: ${validated.error}`);
    }
    const recording: ThreadRecording = await recordThread(scenario.oldSpec, {
      threadId: `t-${scenario.name}`,
    });
    if (recording.checkpoint.next !== scenario.expectedPause) {
      throw new Error(
        `${scenario.name}: paused at '${recording.checkpoint.next}' but expected '${scenario.expectedPause}'`,
      );
    }
    const logNodes = recording.executionLog.map((entry) => entry.node);
    if (JSON.stringify(logNodes) !== JSON.stringify(scenario.expectedLog)) {
      throw new Error(`${scenario.name}: execution log ${JSON.stringify(logNodes)} does not match`);
    }
    const last = scenario.expectedLog[scenario.expectedLog.length - 1] ?? '';
    if (recording.checkpoint.values.plan !== last) {
      throw new Error(
        `${scenario.name}: plan value ${String(recording.checkpoint.values.plan)} != ${last}`,
      );
    }
    if (
      JSON.stringify(recording.checkpoint.values.items) !== JSON.stringify(scenario.expectedLog)
    ) {
      throw new Error(`${scenario.name}: items value does not match the executed node names`);
    }
    const dir = join(FIXTURES, scenario.name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'old.json'), `${JSON.stringify(scenario.oldSpec, null, 2)}\n`);
    writeFileSync(join(dir, 'new.json'), `${JSON.stringify(scenario.newSpec, null, 2)}\n`);
    writeFileSync(join(dir, 'recording.json'), `${JSON.stringify(recording, null, 2)}\n`);
    writeFileSync(join(dir, 'expected.json'), `${JSON.stringify(scenario.expected, null, 2)}\n`);
  }

  const names = readdirSync(FIXTURES)
    .filter((entry) => !entry.endsWith('.md'))
    .sort();
  if (names.length !== SCENARIOS.length)
    throw new Error(`expected 11 scenario dirs, found ${names.length}`);
  const rows: string[] = [];
  for (const name of names) {
    const expected = JSON.parse(
      readFileSync(join(FIXTURES, name, 'expected.json'), 'utf8'),
    ) as Expected;
    rows.push(
      `| ${name} | ${expected.changeKind} | ${expected.ruleId} | ${expected.breaking ? 'yes' : 'no'} | ${
        expected.expectResumed ? 'yes' : 'no'
      } | ${expected.expectReexecutions} | ${expected.expectDivergenceContains ?? '-'} |`,
    );
  }
  const readme = [
    '# Fixture scenarios',
    '',
    'Eleven recorded LangGraph scenarios. Each directory holds old.json and new.json graph specs,',
    'a recording.json paused thread captured by a real MemorySaver run of the old spec, and an',
    'expected.json oracle asserting the verdict and the replay evidence. The table below is built',
    'from the 11 expected.json files (regenerate with bun scripts/gen-fixtures.ts).',
    '',
    '| scenario | change kind | rule id | breaking | resumed | reexecutions | key divergence |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
  writeFileSync(join(ROOT, 'fixtures', 'README.md'), readme);
  console.log(
    `generated ${names.length} scenarios under fixtures/scenarios plus fixtures/README.md`,
  );
}

await main();
