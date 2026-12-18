import { beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  loadRecordingsDir,
  loadThread,
  parseRecording,
  saveThread,
  specFromJson,
  validateSpec,
} from '../../src/adapters/spec-io';
import type { GraphSpec, ThreadRecording } from '../../src/core/types';

function baseSpecJson(): Record<string, unknown> {
  return {
    nodes: {
      planner: { description: 'Drafts the payment plan', sideEffects: [] },
      approver: { description: 'Waits for human approval', sideEffects: [], interrupts: true },
    },
    edges: [{ from: 'planner', to: 'approver' }],
    stateFields: [
      { name: 'plan', type: 'string' },
      { name: 'items', type: 'array', reducer: 'append' },
    ],
    startNode: 'planner',
    endNode: 'approver',
  };
}

function recordingJson(): Record<string, unknown> {
  return {
    threadId: 't1',
    checkpoint: { next: 'approver', values: { plan: 'planner' } },
    executionLog: [{ node: 'planner', firedEffects: [] }],
    recordedAt: '2026-12-17T00:00:00.000Z',
  };
}

let dir = '';
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'lrg-spec-io-'));
});

describe('validateSpec', () => {
  test('accepts a valid spec', () => {
    const result = validateSpec(baseSpecJson());
    expect(result.ok).toBe(true);
  });
  test('normalizes missing reducers to lastValue', () => {
    const result = validateSpec(baseSpecJson());
    if (!result.ok) throw new Error(result.error);
    expect(result.value.stateFields[0]?.reducer).toBe('lastValue');
    expect(result.value.stateFields[1]?.reducer).toBe('append');
  });
  test('rejects a duplicate state field by name', () => {
    const spec = baseSpecJson();
    (spec.stateFields as Array<Record<string, unknown>>).push({ name: 'plan', type: 'string' });
    const result = validateSpec(spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('duplicate state field plan');
  });
  test('rejects an edge to an unknown node', () => {
    const spec = baseSpecJson();
    spec.edges = [{ from: 'planner', to: 'ghost' }];
    const result = validateSpec(spec);
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.error).toContain('edge planner->ghost references unknown node ghost');
  });
  test('rejects an edge from an unknown node', () => {
    const spec = baseSpecJson();
    spec.edges = [{ from: 'ghost', to: 'approver' }];
    const result = validateSpec(spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('unknown node ghost');
  });
  test('rejects an invalid type kind', () => {
    const spec = baseSpecJson();
    const field = (spec.stateFields as Array<Record<string, unknown>>)[0];
    if (field === undefined) throw new Error('fixture spec has no state fields');
    field.type = 'int';
    const result = validateSpec(spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('invalid type int for state field plan');
  });
  test('rejects an invalid reducer', () => {
    const spec = baseSpecJson();
    const field = (spec.stateFields as Array<Record<string, unknown>>)[0];
    if (field === undefined) throw new Error('fixture spec has no state fields');
    field.reducer = 'merge';
    const result = validateSpec(spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('invalid reducer merge');
  });
  test('rejects reserved node names', () => {
    const spec = baseSpecJson();
    spec.nodes = {
      ...(spec.nodes as Record<string, unknown>),
      START: { description: 'Bad', sideEffects: [] },
    };
    const result = validateSpec(spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('reserved node name START');
  });
  test('rejects nodes given as an array with duplicates', () => {
    const spec = baseSpecJson();
    spec.nodes = [
      { name: 'planner', description: 'Drafts', sideEffects: [] },
      { name: 'planner', description: 'Drafts again', sideEffects: [] },
    ];
    const result = validateSpec(spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('duplicate node name planner');
  });
  test('rejects a node without a description', () => {
    const spec = baseSpecJson();
    spec.nodes = { planner: { sideEffects: [] } };
    const result = validateSpec(spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('node planner missing description');
  });
  test('rejects sideEffects that is not an array', () => {
    const spec = baseSpecJson();
    spec.nodes = { planner: { description: 'Drafts', sideEffects: 'nope' } };
    const result = validateSpec(spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('sideEffects must be an array');
  });
  test('rejects an empty idempotency key', () => {
    const spec = baseSpecJson();
    spec.nodes = { planner: { description: 'Drafts', sideEffects: [{ idempotencyKey: '' }] } };
    const result = validateSpec(spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('missing idempotencyKey');
  });
  test('rejects a duplicate idempotency key in a node', () => {
    const spec = baseSpecJson();
    spec.nodes = {
      planner: {
        description: 'Drafts',
        sideEffects: [{ idempotencyKey: 'k' }, { idempotencyKey: 'k' }],
      },
    };
    const result = validateSpec(spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('duplicate idempotencyKey k');
  });
  test('rejects a start node that is not a node', () => {
    const spec = baseSpecJson();
    spec.startNode = 'ghost';
    const result = validateSpec(spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('startNode ghost is not a node in the spec');
  });
  test('rejects an end node that is not a node', () => {
    const spec = baseSpecJson();
    spec.endNode = 'ghost';
    const result = validateSpec(spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('endNode ghost is not a node in the spec');
  });
  test('rejects a duplicate edge', () => {
    const spec = baseSpecJson();
    spec.edges = [
      { from: 'planner', to: 'approver' },
      { from: 'planner', to: 'approver' },
    ];
    const result = validateSpec(spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('duplicate edge planner->approver');
  });
  test('joins every problem with a semicolon', () => {
    const spec = baseSpecJson();
    spec.startNode = 'ghost';
    spec.endNode = 'ghost2';
    const result = validateSpec(spec);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('; ');
  });
  test('rejects null input', () => {
    expect(validateSpec(null).ok).toBe(false);
  });
  test('rejects non object input', () => {
    expect(validateSpec(42).ok).toBe(false);
  });
});

describe('specFromJson', () => {
  test('roundtrips a valid spec', () => {
    const result = specFromJson(JSON.stringify(baseSpecJson()));
    expect(result.ok).toBe(true);
    if (result.ok) {
      const again = specFromJson(JSON.stringify(result.value));
      expect(again.ok).toBe(true);
      if (again.ok) expect(again.value).toEqual(result.value);
    }
  });
  test('reports invalid JSON', () => {
    const result = specFromJson('{not json');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('invalid JSON');
  });
  test('reports validation problems with the parsed shape', () => {
    const spec = baseSpecJson();
    const result = specFromJson(JSON.stringify({ ...spec, startNode: 'ghost' }));
    expect(result.ok).toBe(false);
  });
});

describe('parseRecording', () => {
  test('accepts a well formed recording', () => {
    expect(parseRecording(recordingJson()).ok).toBe(true);
  });
  test('rejects a missing thread id', () => {
    const bad = recordingJson();
    delete (bad as Record<string, unknown>).threadId;
    const result = parseRecording(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('threadId');
  });
  test('rejects values that is not an object', () => {
    const bad = recordingJson();
    (bad as { checkpoint: { next: string; values: unknown[] } }).checkpoint.values = ['nope'];
    const result = parseRecording(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('checkpoint.values must be an object');
  });
  test('rejects a malformed execution log entry', () => {
    const bad = recordingJson();
    bad.executionLog = [{ node: 'planner' }];
    const result = parseRecording(bad);
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.error).toContain('executionLog entry must have node and firedEffects');
  });
});

describe('jsonl persistence', () => {
  test('saveThread then loadThread roundtrips one recording', () => {
    const path = join(dir, 'single.jsonl');
    const recording = parseRecording(recordingJson());
    if (!recording.ok) throw new Error(recording.error);
    expect(saveThread(path, recording.value).ok).toBe(true);
    const loaded = loadThread(path);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(loaded.value).toEqual([recording.value]);
  });
  test('saveThread appends and loadThread reads every line', () => {
    const path = join(dir, 'multi.jsonl');
    const a = parseRecording(recordingJson());
    if (!a.ok) throw new Error(a.error);
    const b = parseRecording({ ...recordingJson(), threadId: 't2' });
    if (!b.ok) throw new Error(b.error);
    saveThread(path, a.value);
    saveThread(path, b.value);
    const loaded = loadThread(path);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(loaded.value).toHaveLength(2);
  });
  test('loadThread reports the offending line', () => {
    const path = join(dir, 'broken.jsonl');
    writeFileSync(path, 'not json\n', 'utf8');
    const result = loadThread(path);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('line 1');
  });
  test('loadThread reports a missing file', () => {
    expect(loadThread(join(dir, 'missing.jsonl')).ok).toBe(false);
  });
  test('saveThread creates parent directories', () => {
    const path = join(dir, 'nested', 'deep', 'rec.jsonl');
    const recording = parseRecording(recordingJson());
    if (!recording.ok) throw new Error(recording.error);
    expect(saveThread(path, recording.value).ok).toBe(true);
    expect(loadThread(path).ok).toBe(true);
  });
  test('the produced graph spec type is honored', () => {
    const result = validateSpec(baseSpecJson());
    if (!result.ok) throw new Error(result.error);
    const spec: GraphSpec = result.value;
    expect(Object.keys(spec.nodes).sort()).toEqual(['approver', 'planner']);
  });
});

describe('loadRecordingsDir', () => {
  test('loads every recording file in a directory', () => {
    const recDir = join(dir, 'recs');
    const recording = parseRecording(recordingJson());
    if (!recording.ok) throw new Error(recording.error);
    const first: ThreadRecording = recording.value;
    const second: ThreadRecording = { ...first, threadId: 't2' };
    saveThread(join(recDir, 'a.jsonl'), first);
    saveThread(join(recDir, 'b.jsonl'), second);
    const loaded = loadRecordingsDir(recDir);
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(loaded.value.map((rec) => rec.threadId)).toEqual(['t1', 't2']);
  });
  test('rejects a directory containing a non recording file', () => {
    const recDir = join(dir, 'mixed');
    mkdirSync(recDir, { recursive: true });
    writeFileSync(join(recDir, 'spec.json'), JSON.stringify(baseSpecJson()), 'utf8');
    const result = loadRecordingsDir(recDir);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('spec.json is not a thread recording');
  });
  test('rejects a directory with a subdirectory', () => {
    const recDir = join(dir, 'withsub');
    mkdirSync(recDir, { recursive: true });
    mkdtempSync(join(recDir, 'nested-'));
    expect(loadRecordingsDir(recDir).ok).toBe(false);
  });
  test('an empty directory is valid but empty', () => {
    const recDir = join(dir, 'empty');
    mkdirSync(recDir, { recursive: true });
    const result = loadRecordingsDir(recDir);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual([]);
  });
  test('rejects a missing directory', () => {
    expect(loadRecordingsDir(join(dir, 'nope')).ok).toBe(false);
  });
  test('rejects a non json extension', () => {
    const recDir = join(dir, 'ext');
    mkdirSync(recDir, { recursive: true });
    writeFileSync(join(recDir, 'notes.txt'), 'hello', 'utf8');
    const result = loadRecordingsDir(recDir);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('notes.txt is not a thread recording file');
  });
  test('a readable file content check', () => {
    const path = join(dir, 'readable.jsonl');
    const recording = parseRecording(recordingJson());
    if (!recording.ok) throw new Error(recording.error);
    saveThread(path, recording.value);
    expect(readFileSync(path, 'utf8').endsWith('\n')).toBe(true);
    rmSync(path, { force: true });
  });
});
