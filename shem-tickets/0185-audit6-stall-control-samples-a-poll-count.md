---
id: 185
title: "Cluster: audit6-stall's control samples the waiting poll count, so a poll sent before the caller's stop can still carry the end"
state: closed
kind: test
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [830]
resolution: fixed
closed_by: decision 830
---

## Problem

`test/audit6-stall.ts`, step 2, stops the caller (SIGSTOP, outside
the file's write lock). It then waits until the record's runner
counts no poll waiting and one more answered (`testing.polls`), and
takes that to mean that no poll can carry the call's end to the
stopped caller. Step 3 opens the gate and asserts that no poll
carried the end (`ended` 0).

That count is sampled, not exact. A poll the caller sent before its
stop can still be in flight, in the socket or the runner's queue, when
the count reads zero. It then waits at the record, and the end opens
it: `ended` 1, and the control fails, though the caller never ran.

Evidence, the same words in two full suite runs:

- f123i (ticket 123's landing verdict, 2026-12-27 11:35, log
  `/Users/john/.tmp/t127/f123i/cluster-test.log`): "the control: a
  poll carried call a's end to its stopped caller, 1 !== 0".
- 171's core-judge landing on the tree `landmx`, whose `code/` differs
  from main's only in core's `test/mutant-run.mjs` (2026-12-27 08:47,
  `/Users/john/.tmp/agent-a823-logs/t143/mx-cluster-test.out`), the
  same words. It passed in the rerun there.

Alone, the file passes on main (581da2db, 33.8 s) and on ticket 123
(22b353c8, 33.6 s).

It is on the Cluster known-fail list until this ticket is fixed.

## Expected

The control knows exactly which polls the caller sent before it
stopped, and waits until each has been answered, before it opens the
gate. A sampled count is never taken for "no poll can carry the end".

## Plan

1. Have the caller say each poll it sends, with its sequence number
   (`audit6-caller.ts`), and the record's runner each poll it
   receives and answers, by the same number.
2. After the stop, wait until every poll the caller said it sent has
   been answered, and no other has arrived. Then open the gate.
3. Run audit6-stall alone and in a full suite, and take it off the
   known-fail list.

## Done when

- audit6-stall's step 2 waits on the caller's sent polls, by number,
  not on a sampled count.
- It passes in a full Cluster suite run, and is off the known-fail
  list.

## Log

- 2026-12-27: fixed (decision 830). Stronger than the plan's numbered
  sends: before the stop the caller is held from polling at all. The
  provider's test hook `holdPoll` (not API) is asked before each poll an
  external call sends; `audit6-caller.ts` counts the polls it sent and,
  while the test's hold file exists, sends none and says `held after
  <n> polls`. Step 2 waits until the record's runner has answered
  exactly n polls of the call, none waiting, then stops the caller: no
  poll can be in flight, by numbers on both sides. Case a lifts the hold
  before SIGCONT. Mutant `count-held` (`test/audit6-stall-mutants.mjs`,
  in `npm test`): the caller counts the held poll as sent, caught in the
  check's own words ("its caller sent before its hold"). Alone on the
  tree, audit6-stall passed in 34.8 s.
- 2026-12-27: its mutant's exact set (ticket 171's judge), recorded
  from a locked run of the branch at 4873ebd3 (sets186c):
  `count-held` fails exactly audit 6 (its cases' shared
  name); pasted into its batch.
