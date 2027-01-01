---
id: 516
title: "Cloudflare: miniflare.mjs CF5, a call cut off by a restart, not run again within its window under load"
state: open
kind: bug
area: [provider-cloudflare, tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

In ticket 507's `npm test` (branch t507, 2027-01-01, suite width 28,
load average 20 to 26), `test/miniflare.mjs` CF5 failed:
`'none' !== 'worked'`. Run alone, it passed 11 of 11 on the same tree.

CF5 works like this. The job actor's `run` starts a function call
(`millis: 1000`). The first runtime is disposed 200 ms later, and a
second one over the same storage polls `result` 80 times, 50 ms apart.
It expects the call to have run again and answered.

What the kept output shows (UTC; the excerpt is in the agent's log
folder, `t507/cf5/cf5-output.txt`):

- 15:47:55.510: `job` applies `run`.
- About 15:47:55.71: the first runtime is disposed.
- workerd warns: "SQLite alarm handler canceled with
  requestScheduledAlarm", for an alarm scheduled at 1798818476.51 s
  (15:47:56.51, one `OUTBOX_WATCH` after the `run`).
- 15:47:56.421 to 15:48:02.959: 82 polls of `result`, about 6.5 s.
  No other wire of `job` appears, and no answer of the function call.

Inference, not verified: the call did not reach its function object
again. The job's outbox resend, due from the alarm the warning names,
seems not to have fired in the second runtime within the window.

## Not ticket 507's

Ticket 507 changed what a function object does with a call over a
request: it stores `fheard:` before the end, and `fnStart` reads it.
CF5's call is an actor's, replied to the actor, so no `fheard:` is
written. `fnStart` only reads the key and finds nothing, and that read
comes only after the call reaches its function object. The output shows
no sign that it did.

## Plan

- Find which object the canceled alarm was, and whether the second
  runtime re-arms the outbox watch after a restart that cancels it.
- Derive CF5's window from the recovery path's own steps (the outbox
  watch, the function's 1 s, and the answer), not a fixed 80 × 50 ms.
  Or wait on a handshake rather than a time.

## Log

- 2027-01-01: filed by agent a823 from ticket 507's landing run,
  at the coordinator's direction.
