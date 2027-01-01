---
id: 485
title: "Golem: beat-replay's BR-2 failed on main, its worker never named in its TriggerLog (load suspected, unverified)"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-a823b6689371f217e
created: 2027-01-01
updated: 2027-01-01
decisions: [1088]
resolution: fixed
closed_by: decision 1088
---

## Problem

Ticket 481's chunk 1 (its second rerun, c1c) ran the latency part alone
as its control, on main d6fde77c4, on a fresh Golem server of its own
(`SHEM_GOLEM_PARTS=latency node scripts/per-part.mjs`, under the suite
lock). It failed one check:

`not ok - BR-2 after-join`: the call tagged `br2-1798785342
x-shem-test-beat-hold: after-join;` had its "worker never named in its
TriggerLog".

`scripts/beat-replay.mjs` (ticket 146) waits up to `HANG_GUARD` for the
call's worker to appear in its TriggerLog (`workerOf(tag)`), and here it
never did. BR-1 and BR-4 in the same run passed. The same part's control
run an hour earlier (chunk 1's first run) passed BR-2 and failed WP-1
(ticket 467) instead.

Load suspected, unverified. Other trees' suites were running, and the
server's 1-minute load average was 10.8 to 69.7 over the run (mean 19.9).
No second sighting yet, and nothing here shows that load, rather than a
bug, kept the worker out of the TriggerLog.

- The run's output:
  `/Users/john/.tmp/t126-logs/br2-485/control.out` (line 8945).
- Its server log:
  `/Users/john/.tmp/t126-logs/br2-485/control-server.log.gz`.

## Expected

BR-2 passes on an unsaturated run of the latency part, or its failure is
explained by the server log: where the `after-join;` call went, and
whether its worker was ever made.

## Plan

- Read the server log for `br2-1798785342`: the call's route, the
  worker it was given, and whether the TriggerLog write happened late or
  not at all.
- Run `scripts/beat-replay.mjs` alone, unsaturated, a few times (under
  the suite lock, a repeat batch), keeping each server log.

## Done when

- The cause is named from the logs (load, with the measure that shows
  it, or a bug, fixed with its check), and the latency part's control
  passes BR-2. Ticket 481's latency chunk waits on this ticket and 467.

## Found: the call was answered NotStarted, and BR-2 never heard it

Read from the kept server log (agent a823, 2027-01-01).

### What happened to the call

BR-2's call (`POST /shem/actvia/<br2 key>/via`) began at 06:44:43.288.

- **The router was slow to start.** Its creation took 5,412 ms.
- **The actor's creation was slower than the sender's bound.** The
  router asked `ShemSender("pool-2-2")` to have the `ShemActvia` actor
  made. The sender triggered `ShemCreator` at 06:44:53.280, then looked
  for the actor in Golem's metadata every few hundred ms. At 10 s,
  `CREATE_VISIBLE`, it had not appeared. The sender answered
  `NOT_VISIBLE` (logged at 06:45:03.589), which the router hears as
  `NotStarted`.
- **The router answered at 06:45:05.313** (22,025 ms). This is the
  designed 503 `Unavailable` `NotStarted`, `ran: false`: nothing of the
  call ran. The body was not kept, so this is inferred from the
  sender's and router's records.
- **Golem made the actor only after that.** Its instance appeared at
  06:45:06.702, 13.4 s after the creator was asked. The creator's own
  instance took 4.4 s to start, and its "Ensuring local target worker
  exists" for the actor took 4.7 s.
- **`fnsleep` never ran.** The actor ran three short invocations with
  no call to it, so no worker was started and none was named in the
  TriggerLog.

### Why BR-2 failed

BR-2 sent the call and then only looked for its worker, for
`HANG_GUARD`. It never looked at the call's answer, so it waited out the
whole bound for a worker that could never come, and reported "never
named".

The slow creation itself is Golem's: G78 (ticket 492), creation slow
under load. The server's load average was 10.8 to 69.7. The answer is
the designed end for a creation not seen within `CREATE_VISIBLE`.

## Fix (decision 1088)

- **Resend a call that never ran.** `beat-replay.mjs` now hears each
  call while it looks for the call's worker (`started`). A 503
  `NotStarted` with `ran: false` is "not yet": the call is sent again
  within `HANG_GUARD` of the first, and says so. Deletion-replay's DR-10
  does the same.
- **Any other early answer fails at once.** It names the answer instead
  of waiting out the bound.
- **BR-3's settled call** sends again in the same way.
- **Live rows, under the suite lock**, each on a fresh server:
  - control: main's `beat-replay.mjs` with BR-2's first call sent with
    `x-shem-test-create-bound: 1`, so its actor is never seen in time.
    This is a deterministic reproduction.
  - the fixed file with the same knob;
  - the fixed file as it is.

### Results (2027-01-01, one fresh server each, under the suite lock)

- **Control** (main's file, the knob): exit 1, 3 ok. BR-2 failed with
  "worker never named in its TriggerLog", the reproduction.
- **Fix** (the fixed file, the knob): exit 0, 4 ok. It said "not
  started (503 NotStarted, ran false, after 637 ms): sent again", and
  BR-2 passed.
- **Run** (the fixed file as it is): exit 0, 4 ok.

Closed by agent a823, decision 1088.
