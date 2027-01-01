---
id: 516
title: "Cloudflare: miniflare.mjs CF5, a call cut off by a restart, not run again within its window under load"
state: closed
kind: bug
area: [provider-cloudflare, tests]
assignee: agent-a823b6689371f217e
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-a823b6689371f217e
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

## Found (agent a823, 2027-01-01): recovery is sound, the window was not

The coordinator asked to settle it deterministically first: a restart
that does not re-arm the job's outbox watch would leave the call
unanswered for good, which is a hang, not a window.

`test/restart-outbox.mjs` (new) cuts the job's call of `work` at a
point the test chooses, with a hook and no load, then opens the same
storage in a new runtime:

- **RO-1, the send held.** The job's send to its function object never
  answers in the first runtime. At the cut, the job's storage holds the
  call in its outbox (`out:`) and its watch alarm. The new runtime's
  alarm sends it, and the job hears `worked`.
- **RO-2, the run under way.** The send is taken, and the runtime is
  disposed while `work` runs. The call runs again, and the job hears
  `worked`.

Both passed 3 of 3, and an earlier probe of the same two cuts passed
16 of 16. The longest time from disposal to answer was 1.9 s on a
machine at load 26.

In RO-1 the new runtime leaves the job to its alarm: a call of the job
would send what its outbox holds, and so recover the call with no
watch at all. RO-2 leaves it the same way.

The mutant batch `test/restart-outbox-mutants.mjs` (new) judges RO-1:

- **watch-unset**: the turn that puts the call in the outbox sets no
  watch alarm. RO-1 fails exactly, in its words "not answered".

A second by-hand break, taken at first for the re-arm on load, is the
alarm's own re-arm while sends are still to go (ticket 8), at the end
of `alarm()`. It failed RO-1 only together with watch-unset. Alone it
leaves RO-1 passing, because RO-1's alarm sends the call and ends with
the outbox empty. No check reaches that re-arm; ticket 519 owns that.

CF5 reaches a third path. It calls the job in the new runtime, and that
call's turn sends the outbox, so CF5 passed with both breaks applied.

The warning in the failed run ("SQLite alarm handler canceled with
requestScheduledAlarm") suggests an alarm handler cut off and retried
by workerd. Cloudflare's alarms documentation says such retries use
"exponential backoff starting at a 2 second delay". That is not
verified for a handler canceled this way, so no bound rests on it.

## Fix: CF5 judged by progress

CF5 polled 80 times, 50 ms apart (about 4 s), a fixed number. It now
has no total. Its Worker is the example's with the store peek beside it
(`test/store-peek-worker.mjs`). It waits with `store-peek.mjs`'s
`settle` while what the job or its function object has stored moves:
the outbox sent, the alarm fired, the call stored and run, the answer
applied. It fails only when nothing of either has moved for `settle`'s
ten quiet looks (each answered at a change, or after 1 s) and the job
does not hold `worked`. RO-1 and RO-2 wait the same way.

## Log

- 2027-01-01: filed by agent a823 from ticket 507's landing run,
  at the coordinator's direction.
- 2027-01-01: closed by agent a823. Recovery holds at both cuts
  (RO-1, RO-2). CF5 and RO-1 and RO-2 wait by progress, with no total;
  RO-1's watch has a mutant. The coordinator rejected a first fix
  that derived a 9 s window from an unconfirmed retry delay.
