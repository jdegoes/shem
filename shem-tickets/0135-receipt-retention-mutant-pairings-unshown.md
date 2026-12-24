---
id: 135
title: "Receipt-retention mutant pairings with no live catch in their words"
state: open
kind: test
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-24
decisions: [700]
resolution: null
closed_by: null
---

## Problem

Decision 700's audit of scripts/receipt-retention-mutants.mjs's 101
pairings found 64 with a live catch in their words and 37 without. A
pairing is shown only by a live catch in its words: `restore-drops-winc`
applied and passed (decision 699). Since then, these have been caught
live: restore-drops-winc, worker-generation-unsnapshotted,
poll-unbounded, deleted-inbox-interrupted and incarnation-unchecked (its
control passing).

Still not shown, grouped by the audit's judgement:

- **Words widened by decision 700, not run live since:** never-retire,
  no-event, retire-same-name, turn-not-begun.
- **Deletion-on only, no deletion-on run (ticket 91):**
  empty-record-kept, empty-delete-on-first-leave, waker-without-switch.
- **Caught live only in an older wording:** default-scheduler,
  input-failure-swallowed, timed-arm-unscheduled, inbox-fallback,
  actor-release-dropped, lapsed-no-leave (an older edit).
- **Printed its words, but not as a check line:**
  closing-failed-traced-only.
- **Look sound, never run:** router-lost-interrupted,
  router-lost-no-close, deleted-router-kept, skip-ignored,
  resend-runs-again, test-times-traces, create-time-unlogged,
  look-no-interrupt, input-made, tick-loop.
- **Not read in depth:** exhausted-old-body,
  firstlook-unconfirmed-on-wait, firstlook-unbounded, left-router-gone,
  leave-after-end, snapshot-saves-holder, waker-per-wakeup,
  actors-unmoved, late-unnamed.
- **Blind live by design, offline only:** released-unchecked (ticket 127)
  and DR-7's selection-dropped (decision 712).

Evidence: the audit, with its table of per-mutant log paths, in
/Users/john/.tmp/t32-env/audit/pairings-audit.md (its scans in
pairings-judged.tsv and pairings-scan1.tsv beside it), and decision 700.

## Expected

Every runnable pairing is shown by a live catch in its words, against a
passing unmutated control (`--judge`).

## Plan

Run each mutant alone in its part through `--judge`. Fix the words or the
check where a mutant is not caught. The deletion-on ones wait on ticket 91.

## Done when

- Each listed mutant has a log path with a `--judge` catch, recorded in
  shem-golem's README or its research note, or a decision saying why it
  cannot run.
