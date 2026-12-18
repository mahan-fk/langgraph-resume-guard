# LINKEDIN — langgraph-resume-guard launch post

Paste-ready content. Post body carries no links; the repo link goes in the first comment. Post draft: 206 words excluding hashtags.

## 1. POST DRAFT

Your LangGraph agent has a paused thread. You ship a graph change. What happens to it?

In my experience the answer is: nobody checks. Every tool verifies the new graph compiles. Nobody verifies the threads paused at an interrupt() survive the migration. So I built the check: record real paused threads, then before merge, replay them against the new graph and look at what actually happens.

The corpus is 11 scenarios and the outcomes are the point. Rename a node: the thread stalls, checkpoint.next names a node that no longer exists. Move the approval gate: the thread sails past it and fires the payment with no approval. Rewire an edge: the payment the thread still owed never fires. And the sneaky one, a change that looks additive: the resumed path re-runs a payment under the same idempotency key and the customer is charged twice. Static diff rules catch most of it in under 0.05 ms; the ambiguous residue gets replayed against the real recorded thread at about 3 ms. Safe changes force zero replays, so the fast path stays fast.

Ten change kinds, each with a rule id you can grep in a review. Eleven fixtures where the wrong answer costs money.

Link in comments.

#LangGraph #AIagents

## 2. FIRST COMMENT

Post within a minute or two of publishing.

Repo: [REPO_URL]

Try the two ends of the spectrum:

```bash
langgraph-resume-guard check fixtures/scenarios/add-node-safe/old.json fixtures/scenarios/add-node-safe/new.json --recordings <dir-with-recording.json>
langgraph-resume-guard check fixtures/scenarios/approval-payment-rerun/old.json fixtures/scenarios/approval-payment-rerun/new.json --recordings <dir-with-recording.json>
```

First exits 0 with zero forced replays (the change is additive). Second exits 1 with the per-thread evidence: the resumed path re-ran the payment, reexecutions 1.

Reserve facts for replies (ecosystem audit findings from research, not repo output; keep provenance in mind when quoting publicly):

- "Doesn't LangGraph handle this?" — It gives you MemorySaver snapshots and Command resume. Nothing in the toolchain replays a recorded paused thread against a candidate graph before merge. That is the unclaimed piece.
- "Is replay not expensive?" — Static rules gate first: under 0.05 ms per scenario, roughly 80x cheaper than a replay (~3 ms in this build). Only breaking changes pay the replay.
- "Who breaks paused threads?" — Anyone who renames a node, moves an interrupt, tightens a state field, or rewires an edge while support tickets with stuck threads sit in the queue. The 11 fixtures each encode one real way it happens.

## 3. VISUAL SPEC

Chart to attach: "Static diff vs replay evidence (11 scenarios)."

Fastest path: crop panel 1 of `bench/chart.svg` (760x520) — a labeled 2x2 matrix, rows flagged safe/breaking by the static rules, columns replay clean/evidence found; this build draws quadrants 2/0/2/7. Rebuild spec for a standalone 1200x627 PNG at 2x:

- Canvas 1200x627, white background.
- Title, top left, 40-48px sans-serif: "Static rules say safe. Replay says otherwise."
- The 2x2 grid with four cells; label each cell with the scenario names it contains (from the real corpus): safe+clean: add-node-safe, add-optional-field; safe+evidence: none in corpus; breaking+clean: the conservative over-flags (add-early-effect, effectful deletes without recorded threads), zero replay evidence; breaking+evidence: rename-node, approval-payment-rerun, and the other breaking scenarios (move-interrupt, state-field changes, edge rewrites).
- Highlight the breaking+evidence cell (it is the product: static flag plus replay proof); use pass green #1a7f37, evidence red #cf222e, label gray #222222, matching the repo chart.
- Caption under the grid: "The guard replays every thread it flags."
- Alt text: "A 2x2 matrix of eleven graph-change scenarios; the static rules over-flag two scenarios and replay evidence confirms the breaking ones."

## 4. TIMING PLAN

- When: Tuesday-Thursday, 8:00-10:00am ET (practitioner morning check; first two hours decide distribution).
- Engagement: reply to the first 5 comments within an hour. Pre-write two replies: (a) "just don't migrate live threads" — real systems have support queues full of paused approvals; the guard is for the day you cannot drain them first. (b) "why not just integration tests?" — integration tests run the new graph from the start; a paused thread is old state meeting new code, and only replay answers that.
- Follow-up arc, 1-2 weeks apart, link post 1 in a comment under each:
  - Post 2, the double-payment deep dive: the approval-payment-rerun fixture, same idempotency key re-run on the resumed path, reexecutions 1, and why idempotency keys are the currency of reexecution evidence.
  - Post 3, the taxonomy post: the ten change kinds and their rule ids, and the design call that safe changes force zero replays, so the gate stays out of the inner loop.

## 5. METRICS TO WATCH

Check at 48 hours:

- Impressions (watch the first-3-hours slope, not just the total).
- Profile clicks and follows from the post.
- Repo clones and unique cloners (GitHub Insights > Traffic): 10 clones beat 10,000 impressions.
- Read on the arc: high impressions with near-zero clones means post 2 should open with the reproduction commands, not the story.
