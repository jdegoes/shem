---
id: 611
title: "Console: the dropped-stream resume case sometimes misses the calls made while down"
state: open
kind: bug
area: [console, web]
assignee: a2565
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

`test/integration/events.test.ts`, "a dropped stream resumes from its
last event: the calls made while it was down arrive, none twice",
failed once in 21 runs. The case drops every event stream, makes 3
`add` calls while the stream is down, and then waits, settling every
500 ms, for up to 30 rounds (about 15 s). It needs the stream back,
plus at least `had + 3` invokes drawn for the order, where `had` is
the number drawn before the drop. In the failing run the stream did
come back, but only 5 invokes were drawn, not the 7 it needed:

```text
Error: the calls made while down: not after 30 calls (reconnected: 1
new connection(s); invokes drawn: 5, expected at least 7 (4 before
the drop, 3 made while down), 10 rows drawn)
```

Seen on ticket 589's landing run, at 00:53:40 on 224ef437d
(evidence: a35b1's `e589/land.log`). 589 touches no code on this
path. The same file passed 10 of 10 at 9c39f0d68^ and 10 of 10 at
9c39f0d68 (Shem 561), each in its own worktree under the suite lock.
So it is a flake on main, not 589's and not 561's. That is 1 failure
in 21 runs.

Two readings, neither tested:

- The case samples `had` after the 3 calls are sent, not before. If
  one of them is drawn before the drop takes hold, it counts toward
  `had`, and then `had + 3` needs a fourth call that never comes. 4
  drawn before, plus 1 of the 3 arriving early, would give this
  shape. This is the same kind of bug as ticket 597: a fixed point
  sampling a later state.
- The backend's feed may not replay every call made while its reader
  was away, once the reader returns with `Last-Event-ID`. That would
  be a real defect in `web/feeds.ts`.

## Expected

The case passes every time, or fails only when a call made while the
stream was down is not delivered.

## Done when

- The cause is shown with evidence, such as a trace of the count at
  each step, or the backend feed's ring around the drop, not argued.
- Fail-first: a case that forces the losing order (for example a
  call drawn before `had` is sampled, through a seam) fails on main
  the way the flake did.
- The fix makes the count independent of when the calls are drawn.
  For example, take `had` before the drop and count the handles of
  the 3 calls made while down, not a total. If the feed is at fault,
  the fix goes in the feed, with its own case.
- The file passes 20 of 20 under the lock, and unit and integration
  pass through the runner (`--changed origin/main`).

## Log

- 2027-01-02: filed by the console lead at the coordinator's request,
  from ticket 589's landing run and a35b1's bisect. It goes to a2565
  after ticket 597, because both are events-stream test timing, and
  it may share 597's cause.
