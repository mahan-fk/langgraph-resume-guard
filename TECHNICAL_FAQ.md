# TECHNICAL_FAQ.md — langgraph-resume-guard

Anticipated technical questions, answered from the implementation. Interview-grade: every answer names where the claim lives.

## Why static rules first, replay second?

Cost and division of labor. The static diff median is 0.034 ms; a replay is 2.335 to 3.724 ms per thread, roughly 70 to 110 times more. Safe changes end the check immediately with zero forced replays and no graph built, which is what makes the gate viable in the inner CI loop. For breaking changes the two stages answer different questions: the rules say *which threads are at risk and why* (a greppable `RG-` id), and only the replay can say *what actually happens* (stall, blocked, re-executions, divergences).

## Why replay real recorded threads instead of simulating the change?

Because the interesting failures are runtime facts, not diff facts. `recordThread` runs a spec from START to its pause point on a genuine `MemorySaver` and captures the checkpoint, so the replay exercises the real resume machinery (`interrupt()`, `Command`, index-based interrupt matching) rather than a model of it. The corpus generator self-asserts each pause point before writing the recording, so a divergence in tests is a fact about actual runtime behavior, not hand-authored data.

## Why re-run the new graph from START instead of writing the checkpoint into the saver?

Synthesizing a checkpoint directly (`put`/`putWrites` with invented ids and a hand-built `__interrupt__` write) was considered and rejected (DECISIONS.md): it would couple the guard to private `MemorySaver` internals that the pinned library version can change freely. The re-run approach uses only the public builder/invoke/getState surface. The cost is paid honestly: each replay re-runs the graph up to its pause (most of the 2.3 to 3.7 ms), and the reconstruction phase's own journal entries are sliced off before evidence accounting so pre-resume re-fires never pollute the re-execution count.

## What exactly is a re-execution?

A side-effect idempotency key that fires after the resume *and* had also fired in the recorded original run. Keys are stable strings pinned in the spec, so the accounting survives replay determinism. It is per recording: what the replay's own reconstruction phase re-fires before the resume is deliberately excluded, because the recorded pause already owns that work. Effects without deliberate keys cannot be tracked.

## Why is the double-payment scenario the canonical demo?

Because it is the failure nobody sees. In `approval-payment-rerun`, a rewired approval edge lets the resumed thread re-run the payment node under the same idempotency key that already fired in the recorded run. The resume completes cleanly, no error appears anywhere, and the evidence is a single number: `reexecutions=1`. That is also the honest statement of scope: the guard catches structural re-execution, not semantic double-charging through a provider that ignores your key.

## What do the ten change kinds and eight rules map onto?

The hazard categories the official backward-compatibility documentation names: `RG-RENAME` (renamed node a thread still addresses), `RG-DELETE` (deleted node on a resume path), `RG-STATE-TIGHTEN` (removed field and narrowed type; one rule, two shapes), `RG-REDUCER` (changed merge behavior), `RG-INTERRUPT-MOVE` (gate moved), `RG-EDGE` (rewired edges; two scenarios), `RG-EARLY-EFFECT` (added pre-gate side effects), `RG-ADDITIVE` (safe additions). Two rules cover pairs of shapes because the hazard is the same.

## Why does `add-early-effect` over-flag?

Reachability is computed from the graph shape (walk from entry, stop at the first interrupt), not from what each recorded thread actually executed. An added node with side effects inside that set is flagged even when the replay proves the resume re-runs nothing. The default is deliberately conservative: over-flagging costs a human review, under-flagging costs a double payment. There is no suppression switch, by design; the safe path for such a change is the review itself.

## What does index-based interrupt resume mean for migrations?

LangGraph matches a resume `Command` to its interrupt positionally within the node's interrupt list. If a change alters how many interrupts precede the gate, or moves the gate to another node, a recorded thread's resume maps onto the wrong position or the wrong node entirely. That is the mechanics behind the moved-approval outcomes (unapproved payment, or a pause somewhere new), and it is why interrupt-moving changes are classified breaking without exception.

## Is the Python behavior the same?

Unknown, and we do not claim. The closest public measurement (Soba Labs, Nov 2026, Python) found a renamed node letting a paused thread resume and complete *silently*, approval skipped, contradicting the docs' "fails the run" claim for that case. Our measurements are LangGraph JS with `MemorySaver`. The README and this FAQ state both facts and make no cross-runtime claim. Porting the harness to Python is a separate project.

## How do I use this on my own graphs without charging anyone twice?

Sandbox first. The harness's own nodes are deterministic syntheses (each node stamps state fields and fires idempotency keys), so nothing real executes. If you adapt the spec vocabulary to your app, make the paid or dangerous tools sandboxed before replaying production-derived recordings, and stamp a version at thread start so business-rule changes remain detectable (the guard cannot protect unversioned threads retroactively).

## What cannot the guard catch?

Business-rule regressions that keep every name, edge, and shape identical (version stamping is the documented companion). Pre-pause behavior differences in the new graph (replay evidence starts at the resume; static rules still review those changes). Cross-thread interference through shared external state. Checkpointer-specific serialization behavior beyond `MemorySaver`. And changes outside the ten-kind vocabulary, for example a newly required state field, which the spec contract cannot express.

## Why does the recordings directory reject everything that is not a recording?

The all-or-nothing loader validates every entry as a `ThreadRecording` and fails the whole directory on the first non-recording file, with the full problem list. It is a sharp edge by design: scenario directories also hold `old.json`, `new.json`, and `expected.json`, and silently skipping those would be worse than failing. Copy the `recording.json` files into a temp directory and point `--recordings` at that; the CLI acceptance step and integration tests do exactly this (FAILURES.md).

## What is the evidence chart?

`bench/chart.svg` is the 2x2 evidence matrix drawn from the fixtures: safe/clean, safe/evidence, breaking/clean, breaking/evidence. This build draws quadrants 2/0/2/7: two safe scenarios clean on the fast path, two breaking scenarios clean on replay (the conservative over-flags, where replay evidence shows zero re-executions), seven breaking scenarios with hard replay evidence. It is regenerated from the fixtures, not drawn by hand, and the gate requires exactly 11 oracles before it will render.

## What went wrong during development?

FAILURES.md records the edges: the recordings-directory strictness (measured exit-2 message with four listed problems), the measured over-flag output (`RG-EARLY-EFFECT` with `reexecutions 0, divergences none`), duplicate state-field names that could have produced a phantom diff (now rejected at load time), and the exit-code discipline (commander usage failures remapped to 2 so CI never misreads a bad command line as a guard failure). The reflexivity property (`diff(a, a)` empty for every generated spec) is fast-check-asserted because a differ that flags a spec against itself is the one bug you cannot see by inspection.
