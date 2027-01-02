---
id: 631
title: "core: ADV110-1 stored none of a turn's two timers in main's full suite: the test closes its provider 30 ms after the trigger"
state: closed
kind: bug
area: [core, tests]
assignee: agent-459
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: "fixed (the check): ADV110-1 lets its provider go once the turn's timers are written, by order"
closed_by: agent-459
---

## Problem

Main's full verdict for core (agent-459, at 11b40c7f4, under core's
lock from 03:46 EST on 2027-01-02, beside Cloudflare's verdict and
Cluster's suite). No open ticket held it.

`test/adversarial110.ts`'s ADV110-1 ("a turn's two timers are both
stored and both fire after a restart (a store that cannot list its
ids)") failed: "the store kept 0 of the turn's 2 timers". ADV110-2 to
ADV110-6 passed.

The check triggers `go` and then closes the provider after
`Effect.sleep(30)`, before it reads `~timers`. Inference, not shown:
under load the turn had not run, or its snapshot had not been saved,
within 30 ms, so no timer was stored yet. That is a fixed-time wait
where the check means an order: the turn's save, then the provider
going.

Kept in `code/shem/evidence/ticket-631/adversarial110.log.gz`.

## To do

- Wait for the turn's save (the store's write of the turn's snapshot),
  not 30 ms, with a fail-first under load and a mutant.

## Found (2027-01-02)

The guess was wrong in its order. The store's writes, printed in a
scratch copy of the old check with its process stopped 200 ms of every
202 (as a loaded machine stops it), show it. In the failing run the
turn was saved with both timers (`~timers` written with 1, then 2
entries). Then both timers fired, and `~timers` was written with 1,
then 0, all before the close. The 30 ms sleep ended only after a stop
longer than the timers' 150 ms, so the check read an entry its timers
had already left. The turn was saved in time.

## Fix

ADV110-1 (`test/adversarial110.ts`) is judged by order:

- the first provider goes once a write of `~timers` holds both timers,
  or once one is gone from it (the turn's writes are over);
- what was kept is read from those writes, so a write holding both is
  the check's "both stored";
- a timer that fired before the provider went (a stop longer than the
  timers' 1,000 ms) leaves the restart nothing to arm, and is a no
  verdict, never a pass;
- the restart is asked for its count once the actor's snapshot says the
  invocation was served, or once both timers fired there and the next
  snapshot was saved.

The fail-first, with the process stopped 200 ms of every 202 (and
50 of 52, and 200 of 210): the old check failed 4 of 8 runs at 200 ms
stops, "the store kept 0 of the turn's 2 timers". The new passed 12 of
12, at all three patterns. With pass 110's bug put back in a copy of
the build (`local.ts` writing a turn's timers as the armed ones plus
the one), the new check fails ADV110-1 alone: "the store kept 1 of the
turn's 2 timers (its writes of them: 1, 1, 1, 0)". Unmutated in the
same copy, it passes.

## Log

- 2027-01-02: filed by agent-459, from main's full core verdict.
- 2027-01-02: fixed and closed by agent-459. The cause, by order: a
  stop past the timers let them fire before the 30 ms close. ADV110-1
  now goes by the store's writes.
- 2027-01-02: the fix's mutants, planted in scratch copies before, are
  a batch through runBatch in core's npm test:
  test/adversarial110-mutants.mjs (turn-timers-dropped, failing
  exactly ADV110-1).
