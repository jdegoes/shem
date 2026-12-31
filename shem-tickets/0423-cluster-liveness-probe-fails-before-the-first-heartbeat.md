---
id: 423
title: "Cluster: the liveness probe answers a failure before a runner's first heartbeat has ended"
state: closed
kind: bug
area: [provider-cluster]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-31
updated: 2026-12-31
decisions: [1037]
resolution: fixed
closed_by: null
---

## Problem

Shem's Cluster lock storage answers Effect Cluster's liveness probe
(`refresh` with no shards, `code/shem-cluster/src/shem-cluster.ts`)
from `beat`, the start of this runner's last heartbeat that ended. It
fails the probe with `no heartbeat of <runner> ended within <ms> ms`
once `performance.now() >= beat + lease - LEASE_MARGIN`. `beat` starts
at `-Infinity`, so a probe answered before the runner's first
heartbeat has ended always fails, however new the runner is. Effect
Cluster then logs "Shard lock storage is unhealthy" and clears the
runner's shards until a later probe passes.

Evidence: ticket 314's verdict s314o, t314-outbox-kill
(`~/.shem-test-failures/test-2026-12-30T04-24-36-049Z-YGz6U8/t314-outbox-kill.log`,
lines 14 to 22). Runner r2 on 23722 logs "Listening on" at
23:24:38.024, then "Shard lock storage is unhealthy" at 23:24:38.441,
417 ms later, with the cause "no heartbeat of localhost:23722 ended
within 12000 ms", then "has recovered" at 23:24:39.669. A runner that
had listened for 0.4 s cannot have gone 12 s without a heartbeat: no
heartbeat of its own had ended yet.

It was harmless there (r2 held no shards yet, and recovered in 1.2 s),
but the words are false and look like a storage stall. It was found
in ticket 325's analysis, where the line had been read as the failing
runner's; it was a sibling's.

## Expected

A runner's probe before its first heartbeat has ended is answered as
its start, not as a lapse: `beat` starts at the runner's registration
(or the probe counts from it), so the probe fails only once a lease's
worth of time has passed with no heartbeat ending.

## Plan

1. A check: a runner whose first heartbeat is held answers a probe
   made at once without failing, and fails it once the lease less its
   margin has passed with no heartbeat ending. A mutant: `beat` left
   at `-Infinity`.
2. The fix in the lock storage, with the guide's and Cluster README's
   words on the probe checked.

## Done when

- The check and its mutant pass in Cluster's npm test, landed with its
  own run.

## Log

- 2026-12-31: filed from ticket 325 (the coordinator: its own ticket,
  not folded into 325), agent ae3e45. Unverified: whether a probe that
  fails this way at a runner's start can ever cost shards it already
  holds (here it held none).
- 2026-12-31: fixed on branch t423, stacked on t325s (the coordinator:
  answer from the runner's registration state, decided from the
  provider's semantics; decision 1037, provisional). The lease keeping
  records `firstAsked`, the start of the runner's first registration or
  probe heartbeat; while no heartbeat or registration has ended, the
  probe answers from it, and fails only once the lease less the margin
  has passed since it, in its own words (`no heartbeat or registration
  of <runner> ended within <ms> ms of its first`). Once one has ended,
  as before.
  - `test/ticket423.ts`, every write held by the test hook
    (`blockLocks`), so nothing ends until the check lets it: T423-1 (the
    first probe succeeds, one within the bound too, one past it fails in
    those words; let go, the probe succeeds) and T423-2 (a registration
    held: a probe within its bound succeeds, one past the bound since
    the registration began fails, though the first probe was later).
  - `test/ticket423-mutants.mjs`: `probe-from-nothing` (the `-Infinity`
    answer put back) caught by T423-1 and T423-2, exactly;
    `registration-not-asked` caught by T423-2, exactly.
  - `lock-ops.ts` LO4 asserted the old answer (the first probe failing
    with the file held 1.5 s); it now asserts the first probe succeeds,
    and still that one succeeds once a heartbeat has ended. Through the
    runner: ticket423 2 ok, lock-ops 25 ok.
  - The Cluster README's probe sentence says so. Landed with its own
    Cluster run, stacked with tickets 408, 407 and 325.
