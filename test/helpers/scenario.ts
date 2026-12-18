import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRecording, specFromJson } from '../../src/adapters/spec-io';
import type { GraphSpec, Result, ThreadRecording } from '../../src/core/types';
import { CHANGE_KINDS, RULE_IDS } from '../../src/core/types';

export const SCENARIO_ROOT = join(import.meta.dir, '..', '..', 'fixtures', 'scenarios');

export const SCENARIO_NAMES = [
  'add-early-effect',
  'add-node-safe',
  'add-optional-field',
  'approval-payment-rerun',
  'change-reducer',
  'delete-node',
  'move-interrupt',
  'narrow-state-type',
  'remove-state-field',
  'rename-node',
  'rewrite-edge',
];

export interface ScenarioExpectation {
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

export interface Scenario {
  name: string;
  dir: string;
  oldSpec: GraphSpec;
  newSpec: GraphSpec;
  recording: ThreadRecording;
  expected: ScenarioExpectation;
}

function readRequired(path: string): Result<string> {
  try {
    return { ok: true, value: readFileSync(path, 'utf8') };
  } catch {
    return { ok: false, error: `cannot read ${path}` };
  }
}

function parseJson(text: string, path: string): Result<unknown> {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (cause) {
    return {
      ok: false,
      error: `${path} is not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
    };
  }
}

export function loadScenario(name: string): Result<Scenario> {
  const dir = join(SCENARIO_ROOT, name);
  const oldText = readRequired(join(dir, 'old.json'));
  if (!oldText.ok) return oldText;
  const newText = readRequired(join(dir, 'new.json'));
  if (!newText.ok) return newText;
  const recText = readRequired(join(dir, 'recording.json'));
  if (!recText.ok) return recText;
  const expText = readRequired(join(dir, 'expected.json'));
  if (!expText.ok) return expText;
  const oldSpec = specFromJson(oldText.value);
  if (!oldSpec.ok) return { ok: false, error: `${name}/old.json: ${oldSpec.error}` };
  const newSpec = specFromJson(newText.value);
  if (!newSpec.ok) return { ok: false, error: `${name}/new.json: ${newSpec.error}` };
  const recParsed = parseJson(recText.value, join(dir, 'recording.json'));
  if (!recParsed.ok) return recParsed;
  const recording = parseRecording(recParsed.value);
  if (!recording.ok) return { ok: false, error: `${name}/recording.json: ${recording.error}` };
  const expParsed = parseJson(expText.value, join(dir, 'expected.json'));
  if (!expParsed.ok) return expParsed;
  const expected = expParsed.value as ScenarioExpectation;
  if (!CHANGE_KINDS.includes(expected.changeKind as (typeof CHANGE_KINDS)[number])) {
    return { ok: false, error: `${name}/expected.json: unknown changeKind ${expected.changeKind}` };
  }
  if (!RULE_IDS.includes(expected.ruleId as (typeof RULE_IDS)[number])) {
    return { ok: false, error: `${name}/expected.json: unknown ruleId ${expected.ruleId}` };
  }
  return {
    ok: true,
    value: {
      name,
      dir,
      oldSpec: oldSpec.value,
      newSpec: newSpec.value,
      recording: recording.value,
      expected,
    },
  };
}

export function loadAllScenarios(): Result<Scenario[]> {
  const scenarios: Scenario[] = [];
  for (const name of SCENARIO_NAMES) {
    const loaded = loadScenario(name);
    if (!loaded.ok) return loaded;
    scenarios.push(loaded.value);
  }
  return { ok: true, value: scenarios };
}
