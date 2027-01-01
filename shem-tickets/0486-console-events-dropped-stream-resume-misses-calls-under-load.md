---
id: 486
title: "Console: the Events stream's resume after a drop drew none of the calls made while down, once, under load"
state: open
kind: test
area: [console, tests]
assignee: console-events-resume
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
- 2027-01-01: taken by console-events-resume from main 46cb9848a.
- 2027-01-01: the diagnostic, landed alone (console-events-diagnostic).
  The wait names the half that did not hold: "no reconnect: N
  connection(s), M before the drop", or "reconnected: …", with the
  invokes drawn against those expected and the rows drawn. It leaves out
  the stream's last event id, since the case asserts Last-Event-ID
  separately once the wait ends.
- 2027-01-01: a likely cause, shown but not yet caught in a real run.
  The Events view mounts only the rows its viewport shows (`windowOf`,
  `src/core/layout.ts`), newest first. The case counted the order's
  invokes drawn and needed 3 more. Once the tail outgrows the window,
  each new row pushes an old one out, so the drawn count holds still
  even as the calls arrive. Under load, the first wires' loop makes many
  calls before the first draw, which could fill the window. Run 7's
  drawn rows were all the order's own. A planted full window (a
  20-row viewport and 20 more calls) failed the old count with run 7's
  shape: "reconnected: 1 new connection(s); invokes drawn: 6, expected
  at least 9 (6 before the drop, 3 made while down), 12 rows drawn".
  The fix counts the calls made while down by handle: invokes of the
  order whose handle was not drawn before the drop. Each call's handle
  is its own: `fresh()` (`code/shem/src/shem/Idempotency.ts`) derives
  it from the time, a random number and a counter incremented per call.
  With the fix, `events.test.ts` passed 5 of 5. It stays unlanded on
  console-events-resume (30f872141) until a run catches the old
  failure with the diagnostic in.
- 2027-01-01: not reproduced under load. An unthrottled batch of 10
  at 8 files passed 10 of 10 (`t486-repro/integration`). So did a
  batch of 10 at 8 files under `taskpolicy -c background`, with the
  old case and the diagnostic in; its runs took 183 to 232 s
  (`t486-load-old/integration`). That batch's run 10 failed two other
  cases: the fixture-leak sweep race that ticket 438 fixes, and ticket
  498. The ticket stays open.
