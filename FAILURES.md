# Failure modes and sharp edges

Documented edges found while building and verifying the guard. Each entry says what happens and what to do.

## The recordings directory must contain only recordings

`check --recordings <dir>` loads every entry in the directory and validates each as a `ThreadRecording`; subdirectories and any non-`.json`/`.jsonl` entry are rejected, and one invalid file fails the whole directory with exit 2. The scenario directories under `fixtures/scenarios/` also hold `old.json`, `new.json` and `expected.json`, so pointing `--recordings` at one fails. Measured: exit 2 with `error: recordings directory must contain only ThreadRecording files: expected.json is not a thread recording: threadId must be a non-empty string; checkpoint must be an object; executionLog must be an array; recordedAt must be a string`. Fix: copy the `recording.json` files into a temp directory and point the gate at that (this is exactly what the gate's own CLI acceptance step and the integration tests do).

## add-early-effect over-flags

The early-effect rule flags any added node with side effects reachable from entry before the first interrupt, even when the replay proves the resume re-runs nothing. Measured output on this checkout: the check exits 1 with `BREAKING RG-EARLY-EFFECT add-early-side-effect: node 'preflight' fires side effects before the interrupt gate on a fresh run` followed by `GUARD: FAIL — 1 breaking, 0 safe changes, 1 replays` and `thread t-add-early-effect: resumed, reexecutions=0, divergences=none`. The verdict carries zero replay evidence against it by design; the safe path for such a change is a human review of the unreviewed pre-gate effect, not a suppression switch (none exists). `move-interrupt` is the quieter sibling: the resumed thread completes cleanly at the new gate, so the chart places both in the breaking-but-replay-clean quadrant.

## Duplicate state-field names are rejected by validateSpec

Two `stateFields` entries with the same name collapse onto one entry when the differ indexes fields by name, so `diff(a, a)` could report a phantom change between the twins (for example one twin removing what the other adds). `validateSpec` therefore rejects duplicate state-field names (`duplicate state field items`), exactly as it rejects duplicate node names, duplicate edges and duplicate idempotency keys inside a node. The failure is loud at load time instead of silent at diff time.

## The reflexivity guarantee: diff(a, a) is empty

`diff(a, a)` must report no changes and `runGuard(a, a, ...)` must pass with zero replays; this property is asserted by the fast-check adversarial suite for every generated spec and by the corpus for every pinned spec. Measured with the CLI on this checkout: `diff old.json old.json` prints `0 changes (0 breaking, 0 safe)` and exits 0. Any violation of this invariant is a differ bug: a spec diffed against itself must never force a replay.

## Exit codes are load-bearing

The CLI remaps commander usage failures to exit 2 (not 1) so CI never misreads a bad command line as a guard failure; exit 1 is reserved for `GUARD: FAIL` with replay evidence, exit 0 for the safe path with zero forced replays. `exitOverride` is applied to the subcommands too, so a missing argument or a missing `--recordings` option still lands in the same exit-2 path instead of commander's default exit 1. A wrapper that loses the exit code loses the gate.

## Bench asserts its corpus

`bun run bench` and `bun run chart` refuse to run against a broken corpus: the scenario lookup throws if a named scenario is missing, every measured op asserts its own outcome (the spec-io roundtrip must reload exactly one recording, the corpus load must return exactly 11 scenarios), and the chart requires exactly 11 `expected.json` oracles. A corrupted corpus fails the bench or the chart loudly rather than timing the wrong thing.

## The gate is all-or-nothing

`bun run gate` runs nine checks (lint, strict types, tests with a floor of 170, coverage with a floor of 85% lines and funcs, two CLI acceptance runs, the 11-scenario corpus oracle, chart generation, hygiene) and prints `GATE PASSED — all checks green.` only when every step is green. A single red step fails the whole gate with exit 1; there is no partial pass, and the coverage exemptions only apply to files that actually measure below the floor.
