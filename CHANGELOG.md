# Changelog

## 0.1.0

First release of langgraph-resume-guard, a pre-merge guard for LangGraph (v1) graph changes.

- Static diff engine over JSON graph specs with ten change kinds classified against eight documented compatibility rules (`RG-RENAME`, `RG-DELETE`, `RG-STATE-TIGHTEN`, `RG-REDUCER`, `RG-INTERRUPT-MOVE`, `RG-EARLY-EFFECT`, `RG-EDGE`, `RG-ADDITIVE`); renames pair structurally identical node churn into a single verdict and never double-report as interrupt moves.
- Deterministic replay harness on real `@langchain/langgraph` 1.8.1: graphs are compiled `StateGraph`s on a `MemorySaver` with genuine `interrupt()` pauses and `Command` resumes; a recorded paused thread is replayed by running the new graph up to its pause point and resuming, so only the public builder/invoke/getState surface is used.
- Side-effect re-executions counted by idempotency key, plus a divergence taxonomy covering blocked resumes, orphaned pending steps (stalls), removed gates, missing owed side effects, and changed reducers.
- CLI: `diff` (informational, exit 0) and `check` (the gate: exit 0 `GUARD: PASS` with zero forced replays when safe, exit 1 `GUARD: FAIL` with per-thread replay evidence when breaking, exit 2 on input errors).
- Strict spec and recording IO: nodes-as-object enforced, duplicate node or state-field names, duplicate edges and idempotency keys, unknown edge endpoints, reserved node names, and malformed recordings are rejected with exact, all-problems-listed error messages.
- JSONL thread persistence (one recording per line) plus a recordings-directory loader that rejects anything that is not a recording file.
- Eleven-scenario corpus with `expected.json` oracles, recorded by real `recordThread` runs, including the `approval-payment-rerun` double-payment catch (`reexecutions 1`) and the conservative `add-early-effect` over-flag; `scripts/gen-fixtures.ts` regenerates and self-asserts the corpus.
- Release gate `bun run gate` (lint, strict types, tests, coverage, CLI acceptance, corpus oracle, chart, hygiene) and a verify workflow running lint, types, tests, gate and bench on ubuntu and macos.
- Test suite: 188 tests across 7 files, 0 failures; overall coverage 100.0% functions and 96.7% lines.
- Timing harness (`bun run bench`) with committed results and a zero-dependency SVG evidence-matrix chart (`bun run chart`, quadrants 2/0/2/7); static guard median 0.034 ms against replay medians 2.335 to 3.724 ms.
