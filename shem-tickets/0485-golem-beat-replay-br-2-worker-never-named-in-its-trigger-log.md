---
id: 485
title: "Golem: beat-replay's BR-2 failed on main, its worker never named in its TriggerLog (load suspected, unverified)"
state: open
kind: bug
area: [provider-golem, tests]
assignee: null
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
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
