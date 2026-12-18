import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';
import { validateSpec } from '../../src/adapters/spec-io';
import { diff, reaches } from '../../src/core/differ';
import { effectsOnRoute, walkFrom } from '../../src/core/replay';
import type { GraphSpec, NodeSpec, ThreadRecording } from '../../src/core/types';
import { CHANGE_KINDS, RULE_IDS, TYPE_KINDS } from '../../src/core/types';

describe('hostile spec inputs', () => {
  test('null is rejected', () => {
    expect(validateSpec(null).ok).toBe(false);
  });
  test('an array is rejected', () => {
    expect(validateSpec(['planner']).ok).toBe(false);
  });
  test('a number is rejected', () => {
    expect(validateSpec(7).ok).toBe(false);
  });
  test('missing nodes is rejected', () => {
    const result = validateSpec({ edges: [], stateFields: [], startNode: 'a', endNode: 'a' });
    expect(result.ok).toBe(false);
  });
  test('empty nodes object is rejected through startNode checks', () => {
    const result = validateSpec({
      nodes: {},
      edges: [],
      stateFields: [],
      startNode: 'a',
      endNode: 'a',
    });
    expect(result.ok).toBe(false);
  });
  test('missing edges is rejected', () => {
    const result = validateSpec({
      nodes: { a: { description: 'A', sideEffects: [] } },
      stateFields: [],
    });
    expect(result.ok).toBe(false);
  });
  test('missing stateFields is rejected', () => {
    const result = validateSpec({
      nodes: { a: { description: 'A', sideEffects: [] } },
      edges: [],
      startNode: 'a',
      endNode: 'a',
    });
    expect(result.ok).toBe(false);
  });
  test('duplicate state field is rejected by name', () => {
    const result = validateSpec({
      nodes: { a: { description: 'A', sideEffects: [] } },
      edges: [],
      stateFields: [
        { name: 'items', type: 'string' },
        { name: 'items', type: 'string' },
      ],
      startNode: 'a',
      endNode: 'a',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('duplicate state field items');
  });
  test('an unknown edge endpoint is rejected', () => {
    const result = validateSpec({
      nodes: { a: { description: 'A', sideEffects: [] } },
      edges: [{ from: 'a', to: 'ghost' }],
      stateFields: [],
      startNode: 'a',
      endNode: 'a',
    });
    expect(result.ok).toBe(false);
  });
  test('a bad type kind is rejected', () => {
    const result = validateSpec({
      nodes: { a: { description: 'A', sideEffects: [] } },
      edges: [],
      stateFields: [{ name: 'x', type: 'set' }],
      startNode: 'a',
      endNode: 'a',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('invalid type set');
  });
  test('reserved END node name is rejected', () => {
    const result = validateSpec({
      nodes: { END: { description: 'A', sideEffects: [] } },
      edges: [],
      stateFields: [],
      startNode: 'END',
      endNode: 'END',
    });
    expect(result.ok).toBe(false);
  });
  test('nonexistent start and end nodes are both reported', () => {
    const result = validateSpec({
      nodes: { a: { description: 'A', sideEffects: [] } },
      edges: [],
      stateFields: [],
      startNode: 'x',
      endNode: 'y',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('startNode x');
      expect(result.error).toContain('endNode y');
    }
  });
});

function buildNode(name: string, effects: number, interrupts: boolean): NodeSpec {
  const spec: NodeSpec = {
    description: `simulated node ${name}`,
    sideEffects: Array.from({ length: effects }, (_, i) => ({
      idempotencyKey: `eff-${name}-${i}`,
    })),
  };
  if (interrupts) spec.interrupts = true;
  return spec;
}

interface RawSpec {
  order: string[];
  interrupts: boolean[];
  effectCounts: number[];
  fields: string[];
  fieldTypes: string[];
}

function buildSpec(raw: RawSpec): GraphSpec {
  const order = raw.order;
  const nodes: Record<string, NodeSpec> = {};
  order.forEach((name, index) => {
    nodes[name] = buildNode(name, raw.effectCounts[index] ?? 0, raw.interrupts[index] ?? false);
  });
  const edges: Array<{ from: string; to: string }> = [];
  for (let i = 0; i + 1 < order.length; i++) {
    const from = order[i];
    const to = order[i + 1];
    if (from !== undefined && to !== undefined) edges.push({ from, to });
  }
  const stateFields = raw.fields.map((name, index) => ({
    name,
    type: (raw.fieldTypes[index] ?? 'string') as (typeof TYPE_KINDS)[number],
    reducer: 'lastValue' as const,
  }));
  return {
    nodes,
    edges,
    stateFields,
    startNode: order[0] ?? '',
    endNode: order[order.length - 1] ?? '',
  };
}

const rawSpecArb = fc.record({
  order: fc.uniqueArray(
    fc.constantFrom('planner', 'approver', 'charger', 'emailer', 'auditor', 'reviewer'),
    {
      minLength: 1,
      maxLength: 6,
    },
  ),
  interrupts: fc.array(fc.boolean(), { maxLength: 6 }),
  effectCounts: fc.array(fc.integer({ min: 0, max: 2 }), { maxLength: 6 }),
  fields: fc.uniqueArray(fc.constantFrom('plan', 'items', 'approved', 'note', 'count'), {
    maxLength: 4,
  }),
  fieldTypes: fc.array(fc.constantFrom(...TYPE_KINDS), { maxLength: 4 }),
});

function fakeRecording(spec: GraphSpec): ThreadRecording {
  return {
    threadId: 't-prop',
    checkpoint: { next: spec.endNode, values: {} },
    executionLog: [],
    recordedAt: '2026-12-17T00:00:00.000Z',
  };
}

describe('fast-check invariants', () => {
  test('generated specs always validate', () => {
    fc.assert(
      fc.property(rawSpecArb, (raw) => {
        const validated = validateSpec(buildSpec(raw));
        return validated.ok;
      }),
    );
  });
  test('validated specs satisfy diff(a, a) = []', () => {
    fc.assert(
      fc.property(rawSpecArb, (raw) => {
        const validated = validateSpec(buildSpec(raw));
        if (!validated.ok) return false;
        const spec = validated.value;
        return (
          JSON.stringify(diff(spec, spec, { recordings: [] })) === '[]' &&
          JSON.stringify(diff(spec, spec, { recordings: [fakeRecording(spec)] })) === '[]'
        );
      }),
    );
  });
  test('adding an optional field never breaks', () => {
    fc.assert(
      fc.property(rawSpecArb, fc.string({ minLength: 1, maxLength: 8 }), (raw, fieldName) => {
        const validated = validateSpec(buildSpec(raw));
        if (!validated.ok || fieldName.includes(' ')) return true;
        const grown: GraphSpec = {
          ...validated.value,
          stateFields: [
            ...validated.value.stateFields,
            { name: `x${fieldName}`, type: 'string', reducer: 'lastValue' },
          ],
        };
        if (validateSpec(grown).ok === false) return true;
        return diff(validated.value, grown, { recordings: [] }).every(
          (verdict) => !verdict.breaking,
        );
      }),
    );
  });
  test('random pairs produce only well formed verdicts', () => {
    fc.assert(
      fc.property(rawSpecArb, rawSpecArb, (rawA, rawB) => {
        const a = validateSpec(buildSpec(rawA));
        const b = validateSpec(buildSpec(rawB));
        if (!a.ok || !b.ok) return true;
        for (const verdict of diff(a.value, b.value, { recordings: [] })) {
          if (!CHANGE_KINDS.includes(verdict.kind)) return false;
          if (!RULE_IDS.includes(verdict.ruleId)) return false;
          if (verdict.evidence === '') return false;
        }
        return true;
      }),
    );
  });
  test('effectsOnRoute keys are always a subset of all keys', () => {
    fc.assert(
      fc.property(rawSpecArb, (raw) => {
        const validated = validateSpec(buildSpec(raw));
        if (!validated.ok) return true;
        const spec = validated.value;
        const all = new Set<string>();
        for (const node of Object.values(spec.nodes)) {
          for (const effect of node.sideEffects) all.add(effect.idempotencyKey);
        }
        const keys = effectsOnRoute(spec, spec.startNode);
        return keys.every((key) => all.has(key));
      }),
    );
  });
});

describe('hostile traversal inputs', () => {
  test('a self loop edge is valid and traversable', () => {
    const spec: GraphSpec = {
      nodes: {
        a: { description: 'A', sideEffects: [{ idempotencyKey: 'eff-a' }] },
      },
      edges: [{ from: 'a', to: 'a' }],
      stateFields: [],
      startNode: 'a',
      endNode: 'a',
    };
    expect(validateSpec(spec).ok).toBe(true);
    expect(effectsOnRoute(spec, 'a')).toEqual(['eff-a']);
  });
  test('walkFrom on a cyclic graph terminates', () => {
    const spec: GraphSpec = {
      nodes: { a: { description: 'A', sideEffects: [] }, b: { description: 'B', sideEffects: [] } },
      edges: [
        { from: 'a', to: 'b' },
        { from: 'b', to: 'a' },
      ],
      stateFields: [],
      startNode: 'a',
      endNode: 'b',
    };
    const visited: string[] = [];
    walkFrom(spec, 'a', (node) => visited.push(node));
    expect(visited.sort()).toEqual(['a', 'b']);
  });
  test('a recordings checkpoint naming an unknown node never makes a delete breaking', () => {
    const old: GraphSpec = {
      nodes: {
        a: { description: 'A', sideEffects: [] },
        b: { description: 'B', sideEffects: [] },
      },
      edges: [{ from: 'a', to: 'b' }],
      stateFields: [],
      startNode: 'a',
      endNode: 'b',
    };
    const next: GraphSpec = {
      nodes: { a: { description: 'A', sideEffects: [] } },
      edges: [],
      stateFields: [],
      startNode: 'a',
      endNode: 'a',
    };
    const stale: ThreadRecording = {
      threadId: 't-stale',
      checkpoint: { next: 'ghost', values: {} },
      executionLog: [],
      recordedAt: '2026-12-17T00:00:00.000Z',
    };
    const verdict = diff(old, next, { recordings: [stale] }).find((v) => v.kind === 'delete-node');
    expect(verdict?.breaking).toBe(false);
  });
  test('reaches through a diamond graph', () => {
    const spec: GraphSpec = {
      nodes: {
        a: { description: 'A', sideEffects: [] },
        b: { description: 'B', sideEffects: [] },
        c: { description: 'C', sideEffects: [] },
        d: { description: 'D', sideEffects: [] },
      },
      edges: [
        { from: 'a', to: 'b' },
        { from: 'a', to: 'c' },
        { from: 'b', to: 'd' },
        { from: 'c', to: 'd' },
      ],
      stateFields: [],
      startNode: 'a',
      endNode: 'd',
    };
    expect(reaches(spec, 'a', 'd')).toBe(true);
    expect(reaches(spec, 'b', 'c')).toBe(false);
  });
  test('a hostile recording with null values is handled by cast', async () => {
    const { resumeThread } = await import('../../src/core/replay');
    const spec: GraphSpec = {
      nodes: { a: { description: 'A', sideEffects: [], interrupts: true } },
      edges: [],
      stateFields: [],
      startNode: 'a',
      endNode: 'a',
    };
    const hostile = {
      threadId: 't',
      checkpoint: { next: 'a', values: null },
      executionLog: [],
      recordedAt: 'x',
    };
    const outcome = await resumeThread(
      spec,
      hostile as unknown as Parameters<typeof resumeThread>[1],
    );
    expect(outcome.blocked).toBe(true);
    expect(outcome.divergences[0]).toBe('checkpoint.values must be an object');
  });
});
