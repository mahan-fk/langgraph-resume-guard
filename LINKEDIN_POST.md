# LinkedIn post, langgraph-resume-guard (final)

Angle: your deploy silently migrates every paused thread. First person, hard number in the hook, one honest limitation, CTA to run the two CLI scenarios. Banned words avoided: excited, thrilled, game changer, revolutionary, cutting-edge, seamless, next-generation, no engagement bait. One hashtag.

## Post

I measured it: 9 of 11 one-change LangGraph migrations broke a paused thread. Every deploy silently migrates every paused thread.

LangGraph applies your latest graph to ALL existing threads on deploy. That is documented behavior. What no checklist covers: a thread paused at interrupt() resumes with old state in hand, into a graph that moved.

The outcomes, from real recorded threads replayed against the changed graph:

Rename a node: the thread stalls. checkpoint.next names a node that no longer exists.
Move the approval gate: the thread resumes past it and fires the payment unapproved.
Rewire an edge: the payment the thread still owed never fires.
An additive-looking change: the resumed path re-runs the payment under the same idempotency key. Charged twice. No error anywhere.

So I built langgraph-resume-guard, a pre-merge CI check. Static rules classify the change first: 10 change kinds, 8 greppable rule ids, 0.034 ms median. Safe changes force zero replays; the fast path stays fast. Breaking changes get replayed against real recorded paused threads, and the guard prints per-thread evidence: resumed, reexecutions=1, divergences=none.

Repo: https://github.com/mahan-fk/langgraph-resume-guard

Two caveats: replay re-executes side effects by design — sandbox paid tools before replaying production threads. And this measures LangGraph JS with MemorySaver; the silent-completion case measured in the wild was Python.

Run both ends yourself (copy recording.json into an empty dir first; the loader only accepts recordings):

bun src/cli/index.ts check fixtures/scenarios/add-node-safe/old.json fixtures/scenarios/add-node-safe/new.json --recordings ./recs-safe

exits 0 with zero forced replays. Swap in the approval-payment-rerun scenario and the same command exits 1 with reexecutions=1: the double payment, caught before merge.

#LangGraph

## Posting notes

- Character count: 1,861 characters (post body above; re-measured by code after the 2026-12-19 reconciliation edits). Verify before publishing with: `python3 -c "s=open('LINKEDIN_POST.md').read().split('## Post')[1].split('## Posting notes')[0].strip(); print(len(s))"`
- Hook rationale: the first line is "I measured it: 9 of 11 one-change LangGraph migrations broke a paused thread." (79 characters) First-person declaration plus a checkable number inside the mobile fold; no question opener, no you-addressed opener.
- Link placement: repo link in the body (required here, the post must carry https://github.com/mahan-fk/langgraph-resume-guard). First-comment fallback if body links measurably depress reach: move "Repo: https://github.com/mahan-fk/langgraph-resume-guard" to the first comment, posted within a minute of publishing, and keep the two scenario commands in the body.
- Attach the chart: crop panel 1 of bench/chart.svg (the 2x2 evidence matrix, quadrants 2/0/2/7). Alt text: "A 2x2 matrix of eleven graph-change scenarios; the static rules over-flag two scenarios and replay evidence confirms the breaking ones."
- Timing: Tuesday to Thursday, 8:00 to 10:00 am ET; reply to the first five comments within an hour.
- Reserved reply fact 1 (Soba Labs): the closest existing work is a Soba Labs blog post (Nov 2026, Python) that measured a renamed node letting a paused thread resume and complete silently, no error, approval skipped, which contradicts the docs' "fails the run" claim on Python; they published a roughly ten-line blocked_threads() pre-deploy snippet, a pattern, not a released tool. Always add the caveat: our measurements are LangGraph JS with MemorySaver; do not conflate JS and Python behaviors.
- Reserved reply fact 2 (official semantics): the LangGraph JS docs state that a deploy applies the latest graph to all existing threads; renaming or removing a node a thread is about to enter is documented as "fails the run"; interrupt resume matching is strictly index-based; the whole node re-runs on resume; time-travel replay re-executes nodes, so side effects fire again.
- Not for the post (kept for replies only, research provenance): no released pre-merge guard that validates paused threads against a candidate graph was found in the searches performed (Dec 2026).
