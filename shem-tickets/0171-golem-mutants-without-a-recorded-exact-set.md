---
id: 171
title: "65 Golem server mutants have no recorded exact set of failing checks"
state: open
kind: test
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-26
updated: 2026-12-26
decisions: []
resolution: null
closed_by: null
---

## Problem

`scripts/receipt-retention-mutants.mjs --judge` judged a mutant by one
check's words. Only three entries named the full set of checks the
mutant's run must fail (`exact`). At ticket 143's landing,
`timed-run-unchecked` failed four of `timers.mjs`'s ten checks. It
passed on `golem-timers-fn`'s words, although `golem-timers-cli-url`
was outside the list its comment gave. Nothing compared the run's
failures with a recorded set.

## Expected

Every JUDGED entry names the exact set of checks its mutant's run fails,
read from a run against the current code that shows the mutant caught
by its own words.

## Plan

Run each mutant below once against the current code, judge it by
hand, and write its set into its entry with `--record`:

`default-scheduler`, `lapsed-no-leave`, `router-lost-interrupted`,
`router-lost-no-close`, `waker-without-switch`,
`closing-failed-traced-only`, `no-event`, `always-tell`,
`pool-refusal-fatal`, `refusal-untyped`, `route-refusal-500`,
`router-refusal-500`, `listing-refusal-500`, `refusal-as-absent`,
`admit-refusal-trapped`, `inspect-refusal-500`,
`actor-open-refusal-skipped`, `actor-timed-refusal-500`,
`deleted-router-kept`, `actor-listing-reads-fn-timers`,
`helper-named-actor`, `input-failure-swallowed`,
`refuseTo-not-derived`, `skip-ignored`, `timer-id-unkept`,
`timed-arm-unscheduled`, `resend-runs-again`, `exhausted-old-body`,
`worker-generation-unsnapshotted`, `never-retire`, `retire-same-name`,
`create-time-unlogged`, `test-times-traces`, `inbox-fallback`,
`firstlook-unconfirmed-on-wait`, `firstlook-unbounded`,
`left-router-gone`, `snapshot-saves-holder`, `waker-per-wakeup`,
`leave-after-end`, `poll-unbounded`, `deleted-inbox-interrupted`,
`actor-release-dropped`, `input-made`, `actors-unmoved`,
`late-unnamed`, `tick-loop`, `own-promises-kept`, `closing-ignored`,
`cut-pre-read`, `turn-not-begun`, `release-unsettled`,
`empty-record-kept`, `empty-delete-on-first-leave`,
`mid-call-unbounded`, `poll-slow-mid-call`, `worker-call-unarmed`,
`actor-call-unarmed`, `record-unbounded`, `record-loss-stored-peek`,
`turn-beat-dropped`, `record-untouched`, `fence-late`,
`sink-unlisted`, `actor-watch-not-life`.

The 49 sets read from older runs are as those runs were. A mutant whose
checks have changed since then fails its judgement by naming what is
missing or outside, and is recorded again the same way. Each entry
with `exact: null` is recorded by its owner at the next locked run
that applies the mutant.

The other mutant suites judge in their own way. Each one listed here
passes a mutant on one check's words, and none checks that the run
fails exactly a recorded set. Each is fixed after this ticket's first
commit lands, one suite per commit.

- Core's suites run on `test/mutant-run.mjs`, whose verdict is "only
  from that check's own words": `attach-bound-mutants`,
  `backpressure-cycle-mutants`, `call-table-host-mutants`,
  `end-status-mutants`, `history-mutants`, `idle-mutants`,
  `input-bound-mutants`, `keep-alive-mutants`, `reset-mutants`,
  `same-key-mutants` and `via-mutants`. No suite named for the
  function table was found under `code/shem/test`.
- Cluster's suites, also on core's `mutant-run.mjs`:
  `frozen-writer-mutants`, `input-bound-mutants`,
  `keep-alive-mutants`, `pre-read-mutants`,
  `protocol-boundary-mutants`, `same-key-mutants`,
  `store-law-mutants` and `turn-one-commit-mutants`.
- Cloudflare: `check-seed-mutants` runs on `mutant-run.mjs`.
  `attach-bound-mutants`, `evict-cut-mutants`, `input-bound-mutants`
  and `same-key-mutants` have their own runners, each "caught only
  when its check fails in its own words".
- Core's gates with `--mutants` (`conflict-gate`, `status-gate`,
  `priority-gate`, `compile-cache-gate`, `children-failure`;
  `ok-names-gate` was deleted with ticket 174) and Golem's
  `scripts/mutant-runner.mjs`: a mutant is caught when the gate
  refuses it by that mutant's own rule. Each gate is a single check, so
  the question there is whether other rules of the same gate may also
  refuse it.
- The website has no mutant suite.
- Golem's `scripts/input-bound-mutants.mjs`, ticket 111's (on its
  branch, not yet on main), judges by its check's words.

## Done when

No JUDGED entry has `exact: null`, and `--judge` passes on each
mutant's recorded log. Every suite above judges a mutant by the exact
set of checks its run fails.

## Log

- 2026-12-26: Every JUDGED entry now has an `exact` key. An entry with
  a set is judged exactly: its run must fail each check in the set and
  no other. An entry with `exact: null` is judged by its check's words
  as before, so no landing is blocked. The judge says "recorded, not
  exact" and prints the set the run failed, which the landing that ran
  it writes into the entry in the same commit. `--check`, run in
  Golem's setup part, refuses an entry without the key.
  `--record <mutant> <log>` prints the set a run's log shows.
  `per-part`, the harness's own check of a part, is not counted.
  
  - Three entries already had a set.
  - `timed-run-unchecked` takes its four from ticket 143's landing
    (`/Users/john/.tmp/agent-a823-logs/t143/v-golem-timers-mutant.out`).
  - 49 take theirs from the newest recorded run under `/Users/john/.tmp`
    whose log shows the mutant caught by its own words. The log is
    named in each entry's `recorded`.
  - 65 have `exact: null`: no run is on record, or the newest run found
    did not show the catch by its words (7 of them).
- 2026-12-26: Core's `test/mutant-run.mjs`, the judge of 20 suites in
  core, Cluster and Cloudflare, takes the same rule. A batch's
  `exact` map, or a mutant's own `exact`, names the checks its run
  must fail. A run fails the checks its control passed that it did not
  pass, and any it printed `not ok` for. A mutant with no set is
  judged by its words, reported "recorded, not exact", and its set is
  printed on a `#` line naming its batch. `--record <logDir> <mutant>`
  prints that line from a kept batch.
