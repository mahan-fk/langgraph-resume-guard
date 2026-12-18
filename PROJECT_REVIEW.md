# PROJECT_REVIEW.md — langgraph-resume-guard

Internal engineering review. All numbers were re-verified by executing the commands on 2026-12-18 (Bun 1.3.14, Linux, @langchain/langgraph 1.8.1); transcript at the end. The README is the public contract; this file is for the author and reviewers.

## 1. What the project is

A pre-merge guard for LangGraph (v1) graph changes. Production StateGraph apps hold threads paused mid-run at human-approval interrupts; when a PR changes the graph, those threads are asked to resume inside a graph that no longer matches the one they paused in. The guard classifies the change with static rules (10 change kinds, 8 rule ids) and, for breaking changes, replays recorded paused threads (real `StateGraph` on a `MemorySaver`, genuine `interrupt()`, real `Command` resume) to produce per-thread evidence: stalls, unapproved payments, never-fired payments, double payments. v0.1.0, pre-release, no npm package, no external users. 5 commits, tag `v0.1.0`. LICENSE file was missing at audit time and is added at packaging (MIT, per package.json).

The one-line framing: **every deploy is a migration for every paused thread.** The official docs state that a deploy applies the latest graph to all existing threads; the guard turns that documented risk into a CI signal.

## 2. Architecture

| Module | Responsibility |
| --- | --- |
| `src/core/differ.ts` | structural diff of old/new specs; the 10 change kinds mapped to 8 rules (`RG-RENAME` .. `RG-ADDITIVE`); `earlyEffectNodes` reachability for the early-effect rule |
| `src/core/guard.ts` | `runGuard`: verdict folding, the zero-replay fast path, per-thread evidence lines |
| `src/core/replay.ts` | `recordThread`, `resumeThread`, `walkFrom`, `effectsOnRoute`: real LangGraph execution on `MemorySaver` (graph construction is module-internal) |
| `src/adapters/spec-io.ts` | strict spec and recording JSON/JSONL IO; all problems listed in one message; all-or-nothing recordings-directory loader |
| `src/cli/index.ts` | `diff` (informational) and `check` (the gate); commander usage failures remapped to exit 2 |

Two stages by design: the differ decides which threads are at risk; only the replay can say what actually happens to them. Safe-only runs never build a graph (`GUARD: PASS` with zero forced replays, exit 0).

## 3. Core abstractions

- **`ThreadRecording`**: a small structural contract (threadId, checkpoint `next` and `values`, execution log, `recordedAt`), written and read as JSONL. Deliberately not a serialized LangGraph checkpoint blob (see design decisions).
- **Greppable rule ids**: every verdict cites `RG-<RULE>` plus the change kind and an evidence sentence; an engineer greps the id across repo, tests, and docs to land on the exact hazard.
- **Idempotency keys as the re-execution currency**: a re-execution is a side-effect key that fires after the resume and had also fired in the recorded original run. This makes double payment the unit of failure and survives replay determinism noise.
- **`expected.json` oracles**: every scenario directory carries its own ground truth (breaking, changeKind, ruleId, forcesReplay, expectResumed/Completed/PauseNode/Reexecutions, divergence/evidence fragments); tests and bench load the same scenarios through the same loader.

## 4. Public API surface

`diff(oldSpec, newSpec, { recordings })` returns `ChangeVerdict[]`; `runGuard(...)` returns the `GuardOutcome` (verdicts, safeCount, breakingCount, replays, status, summary, threadLines); `recordThread(spec)` captures a recording from a real run to its pause point; `resumeThread(spec, recording, expectedEffectKeys?)` returns the `ReplayOutcome` (blocked, resumed, completed, pauseNode, firedPostResume, reexecutions, divergences); `specFromJson`, `parseRecording`, `saveThread`, `loadThread`, `loadRecordingsDir` are the strict IO layer. Shared contract (spec shapes, `CHANGE_KINDS`, `RULE_IDS`) in `src/core/types.ts`.

## 5. Dependencies and runtime

`@langchain/langgraph` 1.8.1 and `commander` 15.1.0 are the only runtime dependencies. Bun required for the CLI entry and test runner. No database, no server: `MemorySaver` plus JSONL keeps the guard dependency-free (at the documented cost that only `MemorySaver` is exercised).

## 6. Execution workflow

`check <old> <new> --recordings <dir>`: load specs strictly, diff, fold verdicts. All safe: exit 0, zero forced replays, no graph built. Any breaking: every recording is replayed (`resumeThread` re-runs the new graph from START to its own pause point, then resumes with `Command`), per-thread evidence printed, exit 1. Input errors exit 2. The exit codes are load-bearing for CI.

## 7. Key design decisions (full rationale in DECISIONS.md)

1. **Replay as an evidence layer over static rules**: static rules both over-flag (early effects) and under-flag (a rewired approval edge re-firing a shared payment key); only replay resolves the difference.
2. **Re-run and resume over checkpoint reconstruction**: synthesizing a checkpoint by hand (`put`/`putWrites` with invented ids and a `__interrupt__` write) was rejected because it couples the guard to private `MemorySaver` shapes; the re-run approach uses only the public builder/invoke/getState surface.
3. **Journal slicing**: the reconstruction phase's own journal entries are sliced off before evidence accounting, so pre-resume re-fires never pollute the re-execution count. The recorded pause already owns that work.
4. **Renames reported once**: a removed node paired with a structurally identical added node is a single `rename-node` verdict, and the rename-consumed node is excluded from interrupt-move analysis (no spurious double verdicts).
5. **Zero-replay fast path**: safe changes end the check immediately; the static diff median (0.034 ms) is roughly 70 to 110 times cheaper than a replay (2.335 to 3.724 ms), which is what makes the gate viable in the inner CI loop.
6. **MemorySaver with one-line JSONL recordings**: keeps the guard dependency-free and the recorded shape a small structural contract.

## 8. Testing discipline

188 tests across 7 files (0 failures): unit (differ rules, guard folding, replay outcomes, strict IO), integration (the 11-scenario corpus oracle end to end; CLI acceptance through spawned subprocesses asserting exit codes and output lines), adversarial (fast-check properties over generated specs, including `diff(a, a)` is empty for every generated spec). The recordings are real `recordThread` captures (the generator self-asserts the pause point before writing them), so divergence is a fact about runtime behavior, not hand-authored data. Release gate: lint, strict types, tests (floor 170), coverage (96.7% lines / 100.0% functions), CLI acceptance, corpus oracle, chart, hygiene (no markers, no emoji, no em dashes in comments). CI on ubuntu + macos.

## 9. Evidence inventory

| Claim | Measured | How | Environment | Deterministic | Synthetic / production |
| --- | --- | --- | --- | --- | --- |
| 188 tests, 0 fail, 446 expects (7 files) | suite | `bun test`, 2026-12-18 | Bun 1.3.14, Linux | yes (seeded fast-check) | n/a |
| Gate green (9 checks incl. coverage 96.7/100.0) | release gate | `bun run gate`, 2026-12-18 | same | yes | n/a |
| Static diff median 0.0340 ms (p95 0.0655) | differ latency | bench, 30 runs, 3 warmups | same | medians machine-relative | synthetic specs (the committed corpus) |
| recordThread 2.7707 ms; resumeThread stall 2.3350 / clean 3.7245; spec-io 0.0326; loadScenario x11 0.3790 | replay latency | same harness, real corpus | same | machine-relative | synthetic scenarios with real recorded captures |
| 11 scenarios green, 4 headline outcomes (stall, unapproved payment, never-fired payment, double payment) | corpus oracle | gate corpus check + CLI runs, 2026-12-18 | same | yes | synthetic: one-change scenarios with ground-truth oracles; recordings are real captures of synthetic specs |
| Evidence matrix quadrants 2/0/2/7 (safe/clean, safe/evidence, breaking/clean, breaking/evidence) | chart data | `bun run chart` from fixtures | same | yes | synthetic |
| Deploy-applies-to-all-threads semantics | documented behavior | official LangGraph JS docs (backward-compatibility page), checked Dec 2026 | n/a | n/a | upstream fact |
| Silent-completion-on-Python measurement | third-party measurement | Soba Labs blog post (Nov 2026), sobalabs.ai/blog/langgraph-interrupt-paused-threads-deploy | n/a | n/a | upstream fact, **Python**; our own measurements are JS and make no Python claim |

## 10. Technical limitations (full list in LIMITATIONS.md)

Static rules over-flag by design (early effects, moved interrupts). State tightening is unconditionally breaking. `MemorySaver` only (Postgres/Redis/SQLite checkpointers not exercised). One thread per recording (no cross-thread interference modeling). No distributed tracing behind side effects. Replay measures the post-resume path only. Real node code, conditional routing, and payload schemas are outside the spec contract (nodes run as the deterministic harness synthesis).

## 11. Integration scenarios

- Pre-merge CI on every PR that touches graph specs, with recordings captured from staging.
- Release pipelines: record threads before a release train, gate the spec diff against them.
- Companion to the official manual discipline (drain, staging spot-checks via time-travel, version stamping): the guard automates the spot-check and adds evidence a human review does not produce.

## 12. What a reviewer should challenge (and where the answer lives)

- "Replay re-executes side effects." Correct and unavoidable (DECISIONS.md); sandbox paid or dangerous tools before replaying production threads, or replay only recorded staging threads.
- "Your recordings are synthetic." The scenarios are one-change synthetic specs with real captured recordings and self-asserting oracles; a green replay is a sample, not a proof (LIMITATIONS.md).
- "A gate that approves under the same names but different business logic is invisible." True; that is the documented version-stamping gap. The guard cannot protect unversioned threads retroactively.
- "Why not reconstruct the checkpoint directly?" Rejected design (DECISIONS.md): private saver shapes, journal slicing instead; the re-run approach uses only public API surface.
- "What about Python?" Our measurements are LangGraph JS with MemorySaver. The silent-completion measurement in the wild was Python. Both facts are stated; no cross-runtime claim is made.
- "What went wrong during development?" FAILURES.md: the recordings-directory strictness (pointing at a scenario directory fails loudly with a four-problem message), the measured over-flag output, duplicate state-field rejection, and the reflexivity guarantee (`diff(a, a)` empty, property-asserted).

## 13. Verification transcript (2026-12-18)

```text
$ bun test
 188 pass / 0 fail / 446 expect() calls / Ran 188 tests across 7 files.

$ bun run gate
GATE PASSED — all checks green.   (coverage 96.7% lines / 100.0% functions, 11 scenarios green)

$ bun src/cli/index.ts check fixtures/scenarios/add-node-safe/old.json fixtures/scenarios/add-node-safe/new.json --recordings /tmp/recs-safe
SAFE RG-ADDITIVE add-node: node 'emailer' added; no side effects before the interrupt gate
GUARD: PASS — 1 safe changes, 0 forced replays   (exit 0)

$ bun src/cli/index.ts check fixtures/scenarios/approval-payment-rerun/old.json fixtures/scenarios/approval-payment-rerun/new.json --recordings /tmp/recs-pay
BREAKING RG-EDGE rewrite-edge: edges rewired: ...
GUARD: FAIL — 1 breaking, 0 safe changes, 1 replays
thread t-approval-payment-rerun: resumed, reexecutions=1, divergences=none   (exit 1)
```
