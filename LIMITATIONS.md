# Limitations

The guard is deliberately narrow. These are the accepted limits, not defects.

## Static rules over-flag by design

The default is conservative: eight rules decide breaking, and they prefer a false alarm to a silent break. `add-early-effect` is the documented case: an inserted `preflight` node with an audit-log effect before the approval gate is flagged `RG-EARLY-EFFECT` and fails the gate even when the replay proves the resume re-runs nothing (`reexecutions 0, divergences none`). `move-interrupt` is the second case: moving the gate to the charging node still completes cleanly on replay, but the approval now happens at a different step than the recorded one. Reachability is computed from the graph shape, not from what each recorded thread actually executed, so the flag means "unreviewed effect on the pre-gate path" or "recorded gates no longer pause where they used to", not "observed double charge". Over-flagging costs a human review; under-flagging costs a double payment.

## State tightening is unconditionally breaking

`RG-STATE-TIGHTEN` and `RG-REDUCER` verdicts do not attempt to prove a removed, narrowed or reducer-changed field safe: with or without recordings, the change is breaking and the gate fails. The replay then usually reports the concrete block (`state field <name> missing from new spec`, a shape contradiction, or `reducer changed for field <name>`). There is no "every recording lacks the field, so the removal is safe" path in 0.1.0; a team that genuinely removed a dead field must land the change knowing the gate will flag it, and review it manually.

## MemorySaver only

The replay harness compiles against `MemorySaver` and resumes real threads on it. Other LangGraph checkpointers (Postgres, Redis, SQLite) are not exercised, and their serialization or versioning behavior may differ. A guard pass is evidence about the MemorySaver resume path, which the corpus and bench cover, not a certification of every checkpointer.

## Single thread per recording

Each `ThreadRecording` describes one thread, and each replay rebuilds one thread in a fresh saver. Cross-thread interference (two paused threads sharing external state through a side effect) is out of scope; the idempotency-key accounting is per recording, so a key collision across two different threads' recordings would only be caught if they are replayed in the same check run and the second thread re-fires the first thread's key within its own accounting.

## No distributed tracing

The guard replays local, deterministic synthesis. It has no notion of spans, queues, retries, or eventual consistency behind the recorded side effects; a `payment` effect is counted as one call by idempotency key, not traced into the payment provider.

## The replay measures the post-resume path only

`resumeThread` re-runs the new graph from `START` up to its own pause point and then resumes; the evidence (fired keys, re-executions, divergences) is sliced to start at the resume. It cannot resume a thread from an arbitrary historical state, explore alternative branches of a recorded run, or rewind past the recorded interrupt, and differences that only affect pre-pause behavior in the new graph are not counted as replay evidence (the static rules still review them).

## What is deliberately not modeled

Node code is executed only as the deterministic harness synthesis (each node stamps every state field with its own name and fires its idempotency keys); real application node bodies, conditional routing logic, and payload schemas are outside the spec contract. The spec vocabulary has no required/optional distinction for state fields, so every added field is reported as `add-optional-field` and treated as safe. The ten `CHANGE_KINDS` are the fixed vocabulary: a change the kinds cannot express (for example a newly required state field) is simply not reported.
