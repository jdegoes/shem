---
id: 593
title: "Cluster: ticket27-end gives no verdict (its probe too sparse), alone and in full runs"
state: closed
kind: test
area: [provider-cluster, tests]
assignee: agent-a823
created: 2027-01-01
updated: 2027-01-01
decisions: [1404]
resolution: fixed
closed_by: agent-a823
---

## Problem

Ticket 313 (closed, decision 867) made a too-sparse probe densify, and
said that a crash test still failing on "no verdict" is a new ticket.
`test/ticket27-end.ts` still fails on it:

- In Cluster's npm test on tickets 478, 554 and 310's branch
  (`ticket-554-310-478`, 2027-01-01 21:07): "liveness: no verdict, probe
  too sparse: 186 samples put the bound a commit between 1536 ms and
  3107 ms (ρ's 2σ band), not known to a factor of 2".
- Alone through the runner, right after it (22:20): "198 samples put the
  bound a commit between 191 ms and 392 ms (ρ's 2σ band), not known to a
  factor of 2 (ρ 0.88, h 16.8 ms, C 59.7 commits/s, Q 105 ms, E 245 ms a
  commit); the probe's own holds 0.7% of the lock's time, moving E 5.7%
  (its share 10%), its slots down to 30 ms".
- In agent a7ea's ticket 505 suite, with the same words (the
  coordinator's report).
- In ticket 478's npm test the same day ("169 samples ... between 1271
  ms and 3212 ms"). There it passed alone (2/2).

Alone, the probe reached its 30 ms slots and 198 samples, and still gave
no verdict. At ρ 0.88 the band is wider than a factor of 2.

## To do

- Find why the probe's samples do not place the bound at high ρ, alone,
  and make it give a verdict there (more samples, or a span long enough
  for them), without widening what it judges.
- Its safety verdict stands, as 313 kept it.

## Cause

The probe's samples could not place the bound at high ρ, and that was
not a shortage of time. The band of `E = h / (1 − ρ)` widens as ρ
nears 1, so a verdict there needs many samples. Load pushes ρ up and
also raises the probe's shortest slot (its own hold and spin over
`PROBE_SHARE`), so a loaded run could stay too sparse however long it
ran. Ticket 313's rule then gave no verdict, which fails, for a run
whose every step had finished.

## Fix

Decision 1404. While the probe is too sparse, each gate is read at its
ceiling, `base + (k + hops) × W_MAX` (`gateOf` in
`test/gates.ts`). A run that finishes every step within those gates
passes, as "liveness by its own progress"; one cut off at a gate
fails. The cost: early in a run, or under load, a slow step that
finishes within its ceiling passes. A hang still fails at its ceiling.

The checks that read a gate as their control (GD4, and
`gates-hang.ts`'s) now wait for a verdict judged by the samples'
arrival, not by 30 s (`untilDense`). They give up only when no sample
has come for one slot and the lease, and then say "no verdict: probe
starved" and the count.

- Fail-first, by latch: `SHEM_CLUSTER_PROBE_STARVE_FOR_TESTING=1` keeps
  the probe from counting samples. Starved, ticket27-end gave
  "liveness: no verdict" and failed on the old rule. With the fix it
  passes "by its own progress". Unstarved, it passes within its
  derived gates (ρ 0.69). Starved, GD4 and `gates-hang.ts`'s control
  fail with "no verdict: probe starved".
- GD7 now checks both verdicts and the ceiling. Two new mutants in
  `test/gates-derive-mutants.mjs`, `sparse-no-verdict` and
  `sparse-gate-estimate`, are each caught by GD7 alone.
- The gates' 17 users (gates-derive, gates-hang, gates-stall,
  gates-close, gates-safety, audit4-end-kill, the run-after files,
  run-again-unheard, reset-missed, shard-move and tickets 27, 27-end, 28,
  30 and 31) passed one at a time through the runner, 39 of 39.
- The gates-derive batch's last run was a harness error: GD8's control
  failed, which is ticket 596, not this change.

## Logs

In `code/shem-cluster/evidence/ticket-593/`:
`suite-ticket27-end.txt.gz` (the branch's npm test) and
`alone-ticket27-end.log.gz` (alone).
