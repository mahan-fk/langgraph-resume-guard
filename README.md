# langgraph-resume-guard

A pre-merge guard for LangGraph (v1) graph changes. Production StateGraph apps hold threads that are paused mid-run at human-approval interrupts (`interrupt()` waiting for a `Command` resume). When a PR changes the graph, those paused threads are asked to resume inside a graph that no longer matches the one they paused in: nodes they still owe may be gone, state fields they carry may be deleted, the approval gate may have moved. This tool makes that risk a CI signal.

It works in two layers:

1. A static diff engine compares two graph spec versions (JSON) and classifies every change into one of ten change kinds against eight documented compatibility rules (rule ids `RG-RENAME`, `RG-DELETE`, `RG-STATE-TIGHTEN`, `RG-REDUCER`, `RG-INTERRUPT-MOVE`, `RG-EARLY-EFFECT`, `RG-EDGE`, `RG-ADDITIVE`).
2. Safe changes end the check immediately with zero forced replays. Breaking changes are replayed against real recorded paused threads: the harness compiles the new spec into a real `StateGraph` on a `MemorySaver`, runs it up to its pause point, resumes it with a `Command`, and reports evidence per thread: resumed, completed, re-executions (counted by side-effect idempotency key), and divergences.

## Why

LangGraph checkpoints give you persistence, and the platform survives most schema evolution, but "the thread still runs" is not "the thread still runs correctly". A renamed node orphans the pending step the checkpoint addresses by name; a rewired edge can route a resumed thread past the payment it still owes; a moved interrupt can let it skip approval entirely; a changed reducer can merge recorded state differently on resume. None of these fail at deploy time; they fail silently the next time a human approves a paused thread. langgraph-resume-guard replays the actual paused threads against the new graph before the merge and fails the PR when the resume cannot be trusted.

## Install

Requires Bun (measured on 1.3.14). `@langchain/langgraph` 1.8.1 and `commander` 15.1.0 are regular dependencies.

```
git clone <this repo>
cd langgraph-resume-guard
bun install
```

Run the CLI as `bun src/cli/index.ts <command>` from the repo root. `package.json` also declares the `langgraph-resume-guard` bin pointing at `src/cli/index.ts`, so `bun link` puts it on your PATH.

## Quickstart

Diff two spec versions (informational, always exits 0 on readable input). Real output from the `rename-node` scenario:

```
$ bun src/cli/index.ts diff fixtures/scenarios/rename-node/old.json fixtures/scenarios/rename-node/new.json
BREAKING RG-RENAME rename-node: node 'approver' renamed to 'reviewer'; paused threads checkpointing 'approver' can no longer resume
1 changes (1 breaking, 0 safe)
```

The check command takes a recordings directory of paused threads and exits 0 only when every change is safe. Real output from the `add-node-safe` scenario (the recordings directory holds only `ThreadRecording` files, one per `.json`/`.jsonl` entry):

```
$ bun src/cli/index.ts check fixtures/scenarios/add-node-safe/old.json \
    fixtures/scenarios/add-node-safe/new.json --recordings <recordings-dir>
SAFE RG-ADDITIVE add-node: node 'emailer' added; no side effects before the interrupt gate
GUARD: PASS — 1 safe changes, 0 forced replays
```

When a change is breaking, every recording is replayed against the new spec and the per-thread evidence is printed. Real output from the `approval-payment-rerun` scenario, where a rewired approval edge re-runs a payment:

```
BREAKING RG-EDGE rewrite-edge: edges rewired: removed approver->END, charger->approver, planner->charger; added approver->charger, charger->END, planner->approver
GUARD: FAIL — 1 breaking, 0 safe changes, 1 replays
thread t-approval-payment-rerun: resumed, reexecutions=1, divergences=none
```

A thread that cannot resume at all reports the reason instead:

```
thread t-rename-node: STALL — stall: checkpoint.next names a node absent from the new spec
```

Exit codes:

| Code | Meaning |
| --- | --- |
| 0 | `diff`: changes printed (informational). `check`: every change safe, zero forced replays |
| 1 | `check`: breaking changes found, every recording replayed (`GUARD: FAIL`) |
| 2 | input error: unreadable or invalid spec, recordings directory, or bad command line |

One sharp edge worth knowing on day one: the `--recordings` directory must contain only `ThreadRecording` files (`.json` or `.jsonl`, no subdirectories). The scenario directories under `fixtures/scenarios/` also hold `old.json`, `new.json` and `expected.json`, so pointing `--recordings` at one fails with exit 2 (`expected.json is not a thread recording: threadId must be a non-empty string; ...`). Copy the `recording.json` files into a temp directory first. See FAILURES.md for the documented sharp edges.

## The scenario corpus

Eleven scenarios under `fixtures/scenarios/` each pin an old spec, a new spec changed in exactly one way, a paused recording captured by a real `recordThread` run of the old spec (genuine `MemorySaver` checkpoint and execution log, not hand-authored data), and an `expected.json` oracle. All eleven are green. The full table with the ground-truth oracles is generated into `fixtures/README.md` by `bun scripts/gen-fixtures.ts`; the summary:

| Scenario | Change kind | Rule | Gate | Replay evidence |
| --- | --- | --- | --- | --- |
| `rename-node` | rename-node | RG-RENAME | breaking | replay stalls: checkpoint.next names a node absent from the new spec |
| `delete-node` | delete-node | RG-DELETE | breaking | payment never fires (missing side effect `order-pay-delete-node`) |
| `remove-state-field` | remove-state-field | RG-STATE-TIGHTEN | breaking | resume blocked: state field `items` missing from new spec |
| `narrow-state-type` | narrow-state-type | RG-STATE-TIGHTEN | breaking | resume blocked: declared type contradicts the recorded shape |
| `change-reducer` | change-reducer | RG-REDUCER | breaking | reducer changed for field `items`: recorded array merges differently |
| `move-interrupt` | move-interrupt | RG-INTERRUPT-MOVE | breaking | resumed thread pauses at the new gate (`charger`), no divergence (conservative) |
| `approval-payment-rerun` | rewrite-edge | RG-EDGE | breaking | reexecutions 1, the double-payment catch |
| `rewrite-edge` | rewrite-edge | RG-EDGE | breaking | missing side effect `order-pay-rewrite-edge` |
| `add-early-effect` | add-early-side-effect | RG-EARLY-EFFECT | breaking | conservative over-flag; replay shows reexecutions 0, divergences none |
| `add-node-safe` | add-node | RG-ADDITIVE | safe | zero forced replays, clean resume |
| `add-optional-field` | add-optional-field | RG-ADDITIVE | safe | zero forced replays, clean resume |

The nine breaking scenarios map onto the hazard rules (`RG-STATE-TIGHTEN` covers both the remove-field and narrow-type shapes, `RG-EDGE` both edge scenarios); the two `add-*` scenarios exercise the safe path. `bun scripts/gen-fixtures.ts` regenerates the corpus and self-asserts that each recording pauses where the oracle says it does.

## The zero-replay fast path

Safe changes never touch the replay engine. `runGuard` classifies every diff; when all verdicts are safe, the check prints `GUARD: PASS` with `0 forced replays` and exits 0 without building a graph or a checkpointer. The clean-resume guarantee on the safe path is the inverse of the failure evidence on the breaking path: zero re-executions, only post-resume effects fire. This matters for CI cost: the static diff median runs 0.034 ms while a single replay runs 2.3 to 3.7 ms, so the fast path is roughly 70 to 110 times cheaper than replaying; only breaking changes pay for graph compilation and resume.

## Repo layout

| Path | Contents |
| --- | --- |
| `src/core/types.ts` | the shared contract: spec shapes, ten `CHANGE_KINDS`, eight `RULE_IDS`, verdict and replay types |
| `src/core/differ.ts` | structural diff and the verdict rules, including `earlyEffectNodes` for the pre-gate reachability check |
| `src/core/guard.ts` | `runGuard`: verdict folding, the zero-replay fast path, per-thread evidence lines |
| `src/core/replay.ts` | `buildGraph`, `recordThread`, `resumeThread`, `walkFrom`, `effectsOnRoute` |
| `src/adapters/spec-io.ts` | strict spec and recording JSON/JSONL IO with exact validation errors |
| `src/cli/index.ts` | `diff` and `check` commands wired through commander |
| `test/unit`, `test/integration`, `test/adversarial` | unit, CLI/corpus integration and adversarial (fast-check) suites |
| `test/helpers/scenario.ts` | the corpus loader shared by tests, bench and fixtures |
| `fixtures/scenarios/` | the eleven-scenario corpus plus `fixtures/README.md` |
| `bench/` | timing harness (`bench.ts`), evidence-matrix chart writer (`chart.ts`), committed `chart.svg` |
| `scripts/` | `gate.ts` (the release gate) and `gen-fixtures.ts` (corpus generator) |
| `docs/` | architecture documentation |
| `.github/workflows/ci.yml` | verify workflow: lint, types, tests, gate and bench on ubuntu and macos |

## Scripts

| Command | What it does |
| --- | --- |
| `bun test` | run the full suite |
| `bun run lint` | `biome check .` |
| `bun run format` | `biome format --write .` |
| `bun run typecheck` | `tsc --noEmit` |
| `bun run gate` | `bun scripts/gate.ts`: lint, types, tests, coverage, CLI acceptance, corpus oracle, chart and hygiene checks, all in one gate |
| `bun run bench` | timing harness over the real corpus, writes `bench/results.json` and `bench/results.csv` |
| `bun run chart` | regenerate `bench/chart.svg`, the 2x2 evidence matrix built from the fixtures |

## Verified numbers

Measured on this checkout, bun 1.3.14 on linux:

- `bun test`: 188 pass, 0 fail, across 7 test files (4 unit, 2 integration, 1 adversarial). The `expect()` call count varies slightly between runs (446 observed) because the fast-check property tests are seeded randomly.
- `bun run gate`: all nine checks green. Coverage floor is 85% lines and funcs; measured overall 96.7% lines, 100.0% funcs (exempted files excluded). Per file: `differ.ts` 100 / 99.6, `spec-io.ts` 100 / 95.9, `replay.ts` 100 / 96.1, `guard.ts` and `types.ts` 100 / 100, the corpus loader `test/helpers/scenario.ts` 100 / 89.6. `src/cli/index.ts` is exercised end to end through spawned subprocesses in `test/integration/cli.test.ts`, so the in-process coverage table does not include it.
- Bench medians (30 runs, 3 warmups, committed in `bench/results.json`): guard static diff 0.034 ms, `recordThread` 2.771 ms, `resumeThread` 2.335 ms on the stall path and 3.724 ms on the clean path, spec-io roundtrip 0.033 ms, corpus load of all 11 scenarios 0.379 ms. Full table and method in BENCHMARKS.md.

## Further documentation

- docs/architecture.md: the differ to guard to replay data flow, the corpus loader, the JSONL recording format, and the divergence taxonomy.
- DECISIONS.md: the design decisions and their trade-offs.
- LIMITATIONS.md: what the guard deliberately does not attempt.
- FAILURES.md: documented sharp edges and known failure modes.
- BENCHMARKS.md: the timing table, method and reproduction steps.
- SECURITY.md: the trust model.

## License

MIT.
