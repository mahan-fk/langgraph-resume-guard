import type { Dirent } from 'node:fs';
import { appendFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GraphSpec, NodeSpec, Result, ThreadRecording, TypeKind } from '../core/types';
import { TYPE_KINDS } from '../core/types';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function err(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

// Validates an untrusted parsed spec and returns it normalized with every
// problem joined by '; '. A valid result always carries explicit reducers.
export function validateSpec(input: unknown): Result<GraphSpec> {
  const problems: string[] = [];
  if (!isRecord(input)) return err('spec must be an object');

  const nodesInput = input.nodes;
  if (Array.isArray(nodesInput)) {
    problems.push('nodes must be an object mapping node name to node spec');
    const seen = new Set<string>();
    for (const entry of nodesInput) {
      if (isRecord(entry) && typeof entry.name === 'string') {
        if (seen.has(entry.name)) problems.push(`duplicate node name ${entry.name}`);
        seen.add(entry.name);
      }
    }
    return err(problems.join('; '));
  }
  if (!isRecord(nodesInput)) return err('nodes must be an object mapping node name to node spec');

  for (const [name, raw] of Object.entries(nodesInput)) {
    if (name === 'START' || name === 'END') problems.push(`reserved node name ${name}`);
    if (name.trim() === '') problems.push('node name must not be empty');
    if (!isRecord(raw)) {
      problems.push(`node ${name} must be an object`);
      continue;
    }
    if (typeof raw.description !== 'string' || raw.description.trim() === '') {
      problems.push(`node ${name} missing description`);
    }
    if (!Array.isArray(raw.sideEffects)) {
      problems.push(`node ${name} sideEffects must be an array`);
    } else {
      const keys = new Set<string>();
      for (const effect of raw.sideEffects) {
        if (
          !isRecord(effect) ||
          typeof effect.idempotencyKey !== 'string' ||
          effect.idempotencyKey.trim() === ''
        ) {
          problems.push(`side effect in node ${name} is missing idempotencyKey`);
          continue;
        }
        if (keys.has(effect.idempotencyKey)) {
          problems.push(`duplicate idempotencyKey ${effect.idempotencyKey} in node ${name}`);
        }
        keys.add(effect.idempotencyKey);
      }
    }
    if (raw.interrupts !== undefined && typeof raw.interrupts !== 'boolean') {
      problems.push(`node ${name} interrupts must be a boolean`);
    }
  }

  const nodeNames = new Set(Object.keys(nodesInput));

  if (!Array.isArray(input.edges)) {
    problems.push('edges must be an array');
  } else {
    const seenEdges = new Set<string>();
    input.edges.forEach((raw, index) => {
      if (!isRecord(raw) || typeof raw.from !== 'string' || typeof raw.to !== 'string') {
        problems.push(`edge ${index} is missing from or to`);
        return;
      }
      if (!nodeNames.has(raw.from))
        problems.push(`edge ${raw.from}->${raw.to} references unknown node ${raw.from}`);
      if (!nodeNames.has(raw.to))
        problems.push(`edge ${raw.from}->${raw.to} references unknown node ${raw.to}`);
      const key = `${raw.from}->${raw.to}`;
      if (seenEdges.has(key)) problems.push(`duplicate edge ${key}`);
      seenEdges.add(key);
    });
  }

  if (!Array.isArray(input.stateFields)) {
    problems.push('stateFields must be an array');
  } else {
    const seenFields = new Set<string>();
    for (const raw of input.stateFields) {
      if (!isRecord(raw) || typeof raw.name !== 'string' || raw.name.trim() === '') {
        problems.push('state field is missing a name');
        continue;
      }
      if (seenFields.has(raw.name)) problems.push(`duplicate state field ${raw.name}`);
      seenFields.add(raw.name);
      if (typeof raw.type !== 'string' || !TYPE_KINDS.includes(raw.type as TypeKind)) {
        problems.push(`invalid type ${String(raw.type)} for state field ${raw.name}`);
      }
      if (
        raw.reducer !== undefined &&
        (typeof raw.reducer !== 'string' || !['append', 'lastValue'].includes(raw.reducer))
      ) {
        problems.push(`invalid reducer ${String(raw.reducer)} for state field ${raw.name}`);
      }
    }
  }

  if (typeof input.startNode !== 'string' || !nodeNames.has(input.startNode)) {
    problems.push(`startNode ${String(input.startNode)} is not a node in the spec`);
  }
  if (typeof input.endNode !== 'string' || !nodeNames.has(input.endNode)) {
    problems.push(`endNode ${String(input.endNode)} is not a node in the spec`);
  }

  if (problems.length > 0) return err(problems.join('; '));

  const nodes: Record<string, NodeSpec> = {};
  for (const [name, raw] of Object.entries(nodesInput)) {
    if (!isRecord(raw)) continue;
    const node: NodeSpec = {
      description: raw.description as string,
      sideEffects: (raw.sideEffects as Array<Record<string, unknown>>).map((effect) => ({
        idempotencyKey: effect.idempotencyKey as string,
      })),
    };
    if (raw.interrupts === true) node.interrupts = true;
    nodes[name] = node;
  }
  return {
    ok: true,
    value: {
      nodes,
      edges: (input.edges as Array<{ from: string; to: string }>).map((edge) => ({
        from: edge.from,
        to: edge.to,
      })),
      stateFields: (input.stateFields as Array<Record<string, unknown>>).map((field) => ({
        name: field.name as string,
        type: field.type as TypeKind,
        reducer: (field.reducer as 'append' | 'lastValue' | undefined) ?? 'lastValue',
      })),
      startNode: input.startNode as string,
      endNode: input.endNode as string,
    },
  };
}

export function specFromJson(text: string): Result<GraphSpec> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return err(`invalid JSON: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  return validateSpec(parsed);
}

export function parseRecording(input: unknown): Result<ThreadRecording> {
  const problems: string[] = [];
  if (!isRecord(input)) return err('recording must be an object');
  if (typeof input.threadId !== 'string' || input.threadId === '') {
    problems.push('threadId must be a non-empty string');
  }
  if (!isRecord(input.checkpoint)) {
    problems.push('checkpoint must be an object');
  } else {
    if (typeof input.checkpoint.next !== 'string')
      problems.push('checkpoint.next must be a string');
    if (!isRecord(input.checkpoint.values)) problems.push('checkpoint.values must be an object');
  }
  if (!Array.isArray(input.executionLog)) {
    problems.push('executionLog must be an array');
  } else {
    for (const entry of input.executionLog) {
      if (
        !isRecord(entry) ||
        typeof entry.node !== 'string' ||
        !Array.isArray(entry.firedEffects) ||
        entry.firedEffects.some((key) => typeof key !== 'string')
      ) {
        problems.push('executionLog entry must have node and firedEffects');
        break;
      }
    }
  }
  if (typeof input.recordedAt !== 'string') problems.push('recordedAt must be a string');
  if (problems.length > 0) return err(problems.join('; '));
  return {
    ok: true,
    value: {
      threadId: input.threadId as string,
      checkpoint: {
        next: (input.checkpoint as Record<string, unknown>).next as string,
        values: (input.checkpoint as Record<string, unknown>).values as Record<string, unknown>,
      },
      executionLog: (input.executionLog as Array<{ node: string; firedEffects: string[] }>).map(
        (entry) => ({
          node: entry.node,
          firedEffects: [...entry.firedEffects],
        }),
      ),
      recordedAt: input.recordedAt as string,
    },
  };
}

// Appends one recording as a JSONL line, creating parent directories.
export function saveThread(path: string, recording: ThreadRecording): Result<true> {
  try {
    mkdirSync(dirname(path), { recursive: true });
    appendFileSync(path, `${JSON.stringify(recording)}\n`, 'utf8');
    return { ok: true, value: true };
  } catch (cause) {
    return err(`cannot write ${path}: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

// Loads every recording line of a JSONL file.
export function loadThread(path: string): Result<ThreadRecording[]> {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return err(`cannot read ${path}`);
  }
  const recordings: ThreadRecording[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === undefined || line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return err(`${path} line ${i + 1}: not valid JSON`);
    }
    const recording = parseRecording(parsed);
    if (!recording.ok) return err(`${path} line ${i + 1}: ${recording.error}`);
    recordings.push(recording.value);
  }
  return { ok: true, value: recordings };
}

// Loads a recordings directory. Every entry must be a thread recording file;
// anything else is rejected so stale or misplaced JSON never reaches a replay.
export function loadRecordingsDir(dir: string): Result<ThreadRecording[]> {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return err(`cannot read recordings directory ${dir}`);
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const recordings: ThreadRecording[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (!entry.isFile()) {
      return err(`${entry.name} is not a thread recording file`);
    }
    if (entry.name.endsWith('.jsonl')) {
      const loaded = loadThread(path);
      if (!loaded.ok) return err(`${entry.name}: ${loaded.error}`);
      recordings.push(...loaded.value);
      continue;
    }
    if (!entry.name.endsWith('.json')) {
      return err(`${entry.name} is not a thread recording file`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      return err(`${entry.name} is not valid JSON`);
    }
    const recording = parseRecording(parsed);
    if (!recording.ok) return err(`${entry.name} is not a thread recording: ${recording.error}`);
    recordings.push(recording.value);
  }
  return { ok: true, value: recordings };
}
