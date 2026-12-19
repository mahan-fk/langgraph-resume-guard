# langgraph-resume-guard

Pre-merge guard for LangGraph (v1) graph changes: static diff rules plus replay against recorded paused threads.

Production StateGraph apps hold threads that are paused mid-run at human-approval interrupts (`interrupt()` waiting for a `Command` resume). When a PR changes the graph, those paused threads are asked to resume inside a graph that no longer matches the one they paused in: nodes they still owe may be gone, state fields they carry may be deleted, the approval gate may have moved. The [official LangGraph JS docs](https://docs.langchain.com/oss/javascript/langgraph/backward-compatibility) are explicit that a deploy applies the latest graph to all existing threads, so every deploy is a migration for every paused thread. This tool makes that risk a CI signal. It ships as a CLI (`langgraph-resume-guard diff` / `check`) and as a small typed library (`diff`, `runGuard`, `recordThread`, `resumeThread`).

## A minimal run

Clone, `bun install`, then diff two spec versions (informational, always exits 0 on readable input). Real output from the `rename-node` scenario in this repo:

```bash
$ bun src/cli/index.ts diff fixtures/scenarios/rename-node/old.json fixtures/scenarios/rename-node/new.json
BREAKING RG-RENAME rename-node: node 'approver' renamed to 'reviewer'; paused threads checkpointing 'approver' can no longer resume
1 changes (1 breaking, 0 safe)
```

## Install (from source)

Requires [Bun](https://bun.sh) (measured on 1.3.14). `@langchain/langgraph` 1.8.1 and `commander` 15.1.0 are regular dependencies; there is no npm package yet.

```bash
git clone https://github.com/mahan-fk/langgraph-resume-guard
cd langgraph-resume-guard
bun install
```

Run the CLI as `bun src/cli/index.ts <command>` from the repo root. `package.json` also declares the `langgraph-resume-guard` bin pointing at `src/cli/index.ts`, so `bun link` puts it on your PATH.

## Quick start

The check command takes a recordings directory of paused threads and exits 0 only when every change is safe. The `--recordings` directory must contain only `ThreadRecording` files (`.json` or `.jsonl`, no subdirectories); copy a `recording.json` out of a scenario directory first, because the scenario directories also hold `old.json`, `new.json` and `expected.json`, which are not recordings (pointing `--recordings` at a scenario directory fails with exit 2).

Safe change, zero replays (the `add-node-safe` scenario, captured on this checkout):

```bash
$ mkdir -p /tmp/recs-safe && cp fixtures/scenarios/add-node-safe/recording.json /tmp/recs-safe/
$ bun src/cli/index.ts check fixtures/scenarios/add-node-safe/old.json \
    fixtures/scenarios/add-node-safe/new.json --recordings /tmp/recs-safe
SAFE RG-ADDITIVE add-node: node 'emailer' added; no side effects before the interrupt gate
GUARD: PASS — 1 safe changes, 0 forced replays
```

Exit code 0. No graph was built: safe changes never touch the replay engine.

Breaking change, replayed with evidence (the `approval-payment-rerun` scenario, where a rewired approval edge re-runs a payment under the same idempotency key):

```bash
$ mkdir -p /tmp/recs-pay && cp fixtures/scenarios/approval-payment-rerun/recording.json /tmp/recs-pay/
$ bun src/cli/index.ts check fixtures/scenarios/approval-payment-rerun/old.json \
    fixtures/scenarios/approval-payment-rerun/new.json --recordings /tmp/recs-pay
BREAKING RG-EDGE rewrite-edge: edges rewired: removed approver->END, charger->approver, planner->charger; added approver->charger, charger->END, planner->approver
GUARD: FAIL — 1 breaking, 0 safe changes, 1 replays
thread t-approval-payment-rerun: resumed, reexecutions=1, divergences=none
```

Exit code 1, with `reexecutions=1` as the concrete per-thread evidence: the payment side effect fired again after the resume, under an idempotency key that had already fired in the recorded run.

A thread that cannot resume at all reports the reason instead (the `rename-node` scenario):

```text
thread t-rename-node: STALL — stall: checkpoint.next names a node absent from the new spec
```

Exit codes:

| Code | Meaning |
| --- | --- |
| 0 | `diff`: changes printed (informational). `check`: every change safe, zero forced replays |
| 1 | `check`: breaking changes found, every recording replayed (`GUARD: FAIL`) |
| 2 | input error: unreadable or invalid spec, recordings directory, or bad command line |

See FAILURES.md for the documented sharp edges, including the exact exit-2 message for a non-recording in the recordings directory.

## Features

- Ten change kinds classified against eight documented compatibility rules, every verdict carrying a stable, greppable rule id (`RG-RENAME` ... `RG-ADDITIVE`).
- Zero-replay fast path: safe changes end the check immediately, `GUARD: PASS` with zero forced replays, no graph built. Static diff median 0.034 ms versus 2.335 to 3.724 ms per replay (roughly 70 to 110 times cheaper), so the gate stays cheap in the inner CI loop.
- Replay of real recorded paused threads against the new spec: real `StateGraph` on a `MemorySaver`, genuine `interrupt()` pauses, real `Command` resumes; per-thread evidence (resumed, completed, re-executions counted by idempotency key, divergences).
- An eleven-scenario corpus with ground-truth oracles, all green, including the four money outcomes: renamed node stalls, moved approval gate fires the payment unapproved, rewired edge never fires the owed payment, additive-looking change double-charges.
- Strict spec and recording IO: nodes-as-object enforced, duplicates and unknown edge endpoints rejected, all problems listed in one message; JSONL persistence with an all-or-nothing recordings-directory loader.
- One release gate (`bun run gate`): lint, strict types, tests, coverage, CLI acceptance, corpus oracle, chart, hygiene. 188 tests, 0 failures, 96.7% lines / 100.0% functions coverage at the time of writing.

### The ten change kinds and eight rules

| Change kind | Rule id | Gate | What it catches |
| --- | --- | --- | --- |
| `rename-node` | `RG-RENAME` | breaking | a node a paused thread still addresses by name no longer exists under that name |
| `delete-node` | `RG-DELETE` | breaking* | a node a recorded thread would resume through is deleted (*unreachable deletions are safe) |
| `remove-state-field` | `RG-STATE-TIGHTEN` | breaking | the recorded checkpoint carries a state field the new schema no longer declares |
| `narrow-state-type` | `RG-STATE-TIGHTEN` | breaking | the declared type contradicts the recorded value shape |
| `change-reducer` | `RG-REDUCER` | breaking | recorded state merges differently on resume |
| `move-interrupt` | `RG-INTERRUPT-MOVE` | breaking | the gate a recorded thread paused at moved; recorded threads no longer pause where they used to |
| `rewrite-edge` | `RG-EDGE` | breaking | edges rewired between surviving nodes; a resumed thread can be routed past owed work |
| `add-early-side-effect` | `RG-EARLY-EFFECT` | breaking | an added node fires side effects reachable before the first interrupt (conservative over-flag; see LIMITATIONS.md) |
| `add-node` | `RG-ADDITIVE` | safe | an added node with no pre-gate side effects |
| `add-optional-field` | `RG-ADDITIVE` | safe | an added state field |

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

## CLI reference

```text
$ bun src/cli/index.ts --help
Usage: langgraph-resume-guard [options] [command]

Pre-merge guard for LangGraph (v1) graph changes

Options:
  -V, --version                output the version number
  -h, --help                   display help for command

Commands:
  diff <old> <new>             Classify the changes between two graph specs
                               (informational)
  check [options] <old> <new>  Guard a spec change against recorded paused
                               threads
  help [command]               display help for command
```

`check` requires `--recordings <dir>`, a directory containing only `ThreadRecording` JSON/JSONL files. Exit codes are load-bearing: commander usage failures are remapped to exit 2 so CI never misreads a bad command line as a guard failure.

## Comparison

What exists today, to be fair to all of it:

- **Official LangGraph JS docs (manual guidance).** The [backward-compatibility page](https://docs.langchain.com/oss/javascript/langgraph/backward-compatibility) documents that a deploy applies the latest graph to all existing threads, that renaming or removing a node a thread is about to enter fails the run, and that state-schema tightening breaks old checkpoints. The recommended practice is manual: drain paused threads before a deploy, spot-check copies of production threads in staging using [time-travel](https://docs.langchain.com/oss/javascript/langgraph/use-time-travel) replay, and stamp a version at thread start when business rules may change. The guard automates the staging spot-check and adds evidence a human spot-check does not produce: a per-thread re-execution count. It does not replace draining, and it cannot retroactively protect unversioned threads.
- **LangSmith.** The LangChain platform covers tracing, datasets and experiments for the hosted product. Pre-merge validation of paused JS threads against a candidate graph was not found in its documentation in the searches performed (Dec 2026); the guard is a local, offline CI step, not a competing platform.
- **Soba Labs blog post (Nov 2026, Python).** The closest existing work: it measured a renamed node letting a paused Python thread resume and complete silently, with no error and the approval skipped, contradicting the documented "fails the run" on Python, and published a roughly ten-line `blocked_threads()` pre-deploy snippet. That is a pattern, not a released tool ([sobalabs.ai](https://sobalabs.ai/blog/langgraph-interrupt-paused-threads-deploy)). Our replay evidence goes further than a blocked-thread list: it reports what the resume actually did (stall, blocked, re-executions, divergences).
- **Nothing released.** No released pre-merge guard that validates paused threads against a candidate graph was found in the searches performed (Dec 2026).

One caveat we state plainly: our measurements are LangGraph JS with `MemorySaver`. The silent-completion measurement above was observed on Python. JS and Python behaviors should not be conflated; we make no claim about Python.

## Library API

The CLI is a thin wrapper; everything is importable from `src/`:

```ts
import { diff } from './src/core/differ';
import { runGuard } from './src/core/guard';
import { recordThread, resumeThread } from './src/core/replay';
import { specFromJson, loadRecordingsDir } from './src/adapters/spec-io';
```

- `diff(oldSpec, newSpec, { recordings })` returns `ChangeVerdict[]`: kind, rule id, breaking flag, evidence sentence. `diff(a, a)` is always `[]`.
- `runGuard(oldSpec, newSpec, recordings)` returns a `GuardOutcome`: `verdicts`, `safeCount`, `breakingCount`, `replays`, `status` (`PASS` / `FAIL`), `summary`, `threadLines`. Safe-only runs never enter the replay engine.
- `recordThread(spec)` runs a spec from `START` to its pause point and captures a `ThreadRecording` (checkpoint `next` and `values`, execution log, `recordedAt`).
- `resumeThread(spec, recording, expectedEffectKeys?)` replays a recording against a new spec and returns the `ReplayOutcome`: `blocked`, `resumed`, `completed`, `pauseNode`, `firedPostResume`, `reexecutions`, `divergences`.
- `specFromJson` / `parseRecording` / `saveThread` / `loadThread` / `loadRecordingsDir` are the strict IO layer.

See `src/core/types.ts` for the shared contract (spec shapes, `CHANGE_KINDS`, `RULE_IDS`, verdict and replay types) and docs/architecture.md for the full data flow.

## Architecture

Static diff first, replay second; each stage is a pure module under `src/core/` with no knowledge of the CLI:

```mermaid
flowchart LR
    A[old.json + new.json specs] --> D[differ<br/>10 change kinds / 8 rules]
    R[recordings dir<br/>ThreadRecording JSONL] --> G
    D --> G[guard runGuard]
    G -->|all safe| P[GUARD: PASS<br/>0 forced replays<br/>exit 0]
    G -->|any breaking| B[replay buildGraph + resumeThread<br/>MemorySaver + interrupt + Command]
    B --> E[evidence per thread<br/>resumed / reexecutions / divergences]
    E --> F[GUARD: FAIL<br/>exit 1]
```

Full detail in [docs/architecture.md](docs/architecture.md), including the divergence taxonomy, the corpus loader, and the JSONL recording format.

## Testing strategy

Three layers, 188 tests across 7 files (4 unit, 2 integration, 1 adversarial), 0 failures on this checkout. The `expect()` call count varies slightly between runs (446 observed) because the fast-check property tests are seeded randomly.

- **Unit** (`test/unit/`): differ rules, guard folding, replay outcomes, strict IO, on hand-built minimal specs.
- **Integration** (`test/integration/`): the corpus oracle (all eleven scenarios, asserting each `expected.json` oracle end to end) and CLI acceptance through spawned subprocesses, asserting exit codes and output lines.
- **Adversarial** (`test/adversarial/`): fast-check properties over generated specs, including `diff(a, a)` is empty for every generated spec.

The bench harness and the corpus tests load the same scenarios through the same loader (`test/helpers/scenario.ts`), so timing and oracles cannot drift apart.

## Benchmarks

Committed results from `bench/results.json` (bun 1.3.14, `@langchain/langgraph` 1.8.1, linux x64, 3 warmups, 30 measured runs per operation, tunable via `BENCH_RUNS` / `BENCH_WARMUPS`):

| Operation | Median (ms) | p95 (ms) |
| --- | --- | --- |
| guard static diff (approval-payment-rerun specs) | 0.0340 | 0.0655 |
| recordThread (add-optional-field old spec) | 2.7707 | 3.8628 |
| resumeThread, stall path (rename-node) | 2.3350 | 9.5693 |
| resumeThread, clean path (add-node-safe) | 3.7245 | 4.0902 |
| spec-io roundtrip (parse, JSONL write, reload) | 0.0326 | 0.0657 |
| loadScenario, all 11 scenarios | 0.3790 | 0.4724 |

Method: `performance.now()` around each operation, over the real corpus, nearest-rank percentiles, each op asserting its own outcome. Reproduce with `bun run bench` (rewrites `bench/results.json` and `bench/results.csv`); run-to-run medians move by a few tenths of a millisecond on the replay operations, and the two-order-of-magnitude gap between static and replay cost is stable. `bun run chart` regenerates `bench/chart.svg`, the 2x2 evidence matrix built from the fixtures: this build draws quadrants 2/0/2/7 (safe/clean 2, safe/evidence 0, breaking/clean 2, breaking/evidence 7). Full method in BENCHMARKS.md.

## What this does not do

- It does not fix, patch or migrate anything. It produces a verdict and evidence; the change or the drain is still yours.
- It does not execute your real node code. Replay nodes are the deterministic harness synthesis: each node stamps state fields with its name and fires idempotency keys. Real payloads, conditional routing logic and business-rule changes are outside the spec contract.
- It does not drain threads, version threads, or protect threads that were never stamped with a version.
- It does not trace into providers: a payment effect is one idempotency-key hit, not a traced API call.

## Limitations

- **Replay re-executes side effects.** By design, replay re-runs the new graph and resumes it; side effects fire again. In this harness they are journal strings, but if you adapt the harness to your own graphs, sandbox paid or dangerous tools before replaying production threads.
- **Replay evidence is a sample, not a proof.** A green replay shows the recorded threads survived; it does not show every future thread will.
- **Business-rule regressions need version stamping.** A gate that approves at the same step under the same names but with different business logic is invisible to the differ and clean on replay; protect those changes by stamping a version at thread start. The guard cannot retroactively protect unversioned threads.
- **JS only, MemorySaver only.** Measurements are LangGraph JS on `MemorySaver`; other checkpointers (Postgres, Redis, SQLite) are not exercised, and Python behavior is a separate question (see the comparison caveat).
- Static rules over-flag by design (`add-early-effect`, `move-interrupt`); state tightening is unconditionally breaking; each recording is a single thread; the replay measures the post-resume path only.

Full list in [LIMITATIONS.md](LIMITATIONS.md).

## Repo layout

| Path | Contents |
| --- | --- |
| `src/core/types.ts` | the shared contract: spec shapes, ten `CHANGE_KINDS`, eight `RULE_IDS`, verdict and replay types |
| `src/core/differ.ts` | structural diff and the verdict rules, including `earlyEffectNodes` for the pre-gate reachability check |
| `src/core/guard.ts` | `runGuard`: verdict folding, the zero-replay fast path, per-thread evidence lines |
| `src/core/replay.ts` | `recordThread`, `resumeThread`, `walkFrom`, `effectsOnRoute` (graph construction is module-internal) |
| `src/adapters/spec-io.ts` | strict spec and recording JSON/JSONL IO with exact validation errors |
| `src/cli/index.ts` | `diff` and `check` commands wired through commander |
| `test/unit`, `test/integration`, `test/adversarial` | unit, CLI/corpus integration and adversarial (fast-check) suites |
| `test/helpers/scenario.ts` | the corpus loader shared by tests, bench and fixtures |
| `fixtures/scenarios/` | the eleven-scenario corpus plus `fixtures/README.md` |
| `bench/` | timing harness (`bench.ts`), evidence-matrix chart writer (`chart.ts`), committed `chart.svg` |
| `scripts/` | `gate.ts` (the release gate) and `gen-fixtures.ts` (corpus generator) |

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

## Status

v0.1.0, tagged, pre-release. 188 tests / 0 failures / 7 files, release gate green, coverage 96.7% lines and 100.0% functions. No external users yet; no npm package yet; install is from source. Five commits plus the documentation revision; one tagged release (v0.1.0); MIT license (see [LICENSE](LICENSE)).

## Contributing

Issues and PRs at https://github.com/mahan-fk/langgraph-resume-guard. Run `bun run gate` before pushing; it runs lint, strict types, the suite, coverage, CLI acceptance, the corpus oracle, the chart and the hygiene scan. If you add a scenario, add it through `scripts/gen-fixtures.ts` so the recording is a real capture and the oracle is self-asserted, not hand-authored.

## Further documentation

- [docs/architecture.md](docs/architecture.md): the differ to guard to replay data flow, the corpus loader, the JSONL recording format, and the divergence taxonomy.
- [DECISIONS.md](DECISIONS.md): the design decisions and their trade-offs.
- [LIMITATIONS.md](LIMITATIONS.md): what the guard deliberately does not attempt.
- [FAILURES.md](FAILURES.md): documented sharp edges and known failure modes.
- [BENCHMARKS.md](BENCHMARKS.md): the timing table, method and reproduction steps.
- [SECURITY.md](SECURITY.md): the trust model.
- [CHANGELOG.md](CHANGELOG.md): release history.

## License

[MIT](LICENSE)
