# RELEASE_CHECKLIST.md — langgraph-resume-guard

Pre-publication checklist. Items marked AUTHOR need a decision only the repository owner can make.

## 1. Pre-publish repository state (verified 2026-12-18)

- [x] `bun test`: 188 pass / 0 fail / 446 expect() calls, 7 files
- [x] `bun run gate`: all checks green (coverage 96.7% lines / 100.0% functions, 11-scenario corpus oracle)
- [x] Git: 5 commits, tag `v0.1.0`
- [x] LICENSE: MIT file added at campaign packaging, `Copyright (c) 2026 Mahan` (matches the other four repositories) — AUTHOR: confirm holder name; package.json already declares MIT
- [x] SECURITY.md, CHANGELOG.md, DECISIONS.md, LIMITATIONS.md, FAILURES.md, BENCHMARKS.md, docs/architecture.md present
- [x] Hygiene: no markers, no emoji, no em dashes in comments (gate-enforced; keep new contributions compliant)

## 2. Repository description and topics (paste-ready)

Description (182 chars):

```
Pre-merge guard for LangGraph JS graph changes: static diff rules plus replay against recorded paused threads, with per-thread evidence (stalls, unapproved payments, double charges).
```

Topics (10):

```
langgraph  langchain  checkpointing  human-in-the-loop  workflow-migration  agent-safety  ci  typescript  bun  developer-tools
```

## 3. Placeholders to replace after the repo URL exists

```bash
grep -rn "GITHUB_REPOSITORY_URL" README.md LINKEDIN_POST.md   # replace all with the real URL
```

## 4. After first push

- [ ] Push, then watch the first CI run (`.github/workflows/ci.yml`, ubuntu + macos, Bun 1.3.14).
- [ ] After the first green run, add the CI badge to the README status line:

```markdown
[![CI](https://github.com/<owner>/langgraph-resume-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/<owner>/langgraph-resume-guard/actions/workflows/ci.yml)
```

- [ ] Verify the workflow filename in the Actions URL before pasting.
- [ ] Optional npm publish (AUTHOR decision; README currently says install from source).

## 5. Release v0.1.0

Tag exists locally and ships in the pushed history. GitHub release:

- Title: `v0.1.0 — replay-based migration guard` (use a plain hyphen if you prefer no dash at all)
- Notes draft (paste-ready):

```
First tagged release.

- Static diff: 10 change kinds classified against 8 documented compatibility rules, every verdict carrying a stable RG- rule id.
- Zero-replay fast path for safe changes (static diff median 0.034 ms); breaking changes replayed against real recorded paused threads.
- Replay evidence per thread: resumed/completed, re-executions counted by idempotency key, divergences, stall reasons.
- Eleven-scenario corpus with ground-truth oracles, all green, including the four money outcomes: stall, unapproved payment, never-fired payment, double payment.
- 188 tests, release gate green, 96.7% line / 100.0% function coverage.
```

## 6. Security and hygiene

- [x] SECURITY.md present (trust model: recorded data is untrusted input; replay never touches the network)
- [ ] Run `git log -p | grep -iE "api[_-]?key|secret|token" | head` once before pushing (expected: no hits; `idempotencyKey` is a spec vocabulary term, not a credential)
- [x] .gitignore excludes node_modules; no local paths in committed files
- [x] Actions permissions: read-only contents; no secrets required (verified in ci.yml)

## 7. Manual verification (fresh clone)

```bash
git clone <repo> && cd langgraph-resume-guard
bun install
bun test                                                        # expect: 188 pass, 0 fail
bun run gate                                                    # expect: GATE PASSED
mkdir -p /tmp/recs-pay && cp fixtures/scenarios/approval-payment-rerun/recording.json /tmp/recs-pay/
bun src/cli/index.ts check fixtures/scenarios/approval-payment-rerun/old.json \
    fixtures/scenarios/approval-payment-rerun/new.json --recordings /tmp/recs-pay
# expect: GUARD: FAIL, thread ...: resumed, reexecutions=1, divergences=none, exit 1
```

Then open the README on github.com and check: the Mermaid pipeline renders, the change-kinds table aligns, the scenario table is not overflowing on mobile, and every relative link resolves.

## 8. LinkedIn launch

This repository is post #4 in the campaign order (see the campaign PUBLICATION_PLAN). The final post is `LINKEDIN_POST.md` in this repo; replace `[GITHUB_REPOSITORY_URL]`, do one human editorial pass, attach the evidence-matrix chart crop as described in the post's posting notes, and keep the two reserved reply facts (the Soba Labs Python measurement with the JS/Python caveat; the official deploy-applies-to-all-threads semantics) for comments.
