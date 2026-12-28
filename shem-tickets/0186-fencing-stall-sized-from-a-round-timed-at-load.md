---
id: 186
title: "Cluster: fencing's stall is sized from a round timed at load, so it can end before p applies b1"
state: closed
kind: test
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [829]
resolution: fixed
closed_by: decision 829
---

## Problem

`test/fencing.ts` freezes runner c in its ledger's `slow` turn, so
that p takes the ledger's shard and applies `b1` while c cannot run.
Its control then asserts that c has not resumed before p applied `b1`.

The freeze is a synchronous busy wait of `FENCE_STALL_MS` (20 s) in
`test/fencing-app.ts`. A handler reads no clock, so it counts rounds
of arithmetic, sized from one round timed once when the module loads.
The runner process loads under the suite's load and before the engine
has compiled the loop, so the round timed then is slower than the
rounds the stall later runs. The stall then ends early, and p's
takeover and `b1` race it: the control can fail although nothing went
wrong.

Evidence, f170e (ticket 170's landing verdict, 2026-12-27 13:18, log
`/Users/john/.tmp/t127/f170e/cluster-test.log`): "the control: c
resumed before p applied b1". c's log says `stalling 22223 rounds
(about 20000 ms)` at 1798395509272 and `resumed after 22223 rounds`
at 1798395519153: the 20 s stall lasted 9.9 s. The same run's p
logged "no heartbeat of localhost:23000 ended within 3000 ms". The
stall code is main's (2026-12-15 and 2026-12-21); ticket 170 touches
no fencing file. fencing passed in f123m, ticket 123's landing.

It is on the Cluster known-fail list until this ticket is fixed.

## Expected

c stays frozen until p has applied `b1`, decided by state, not by a
length of time. No clock in the handler, no calibration, and nothing
for the control to race.

## Plan

1. Gate the stall on the test: c's `slow` turn blocks until the test
   tells it that p has applied `b1`. The test sees `b1` applied, then
   signals c, by a pipe or by a file c's runner polls outside the
   handler (the handler only waits on the gate, as a blocked event
   loop would).
2. Drop the round calibration and `FENCE_STALL_MS`'s timed wait, and
   the controls it made necessary ("c resumed before p took the
   shard", "before p applied b1" become what the gate guarantees,
   checked once).
3. Only if a gate cannot keep c frozen as a blocked event loop is: a
   control that measures the stall's real length and gives no verdict
   when it ran short.
4. Run fencing alone and in a full suite, and take it off the
   known-fail list.

## Done when

- c's stall ends on the test's signal after p applied `b1`, not on a
  calibrated count of rounds.
- fencing passes in a full Cluster suite run, and is off the
  known-fail list.

## Log

- 2026-12-27: fixed (decision 829). c's `slow` turn now waits, its
  thread blocked (`Atomics.wait` between looks, no clock read), until
  the file `FENCE_GATE` names exists; `fencing.ts` writes it only once
  it has seen p apply `b1`, so the controls "c resumed before its gate
  opened" hold by construction, and are kept as checks of the gate.
  The round calibration and `FENCE_STALL_MS` are gone (no other test
  used them). p's takeover keeps its 19 s guard, now a hang guard, not
  a window it races. Mutant `stall-ungated`
  (`test/fencing-mutants.mjs`, in `npm test`): the stall ends without
  its gate, caught by fencing in its own words ("c resumed before its
  gate opened"). Alone on the tree, fencing passed in 8.9 s.
- 2026-12-27: its mutant's exact set (ticket 171's judge), recorded
  from a locked run of the branch at 4873ebd3 (sets186c):
  `stall-ungated` fails exactly fencing; pasted into its batch.
