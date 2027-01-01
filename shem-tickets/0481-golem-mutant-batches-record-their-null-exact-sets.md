---
id: 481
title: "Golem: the three mutant batches record their 63 null exact sets, and then refuse null"
state: open
kind: test
area: [provider-golem, harness, tests]
assignee: agent-aaa7914e7a311b36e
created: 2026-12-31
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

Split from ticket 480 (the coordinator, 2026-12-31). Golem's three
mutant batches judge exact sets of their own, but accept `exact: null`
as "recorded, not exact", judged by the check's words alone:
`scripts/receipt-retention-mutants.mjs` has 62 such mutants and
`scripts/crash-report-mutants.mjs` has one. `scripts/input-bound-mutants.mjs`
has none. Their runs are live, against a Golem server.

## Expected

Every mutant of the three has a set recorded from a real run, and the
batches refuse `exact: null` as ticket 480's rule does for the others.

## Plan

- Until this ticket closes, the three Golem batches are exempt from
  ticket 480's refusal, naming this ticket. It is the only exemption,
  and it ends when this ticket closes.
- Record the 65 sets in chunks of about 8 mutants. Each chunk takes the
  suite lock on its own, so landings queued for Golem go between chunks.
  Keep each chunk's server log (`SHEM_GOLEM_KEEP_LOG`) beside its
  evidence.
- Land each chunk's sets as they come: a recorded set is checked from
  then on.
- When every set is recorded, drop the exemption.

## Done when

- The three batches have no `exact: null`, and the refusal covers them
  with no exemption.
- Each chunk's server log is kept.

## Log

- 2027-01-01 (chunk 1, the latency part's first eight): the count is 63,
  not 65 (62 in `receipt-retention-mutants.mjs`; a grep counted a
  comment that names `exact: null`). Every mutant run ended in a second:
  in a private copy (core's `runOnCopy`, no `.git`) `keep-log.mjs`'s
  `repoTop` threw on git's refusal, so `golem-server.mjs` never started
  with `SHEM_GOLEM_KEEP_LOG` set. `repoTop` now takes the folder that
  holds `code/` outside a checkout; `scripts/keep-log-check.mjs` checks
  it on a copy, and its mutant `git-only-top` (git alone) is caught. The
  chunk reruns with it. Its control failed WP-1 (the latency part's
  held-wake stream) under another tree's saturated storage, named beside
  the sets when they land.
- 2027-01-01 (the coordinator's rule): a chunk counts only when its
  control passes, and the control's failures are never taken from the
  mutants'; a failed control gives no verdict. Chunk 1's rerun (c1c)
  ran with the fix: its control failed BR-2 (beat-replay), filed as
  ticket 485 (load suspected, unverified). The latency part's mutants go
  last, after tickets 467 and 485 have a verdict; the other parts' go
  first, starting with the old part.
- 2027-01-01 (the coordinator): the order is the old part, pool,
  long-turn, the single-mutant parts, then the shared part's 18 and the
  latency part's 14 last (the shared part's runs gave no verdict twice
  under 467, ticket 405's evidence). Chunk o1 (the old part's first 8)
  gave no verdict: its control failed tree-unwritten, filed as ticket
  487. The old part's chunks wait on it; pool goes next.
- 2027-01-01: chunk l1 (the long-turn part's four) gave no verdict.
  Every mutated run also failed tree-unwritten, because a mutant's
  private copy deployed in place (ticket 493, fixed). Its rerun l1b, on
  main 943d61bc6, passed its control, and no run failed tree-unwritten.
  Two sets were recorded and are judged exactly:
  - firstlook-unconfirmed-on-wait: ["attach-past-budget",
    "turn-past-bound"];
  - firstlook-unbounded: the same set.

  Two runs gave no set:
  - left-router-gone was not caught by its words. Its check,
    attach-past-bound-running, failed otherwise ("only 1 attaches
    answered still running"). The words it expects (the end through
    re-attach, a 409) appeared in attach-past-budget instead. This is a
    finding, not a re-paste.
  - leave-after-end: a harness error. attach-past-budget.mjs exited
    with its third check's await unsettled and printed no line for it,
    filed as ticket 501.

  62 sets remain null at that point.
- 2027-01-01 (the coordinator's ruling: never widen a check's words to
  fit a mutant; ask which check's claim the edit removes):
  left-router-gone makes the actor's watch take a router that left at
  its attach bound for a caller gone. The claim it removes is "a call
  left at its bound runs on, and its end comes through re-attach".
  attach-past-budget makes exactly that claim, and in both l1 and l1b
  it failed in those words: `the end through re-attach, attach 2: 409
  {"interrupted":true}`. So the mutant named the wrong check. It now
  names attach-past-budget. Its set, recorded from l1b and judged
  exactly, is ["attach-past-bound-running", "attach-past-budget"].
  attach-past-bound-running's "only 1 attaches answered still running"
  is, by inference (not shown), the same broken claim seen from a
  stream: its invocation interrupted early, so its end came at the
  second attach. 61 sets
  remain null. leave-after-end breaks the same order (LEAVE-ORDER), and
  its check is judged the same way once ticket 501 lets it report.
- 2027-01-01: leave-after-end, take lt1 (ticket 501): the control passed;
  the mutant failed attach-past-bound-running at its first attach, "the
  response was cut before its end", not by its words ("the end through
  re-attach", ": 409 "). Its set stays null. Its next take names the
  claim it removes, the end after the leave (LEAVE-ORDER), as "cut
  before its end" (the coordinator, 2027-01-01).
- 2027-01-01: a progress finding from ticket 489's take c2b (the guard
  part, mutant `state-not-restored`): watch-moved failed with "the open
  calls could not be read 20 s after the last caller went", its deploy
  77 s and 126 hang calls, beside the mutant's own router-crashed-turn.
  The mutant does not reach watch-moved, and c2c's rerun of it passed
  it, so it is left out of that set. The 20 s is a fixed bound on a
  read under load, not judged by progress (decision 1089's rule); it
  is a candidate for a progress judge if it recurs. Log:
  `t126-logs/t489/c2b/state-not-restored.out`, line 8988.
