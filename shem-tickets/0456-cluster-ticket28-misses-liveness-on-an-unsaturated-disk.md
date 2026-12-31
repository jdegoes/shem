---
id: 456
title: "Cluster: ticket28's sender call is not answered within its deadline on a disk that is not saturated"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

In full443-f2 (ticket 443's run of Cluster's `npm test` at width 28,
2026-12-31), ticket28 failed its liveness on a disk the probe measured
far from saturation: ρ 0.57, C 13.5 commits/s, E 2.8 s a commit.
Safety held. `Sender s0.send had not ended within its deadline (139 s)`,
and it was cut off at its gate, 175 s.

Its DEADLINE report, from the log, 144 s after the call began:

- The runner on port 32282 (r2) was healthy and heartbeating. It was
  running other calls to their ends (its log shows `t28got r2:...`
  lines). Yet messages on shards it held stayed unprocessed:
  - the call's `Open` (shard 149, last read 20:22:57);
  - the function's `Run` and one of its `Input`s (shard 133, last read
    20:23:12 and 20:23:13);
  - three `Settle`s.
- Later `Input`s for the same function run on shard 133 were processed
  and replied to. So a later message on the shard was served while an
  earlier one waited.
- `~call/c-8280d8c0...` records `count 0, seen []`. r1's heartbeat
  stopped at 20:23:13: the test killed it, as meant.

ticket28 was already among ticket 443's twenty failures before ticket
443's worker, so the worker is not shown to cause it (inference). The
log is `/Users/john/.tmp/t127/rows/full443-f2-test.log`; the kept copy
is
`~/.shem-test-failures/test-2026-12-31T20-23-11-608Z-dWvTih/ticket28.log`.

## Expected

On a storage that is not saturated, every call is answered within its
gate. A message on a shard a healthy runner holds is processed in its
order, not passed over while later ones are served.

## Plan

- From the kept log, find why r2 did not process the `Run` and first
  `Input` on shard 133 after r1 died: shard handover, read cursor, or
  the function's inbox order. Then reproduce it in a smaller check.

## Done when

- The cause is named and fixed, with a check that fails before the fix,
  and ticket28 passes its liveness on an unsaturated disk.

## Log

- 2026-12-31: filed at ticket 443's close. Ranked high (the
  coordinator): a liveness bug on an unsaturated disk, predating the
  worker.
