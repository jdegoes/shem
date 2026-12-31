---
id: 299
title: "compose-more's race and zip checks decide which part ends first by latches, not sleep margins"
state: closed
kind: test
area: [core, tests]
assignee: agent-aaa7914e7a311b36e
created: 2026-12-28
updated: 2026-12-28
decisions: [1033]
resolution: fixed
closed_by: "(#299)"
---

## Problem

C2 of `code/shem/test/compose-more.ts` failed in a landing verdict
(2026-12-28, log kept in
`/Users/john/.shem-test-failures/test-2026-12-28T15-29-58-302Z-KQbgcd/compose-more.log`):
it asserted `{ error: "near: none" }` for `fastest({ item: "caviar" })`
and got `far: none`. C1 to C5 decided which part of a `Fn.race` or a
`Fn.zip` ends first by `Effect.sleep` margins of 5 to 60 ms (on caviar,
far failed at 30 ms and near at 40 ms), so a loaded machine could
invert the order and the check judged an order it had not set.

## Expected

Each of C1 to C5 sets the order in which the parts end by construction,
with no sleep as an order, no widened bound and no retry, and keeps its
meaning: in a race the first success answers and the other is
interrupted, an early failure waits for the other, and when both fail
the last failure is the error; a race's outcome does not depend on the
order of its parts; a zip gives both results, run in parallel, and its
first failure is the error and interrupts the other; zip is associative.

## Plan

Latches (`Deferred`), not `TestClock`: the parts run through
`ShemProvider.memory`, and latches the test opens itself need no
argument about which clock the implementations' fibers read.

- Each held part's implementation marks that it has started, waits for
  the test to let it go, then succeeds or fails, and marks how it ended
  (interruption included).
- A part's end reaches its caller through the provider, and the
  composite's own step on it (race noting a failure) runs later still.
  A first try that let the next part go once the implementation had
  ended, or once the client's call had ended, inverted C2 on the first
  run: far's failure was noted after near's. So each composite calls its
  parts through a wrapper that keeps the fiber the part's call runs in,
  in the composite, and the test lets the next part go only once that
  fiber has ended, when the composite's step on the part has run.
- `drive(call, parts, order)` forks the call, waits until every part
  has started, lets each of `order` end in turn, then awaits the call's
  outcome and every part's end. A part not in `order` is never let go:
  it ends only if the operator interrupts it.

A mutant batch, `test/compose-order-mutants.mjs`, is added to core's
`npm test` before `node test/run.mjs`. Each mutant swaps which part ends
(or fails) last, and the check must fail in its own words:

- `c1-far-first` (C1): on tea, far ends first, so far answers.
- `c2-near-fails-first` (C2): on caviar, near fails first, so far's is
  the last failure.
- `c3-rev-swapped` (C3): `race(far, near)` runs with the order swapped,
  so the two outcomes differ.
- `c4-near-fails-first` (C4): in the zip on caviar, near fails first, so
  near's is the error.
- `c5-zr-near-fails-first` (C5): the right-nested zip on caviar has near
  fail first, so the two nestings differ.
- `self-test-map` (C2, self-test): C6's expected result changed, which
  C2 never meets, so C2 passes and the mutant is reported not caught.

No exact sets are on record: the landing verdict records them.

## Done when

- C1 to C5 set their orders by latches, and compose-more passes.
- The mutant batch's `--check` finds each edit once.
- Core's `npm test`, with the batch, passes in the landing verdict.

## Log

- 2026-12-28: latches at the implementation alone inverted C2 on the
  first run (`far: none`): far's failure reached the race after near's,
  though near was let go only once far's implementation had failed. A
  probe showed far's client call ending first and the race's note of it
  running after near's. Waiting on the fiber the part's call runs in
  fixed it; compose-more passed, ten checks of ten.
- 2026-12-28: `node test/compose-order-mutants.mjs --check`: each of 6
  applies once. The batch itself runs in the landing verdict.
- 2026-12-28: other checks in core's tests that order outcomes by sleep
  margins of the same shape: none. `test/compose-actors.ts` line 54
  sleeps 20 ms as "the call has started" before interrupting it, a
  different shape, proposed as a ticket of its own.
- 2026-12-31 (on main, after af40273d5): core's `mutant-check.mjs`
  failed on `test/compose-order-mutants.mjs`, whose `--check` counted
  its edits itself (`.split(from)`). It now answers `--check` through
  the core's `checkEdits` (ticket 315's rule, as 147's follow-up
  2fc6f3872 did); its runs were already `runBatch`'s.
