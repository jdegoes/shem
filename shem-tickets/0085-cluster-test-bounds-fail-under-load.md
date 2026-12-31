---
id: 85
title: "Cluster checks with fixed bounds fail under load"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-31
decisions: [391, 867, 1035]
resolution: null
closed_by: null
---

## Problem

Under the full suite (28 files at a time, load about 19), ten `code/shem-cluster`
checks fail without any wrong outcome (no double run, no splice, no wrong
value), and pass when run alone, even at load 13 to 25. Evidence:
`~/.shem-test-failures/test-2026-12-17T05-39-31-398Z-3G0yJm`.

- `gates-derive` GD6 and GD3: timing-probe controls. A helper process holds
  the SQLite lock on a fixed schedule, and the phase slips under load (46 kept
  failures since 2026-12-15).
- `adversarial67` (a 3 s raw-socket wait), `shard-move` (a 15 s control) and
  `sqlite-one-writer` SQ4 (a 20 s bound; took 36 s): fixed bounds that do not
  scale with load.
- `ticket25`: "ran with no runner", a fixed 1 s window. Inferred, not verified:
  the timed run fired while the runner was still shutting down.
- `ticket27`, `ticket27-end`, `ticket28`, `ticket30`, `ticket31`: liveness
  gates that gave no verdict or missed, at utilisation 0.49 to 0.98 on
  saturated storage.

A pass on rerun does not clear a failure.

## Expected

Every check passes alone and in the full suite. A bound is either derived
from a measurement under the conditions it runs in, or is a real limit the
implementation must meet; a check that cannot tell "slow" from "wrong" must
say "inconclusive" with its measured load, never pass or fail on timing alone.

## Plan

For each check, establish whether the bound is a property of Shem (then a miss
is a Shem bug to fix) or of the test harness (then derive it from measurement,
or make the check load-independent). No bound is raised to hide a race. Each
change keeps its mutant.

## Done when

- Each listed check's cause is named and fixed, each with its mutant still
  caught.
- The Cluster suite passes 10 full runs in a row under the standard parallel
  load, with the load recorded.
- 2026-12-17: a full `npm test` on main 89e6965b (load 9 to 12, with
  another session's Golem run) failed gates-derive GD6, sqlite-one-writer
  SQ4, ticket28's liveness, adversarial67's ADV67-1 (both statuses NaN:
  the 3 s raw-socket wait) and group-crash:fast (`the child hung` at kill
  points 0 and 1). adversarial67 and group-crash:fast passed alone at
  nice 19 (ADV67-1 and -2; 397 runs over 5 workloads), so group-crash
  joins this ticket's list of load-bound checks.
- 2026-12-17: the other three rerun alone at nice 19 on main, while
  ticket 32 built (no Golem server up): gates-derive passed (GD1 to GD7;
  GD6 0.7 σ over 239 samples) at load 23.4 before and 22.2 after;
  sqlite-one-writer passed (SQ1 to SQ6) at 22.2 and 19.6; ticket28
  passed, safety and liveness, at 19.6 and 16.3. None failed alone at any
  load, so all five failures of the full run are this ticket's: the
  full run's own width, not the machine's load average, is what breaks
  their bounds.

## Log

- 2026-12-28: listed on Cluster's known-fail list until this ticket is
  fixed, by their words only (decision 867): shard-move's control, and
  the shard-assignment, deadline and "some calls had no element" ways of
  ticket27, ticket27-end, ticket28, ticket30, ticket31 and
  audit4-end-kill. Any other failure of those files holds a verdict.
- 2026-12-30: the shard-assignment control ("the runners never held the
  shards as assigned in \d+ ms") moved off this ticket to ticket 325: a
  runner holding none of its 150 shards for over 90 s while its siblings
  hold theirs is a fault of its own, not a fixed bound under load (the
  coordinator). Listed here instead: mid-call-bound MCB1's control, "the
  control: the call had no element in 30 s (it ended undefined)", a fixed
  bound missed under a machine-wide storage stall (s314o; its bound to be
  derived under ticket 320).
- 2026-12-30: turn-one-commit TOC2 failed in s324a as a bare
  "Cause([Interrupt(2657)])": its fixed 120 s timeout fired, with a 77 s
  silence and a runner close past its 15 s deadline, while 40 unlocked
  repeat runs loaded the machine. A bare interrupt is no verdict: the
  timeout is to fail naming what it waited on and what it last saw, as
  DR-10 does, and its 120 s bound is to be derived. Not listed.
- 2026-12-30: TOC2's step (its timeout and interrupt failing in words
  naming what it waited on and what it last saw, its bound derived)
  moved to ticket 387, filed after TOC2's second bare interrupt
  (t315-land9), the coordinator.
- 2026-12-30: Cluster's `npm test` failed three times running alone (beside
  Golem servers and another session's suites), the same way on ticket 383's
  tree (`effect` 4.1.2), on 189's bump (4.2.3), and on unmodified main
  `eb3bc94c8`. The failing files were pre-read (hung), adversarial67
  ADV67-1, gates-derive GD2/GD6 (GD3 once), shard-move, ticket21, ticket25,
  ticket27, ticket27-end, ticket28, ticket30, ticket31 and sqlite-one-writer
  SQ4; on main also store-busy SB-3 and adversarial66. The checks' own
  readings on main:
  - ticket30: storage saturated, ρ 0.99, C 2.5 commits/s, Q 3115 ms;
  - ticket27-end: ρ 1.00, C 2.4 commits/s, E unbounded;
  - ticket28: missed at ρ 0.97;
  - ticket31: missed at ρ 0.94, with "Shard lock storage is unhealthy";
  - ticket27: ρ 0.69, with a storage stall.

  Kept: `~/.shem-test-failures/test-2026-12-30T18-04-21-109Z-rETRIH`
  (main). Pre-existing under load, not the bump's.
- 2026-12-31: from ticket 325 (decision 1035, the coordinator): a
  Cluster host's start follows the one busy rule, so a child runner
  whose start waits past `BUSY_TIMEOUT` (5 s, fixed) for the write lock
  under saturated storage fails to start, and the kill tests' control
  then names it (`failed: ... database is locked`). That is this
  ticket's class: whether the fixed 5 s needs revisiting under load is
  examined here. The known-fail entries for audit4-end-kill,
  t314-outbox-kill, ticket27, ticket27-end, ticket28, ticket30 and
  ticket31 moved here from ticket 325 in those words.
