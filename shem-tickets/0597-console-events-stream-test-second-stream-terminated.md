---
id: 597
title: "Console tests: 559's reconnect case sees its second stream terminated on Intel"
state: open
kind: bug
area: [console, tui, test, ci]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Console CI run 53240096095 (jdegoes/shem fde4edd), properties-rest on
macos-15-intel (job 164878095580), failed in `integration (full)`:

```text
FAIL integration test/integration/events-stream.test.ts > the terminal's
events stream (ticket 559) > a stream Shem ends is asked again:
reconnecting, then connected, with the gap named
expected [ 'reconnecting', 'connected', …(1) ] to deeply equal
[ 'connected', 'reconnecting', …(1) ]
```

The connection states it saw: connecting; connected; reconnecting
("the events stream was lost: Shem ended it"); connected; then
reconnecting ("the events stream was lost: terminated"), with the gap
452 to 507. The case's other asserts before that one passed: the
stream still ran, the stub was asked exactly twice, and both events
(`create:1`, `create:2`) were read.

So within the case's 1 s window, the second stream, which the
`close-once` stub should keep open, was cut. "terminated" is undici's
word for a body whose socket ends without the response ending. The
asserts run inside the case, before its teardown, so the stub's
shutdown doesn't explain it.

Two readings, neither shown by a run yet:

- The stub's second answer can drop its socket, for example once it
  has written `create:2`, or on a write that races its close of the
  first.
- The window is too long for what it asserts. The case sleeps 1 s and
  then asserts the last three states. On a slow runner, anything the
  stream does in that second shows as a further state, and the test
  names no bound for how long the second stream must stay open.

It passed on the other 3 properties-rest runners in that run. It is
not yet seen locally.

## Expected

The case checks what it means: after one end by Shem, the client asks
again once, reads on, and names the gap, with no later loss. A real
loss of the second stream fails it with the stub's view of why.

## Done when

- The cause is found, from the stub and the client: a run with the
  stub logging each response's end and each socket's close, repeated
  (for example 50 times locally at nice 18, and under load), shows
  which reading holds. The Log has the counts.
- If it's the stub, the stub is fixed, and a unit case of the stub
  shows its second answer stays open. If it's the window, the case
  asserts the states up to the reconnect and, separately, that the
  second stream stays open for a stated bound, rather than sampling
  the last three after a fixed sleep.
- Fail-first where it can be made deterministic, for example by the
  stub dropping its second socket on purpose, with a clear message.
- The integration tier passes through the runner (`--changed
  origin/main`), and the case passes repeated as above.

## Log

- 2027-01-02: filed by the console lead from run 53240096095's
  properties-rest (macos-15-intel) log. The two readings are the
  lead's, from the log and the test's code, not yet run. Ticket 559's
  stream, reconnect and stub code is shared with tickets 574, 575 and
  580, so this is planned for their agent after 575.
