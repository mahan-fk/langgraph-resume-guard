import { diff } from './differ';
import { effectsOnRoute, resumeThread } from './replay';
import type { ChangeVerdict, GraphSpec, ReplayOutcome, ThreadRecording } from './types';

export interface GuardOutcome {
  verdicts: ChangeVerdict[];
  status: 'PASS' | 'FAIL';
  safeCount: number;
  breakingCount: number;
  replays: ReplayOutcome[];
  summary: string;
  threadLines: string[];
}

export function describeReplay(outcome: ReplayOutcome): string {
  if (outcome.blocked) return `BLOCKED — ${outcome.divergences.join('; ')}`;
  if (!outcome.resumed) return `STALL — ${outcome.divergences.join('; ')}`;
  const divergences = outcome.divergences.length === 0 ? 'none' : outcome.divergences.join('; ');
  return `resumed, reexecutions=${outcome.reexecutions.length}, divergences=${divergences}`;
}

// Safe changes force zero replays. Breaking changes replay every recording
// against the new spec and report one line per thread as replay evidence.
export async function runGuard(
  oldSpec: GraphSpec,
  newSpec: GraphSpec,
  recordings: ThreadRecording[],
): Promise<GuardOutcome> {
  const verdicts = diff(oldSpec, newSpec, { recordings });
  const breakingCount = verdicts.filter((verdict) => verdict.breaking).length;
  const safeCount = verdicts.length - breakingCount;
  if (breakingCount === 0) {
    return {
      verdicts,
      status: 'PASS',
      safeCount,
      breakingCount: 0,
      replays: [],
      threadLines: [],
      summary: `GUARD: PASS — ${safeCount} safe changes, 0 forced replays`,
    };
  }
  const replays: ReplayOutcome[] = [];
  for (const recording of recordings) {
    const expectedKeys = effectsOnRoute(oldSpec, recording.checkpoint.next);
    replays.push(await resumeThread(newSpec, recording, expectedKeys));
  }
  const threadLines = replays.map(
    (replay) => `thread ${replay.threadId}: ${describeReplay(replay)}`,
  );
  return {
    verdicts,
    status: 'FAIL',
    safeCount,
    breakingCount,
    replays,
    threadLines,
    summary: `GUARD: FAIL — ${breakingCount} breaking, ${safeCount} safe changes, ${replays.length} replays`,
  };
}
