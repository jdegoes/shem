---
id: 123
title: Cluster suites fail when SQLite commits stall under disk contention
state: open
kind: bug
area: [provider-cluster]
assignee: unassigned
created: 2026-12-22
updated: 2026-12-22
decisions: []
resolution: null
closed_by: null
---

## Problem

On 2026-12-22, during ticket 32's work, a full Cluster `npm test` failed
21 suites while another session's work was loading the disk: shard-move,
fencing, start-bound, ticket21, ticket25, ticket27, ticket27-end,
ticket28, ticket30, ticket31, ticket32, gates-derive, store-busy,
output-gate, lease-lapse, sqlite-one-writer, held-bound-http,
deploys-rolling, audit6-stall, adversarial66 and adversarial67.

What the run measured:

- gates-derive's storage probe: SQLite commits at a median of 186 ms,
  worst 1795 ms (GD2: 139 ms). On a quiet disk afterwards, F_FULLFSYNC
  measured a median of 5.7 ms, worst 9.4 ms.
- store-busy SB-3: the event loop stopped for 1671 ms while a call
  waited on the file lock.
- GD6: the other process held the file 0.899 of the time, not about
  half.
- fencing, start-bound and ticket32: runners fenced "after another
  runner took it over", leases lapsing behind slow writes.
- shard-move's control, with no runner joining: 17 calls had no element
  after 15 s.

The changes under test touched no Cluster or storage code. A load is
not an excuse: each failure is a finding until it is traced.

Evidence: `/Users/john/.shem-test-failures/test-2026-12-22T01-33-16-964Z-4cDxCs`
and `/Users/john/.tmp/t32-env/helper-move/cluster-test-1.log`.

## Rerun (2026-12-22)

The 21 suites alone, with the same outside load still running: 7
failed again, with commits at a median of 37 to 39 ms, worst 1430 to
1769 ms.

- ticket25: "it ran with no runner".
- gates-derive GD6: the other process held the file 0.792 of the time.
- lease-lapse LL1: the lease lapsed at 14016 ms, past its 10 to 14 s
  window. LL2: writes landed after the lapse (t19@c, t22@c).
- deploys-rolling: the streamed watch heard `{"elements":[200]}` and
  missed element 100.
- held-bound-http HB-CH1: timed out at 2 min.
- shard-move and ticket32: failed again.

LL2 and deploys-rolling are safety breaches, not timeouts: a write
after its lease lapsed, and a streamed element lost. Trace them first.

Evidence: `/Users/john/.shem-test-failures/test-2026-12-22T01-38-53-817Z-PoxJxZ`
and `/Users/john/.tmp/t32-env/helper-move/cluster-test-2.log`.

## Fix

Trace each failing suite and sort it into one of:

- a real defect under slow storage, such as calls that stall instead of
  failing typed, or the shard-move control's 17 calls with no element
  while no runner joined: fix it;
- a bound not derived from storage latency, where the check assumes
  fast commits: derive the bound from the storage probe's measurement,
  or have the check refuse to judge, by name, when the probe shows the
  disk is outside the bound's premise. Never pad it;
- correct behaviour that the check misjudges, such as a lease lapse
  that fences safely: fix the check.

## Done when

- Every one of the 21 suites is traced and sorted, with the reason
  recorded here.
- Each fix has a check and, where it applies, a mutant.
- The Cluster suite passes under induced disk contention (a recorded
  fsync delay), with the storage probe's numbers reported.
