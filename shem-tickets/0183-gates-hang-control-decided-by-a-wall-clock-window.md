---
id: 183
title: "Cluster: gates-hang's control decides by a wall-clock window, reading the probe child's startup as storage latency"
state: closed
kind: test
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [831]
resolution: fixed
closed_by: decision 831
---

## Problem

`test/gates-hang.ts` checks its control on the free file before the
freeze. It sleeps 1 s, then asserts that the gate, `base + 1 × W`
(base 1 s), is under 1500 ms. W is the probe's latency. The probe
(`probe` in `test/gates.ts`) is a child node process, and a commit it
has in flight counts as W for as long as it has taken. Under the
suite's load, the child's start and first commit run past 500 ms, and
the control fails while the storage is free. A wall-clock window is
deciding the check, not the state it observes.

Evidence: the control failed with the same words in full runs of
main's tree and of branches built on it:

- f123h (ticket 123's landing verdict, 2026-12-27, log
  `/Users/john/.tmp/t127/f123h/cluster-test.log`): "the control: on
  a free file the gate was 2032 ms, not about its base". Alone, the
  file passed on main (581da2db) and on ticket 123 (bb40e618), in
  17.7 s each.
- Main's tree under load: 2045 ms
  (`/Users/john/.tmp/t126-logs/load-base7-2.log`, 2026-12-25) and
  2527 ms (`/Users/john/.tmp/agent-a823-logs/two/base.log`,
  2026-12-25).
- Others: 2580 ms (`/Users/john/.tmp/agent-a823-logs/t117/verdict.log`)
  and 2569 ms (`/Users/john/.tmp/t32-env/abba2/r3-8-branch.log`,
  2026-12-20).

It is on the Cluster known-fail list until this ticket is fixed.

## Expected

The control decides from the probe's state, not from the time it
took. W on the free file is read once the probe has made its first
commit, as that commit's latency, and the control's claim (W a few
milliseconds) is checked on that. It is never checked against a window
after a fixed sleep.

## Plan

1. Wait for the probe's first completed commit, which the probe says
   on its output, before reading the control's gate.
2. Check the control on W measured from completed commits only, with
   no commit in flight.
3. Run gates-hang alone and in a full suite, and take it off the
   known-fail list.

## Done when

- gates-hang's control waits on the probe's state, with no window.
- It passes in a full Cluster suite run, and is off the known-fail
  list.

## Log

- 2026-12-27: fixed (decision 831). The probe (`test/gates.ts`) now
  says how many commits it completed and how long the one in flight has
  taken (`commits`, `inFlight`). gates-hang's control waits, under a
  30 s guard that only fails it, until the probe has completed a commit
  and has none in flight, then reads the gate from completed commits
  only. No sleep, no window. Mutant `commit-unheard`
  (`test/gates-hang-mutants.mjs`, in `npm test`): the probe's completed
  commits are never heard, caught in the control's own words ("the
  probe completed no commit on the free file"). Alone on the tree,
  gates-hang passed in 16.7 s.
- 2026-12-27: its mutant's exact set (ticket 171's judge), recorded
  from a locked run of the branch at 4873ebd3 (sets186c):
  `commit-unheard` fails exactly gates (the check's name
  before its first colon); pasted into its batch.
