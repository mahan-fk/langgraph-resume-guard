import { describe, expect, test } from 'bun:test';
import { diff } from '../../src/core/differ';
import { runGuard } from '../../src/core/guard';
import { effectsOnRoute, resumeThread } from '../../src/core/replay';
import { CHANGE_KINDS, RULE_IDS } from '../../src/core/types';
import type { Scenario } from '../helpers/scenario';
import { loadAllScenarios, loadScenario, SCENARIO_NAMES } from '../helpers/scenario';

function mustLoad(name: string): Scenario {
  const loaded = loadScenario(name);
  if (!loaded.ok) throw new Error(loaded.error);
  return loaded.value;
}

describe('corpus oracle matrix', () => {
  for (const name of SCENARIO_NAMES) {
    test(`scenario ${name}`, async () => {
      const scenario = mustLoad(name);
      const verdicts = diff(scenario.oldSpec, scenario.newSpec, {
        recordings: [scenario.recording],
      });
      const match = verdicts.find((verdict) => verdict.kind === scenario.expected.changeKind);
      expect(match).toBeDefined();
      if (match === undefined) return;
      expect(match.ruleId).toBe(scenario.expected.ruleId as (typeof RULE_IDS)[number]);
      expect(match.breaking).toBe(scenario.expected.breaking);
      expect(match.forcesReplay).toBe(scenario.expected.forcesReplay);
      if (scenario.expected.expectEvidenceContains !== null) {
        expect(match.evidence).toContain(scenario.expected.expectEvidenceContains);
      }
      const keys = effectsOnRoute(scenario.oldSpec, scenario.recording.checkpoint.next);
      const outcome = await resumeThread(scenario.newSpec, scenario.recording, keys);
      expect(outcome.resumed).toBe(scenario.expected.expectResumed);
      expect(outcome.completed).toBe(scenario.expected.expectCompleted);
      expect(outcome.pauseNode).toBe(scenario.expected.expectPauseNode);
      expect(outcome.reexecutions).toHaveLength(scenario.expected.expectReexecutions);
      if (scenario.expected.expectDivergenceContains === null) {
        expect(outcome.divergences).toEqual([]);
      } else {
        expect(
          outcome.divergences.some((d) =>
            d.includes(scenario.expected.expectDivergenceContains ?? ''),
          ),
        ).toBe(true);
      }
      const guard = await runGuard(scenario.oldSpec, scenario.newSpec, [scenario.recording]);
      expect(guard.status).toBe(scenario.expected.breaking ? 'FAIL' : 'PASS');
      expect(guard.replays).toHaveLength(scenario.expected.breaking ? 1 : 0);
    });
  }
  test('all 11 scenarios load', () => {
    const loaded = loadAllScenarios();
    expect(loaded.ok).toBe(true);
    if (loaded.ok) expect(loaded.value).toHaveLength(11);
  });
  test('every scenario directory exists exactly once', () => {
    const loaded = loadAllScenarios();
    if (!loaded.ok) throw new Error(loaded.error);
    const names = loaded.value.map((scenario) => scenario.name).sort();
    expect(new Set(names).size).toBe(11);
  });
  test('reflexivity holds for every corpus spec', () => {
    const loaded = loadAllScenarios();
    if (!loaded.ok) throw new Error(loaded.error);
    for (const scenario of loaded.value) {
      expect(
        diff(scenario.oldSpec, scenario.oldSpec, { recordings: [scenario.recording] }),
      ).toEqual([]);
      expect(
        diff(scenario.newSpec, scenario.newSpec, { recordings: [scenario.recording] }),
      ).toEqual([]);
    }
  });
  test('every expected change kind is a registered kind', () => {
    const loaded = loadAllScenarios();
    if (!loaded.ok) throw new Error(loaded.error);
    for (const scenario of loaded.value) {
      expect(
        CHANGE_KINDS.includes(scenario.expected.changeKind as (typeof CHANGE_KINDS)[number]),
      ).toBe(true);
      expect(RULE_IDS.includes(scenario.expected.ruleId as (typeof RULE_IDS)[number])).toBe(true);
    }
  });
  test('corpus covers both safe and breaking outcomes', () => {
    const loaded = loadAllScenarios();
    if (!loaded.ok) throw new Error(loaded.error);
    const safe = loaded.value.filter((scenario) => !scenario.expected.breaking);
    const breaking = loaded.value.filter((scenario) => scenario.expected.breaking);
    expect(safe.length).toBe(2);
    expect(breaking.length).toBe(9);
  });
});
