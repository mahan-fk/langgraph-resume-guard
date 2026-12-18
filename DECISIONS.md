# Design decisions

Each entry records the decision, why it was taken, and what it costs.

## Greppable rule ids

Every verdict cites its rule as a stable id (`RG-RENAME`, `RG-DELETE`, `RG-STATE-TIGHTEN`, `RG-REDUCER`, `RG-INTERRUPT-MOVE`, `RG-EARLY-EFFECT`, `RG-EDGE`, `RG-ADDITIVE`) followed by the change kind and an evidence sentence, both in the CLI output (`BREAKING RG-EDGE rewrite-edge: edges rewired: ...`) and in the `ChangeVerdict.evidence` field the guard folds into its summary and per-thread lines. An engineer reading a failed CI log can grep the id across the repo, tests, and DECISIONS or LIMITATIONS and land on the exact hazard. The cost is a fixed vocabulary: a hazard the eight rules do not cover needs a new rule id, not a new sentence.

## Replay as an evidence layer over static rules

Static rules alone both over-flag and under-flag: `add-early-effect` is flagged breaking even when the replay proves the resume re-runs nothing, while no static rule can see that a rewired approval edge re-fires a shared payment key. So the pipeline is deliberately two-stage: the differ decides which threads are at risk, and only the replay can say what actually happens to them. The verdict strings carry the static reasoning (thread ids, rules) and the `ReplayOutcome` carries the runtime evidence (resumed, completed, reexecutions, divergences), and CI consumes the pair. The cost is honest latency: a breaking check pays for real graph compilation and resume (2.335 to 3.724 ms per thread in the bench).

## MemorySaver with one-line JSONL recordings

The replay harness runs real `@langchain/langgraph` code: a `StateGraph` compiled with a `MemorySaver`, real `interrupt()` calls, a real `Command` resume. Recordings persist as JSONL, one recording per line, written and read by `src/adapters/spec-io.ts` (`saveThread` / `loadThread` / `loadRecordingsDir`) instead of a heavyweight checkpoint database. The decision keeps the guard dependency-free (no database, no server) and the recorded shape is a small structural contract (threadId, checkpoint, execution log, recordedAt) rather than a serialized LangGraph checkpoint blob. The cost is that only `MemorySaver` is exercised; see LIMITATIONS.md.

## Idempotency keys as the re-execution currency

A re-execution is defined as a side-effect key that fires after the resume and had also fired in the recorded original run. This makes double-payment the unit of failure the guard reports, and it survives replay determinism noise because keys are stable strings pinned in the spec. The cost is that effects without deliberate keys cannot be tracked, and that the accounting is per recording: what the replay's own reconstruction phase re-fires before the resume is deliberately excluded from the count, because the recorded pause already owns that work.

## Corpus-first testing with expected.json oracles

Every scenario directory carries its own oracle: `breaking`, the single `changeKind`, the `ruleId`, `forcesReplay`, `expectResumed`, `expectCompleted`, `expectPauseNode`, `expectReexecutions`, and optional `expectDivergenceContains` / `expectEvidenceContains` fragments. Tests and the bench load the same scenarios through the same loader (`test/helpers/scenario.ts`), so an oracle change updates both. The recordings are real `recordThread` captures of the old spec under a genuine `MemorySaver` (the generator self-asserts the pause point and the execution log before writing them), so any divergence is a fact about actual runtime behavior rather than hand-authored data. The cost is that the corpus is curated: it pins the eleven shapes, it does not fuzz them. Randomized adversarial properties (fast-check) cover the invariants the corpus does not, such as `diff(a, a)` being empty for every generated spec.

## Reachability for the early-effect rule

A side effect can only re-run (or newly fire before the resume point) if a fresh run could execute its node before pausing. `earlyEffectNodes(spec)` walks the graph from the entry and stops at the first interrupting node, because nothing after the first interrupt has executed when a recorded thread pauses. An added node with side effects inside that set is flagged `add-early-side-effect` (RG-EARLY-EFFECT); the same node past the interrupt is a plain safe `add-node`. The cost is the documented over-flag: the reachability set is computed from the graph shape, not from what each recorded thread actually ran, so a benign early effect is still flagged and the replay may show `reexecutions 0, divergences none` while the gate fails anyway.

## Re-run and resume over checkpoint reconstruction

`resumeThread` rebuilds the paused thread by running the new graph from `START` up to its own pause point, then resuming with `Command({ resume: ... })` until the run settles. Directly writing a reconstructed checkpoint into the saver (via `put` / `putWrites` with synthesized ids) was rejected: the recording contract deliberately carries no serialized LangGraph checkpoint internals, and synthesizing channel versions, task ids and the pending `__interrupt__` write by hand would couple the guard to private MemorySaver shapes that the pinned library version can change freely. The re-run approach only uses the public builder/invoke/getState surface, and the reconstruction phase's own journal entries are sliced off before evidence accounting, so pre-resume re-fires never pollute the re-execution count. The cost is that each replay pays for a full fresh run up to the pause (that is most of the ~2.3 to 3.7 ms), and the replay only measures behavior after the new graph's pause point, so pre-pause behavior changes between old and new specs are invisible to the replay evidence (the static rules still review them).

## Renames are reported once, never twice

A removed node paired with a structurally identical added node is a single `rename-node` verdict, and the rename-consumed node is excluded from the interrupt-move analysis, so moving a gate by renaming its node does not also emit a spurious `interrupt added at ...` verdict. Structural identity means the same description, the same side-effect keys and the same interrupt flag; any drift downgrades the pair to a delete plus an add. The cost is that a rename that also changes behavior silently is invisible to the pairing, but the replay still stalls on the orphaned `checkpoint.next`.

## Safe changes force zero replays

`runGuard` never builds a graph when every verdict is safe: the fast path returns `GUARD: PASS ... 0 forced replays` immediately. This is what makes the gate cheap enough for the inner CI loop (the static diff median is 0.034 ms, roughly 70 to 110 times cheaper than a single replay). The cost is that the clean-resume claim on the safe path is a design guarantee derived from the rules, not a measured replay: the corpus pins the two safe shapes to keep that guarantee honest.
