---
id: 486
title: "Console: the Events stream's resume after a drop drew none of the calls made while down, once, under load"
state: open
kind: test
area: [console, tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

In ticket 438's repeat batch of the integration tier, at 8 files at a
time on main 97a2dc61d plus ticket 445's change, run 7 of 10 failed one
case of `test/integration/events.test.ts`. The case was "a dropped
stream resumes from its last event: the calls made while it was down
arrive, none twice":

```text
Error: the calls made while down: not after 30 calls; drawn: [5 rows,
  order o-48213's "add" invokes and their ends]
 ❯ test/integration/events.test.ts:70:45
```

The other 9 runs passed. The failing run took 127 s, where the others
took 43 to 75 s, so the machine was loaded. The case took 18.3 s.

The case drops every stream (`dropAll`), makes 3 calls, then waits up to
30 half-second rounds for a reconnect (`retryMs` 1500) and for 3 more
invokes of its order than it had. Where the wait ran out is not recorded:
whether the stream came back (`NodeEventSource.connections`) or the
invokes did not arrive. Unverified: a resume under load that misses the
calls made while down, a reconnect slower than the wait, or a count that
the grid's rows cannot show.

## Expected

The case fails only when the resume is wrong, and it says which half of
its wait did not hold: no reconnect, or the calls made while down not
drawn.

## Plan

- Make the wait's message say which condition failed, with the
  connection count and the invokes drawn against those expected.
- Reproduce it under load: the integration tier at 8 files in a repeat
  batch on the machine's lock, or a planted delay on the backend's
  resume.
- Fix the resume, or the case's reading of what is drawn, not the
  wait's length.

## Done when

- The case names the failing condition when it fails.
- A repeat batch of the integration tier at 8 files passes 10 of 10,
  with the logs kept.

## Log

- 2027-01-01: filed by ticket 438's agent from its integration repeat
  batch (run 7 of 10, 8 files at a time), run log
  `t438-repeat2/integration/run-7.log` in that agent's scratchpad.
