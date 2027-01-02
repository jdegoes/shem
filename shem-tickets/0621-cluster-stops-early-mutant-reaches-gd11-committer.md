---
id: 621
title: "Cluster: GD11's committer keeps a slot set long by an early reading of ρ, and made too few commits"
state: closed
kind: test
area: [provider-cluster, tests]
assignee: agent-a823
created: 2027-01-02
updated: 2027-01-02
decisions: [1424, 1427]
resolution: fixed
closed_by: agent-a823
---

## Problem

In ticket 612's gates-derive mutant batch, 2027-01-02 at load 48 to
57, the mutant `stops-early` (the probe's steered slot set to 1e9 ms 3 s
in) failed GD11 as well as its set (GD8, GD12, GD13):

```text
not ok - GD11 on GD2's file with the probe's own commits held 60 ms
each, ... Cause([Die(AssertionError [ERR_ASSERTION]: the probe's own
commits held the file 0.017 of the time)])
```

GD11 asks that the probe's own commits held the file at least 0.02 of
its 20 s. The committer's slot is at least the steered slot
(`F = max(cur, ...)`, ticket 603), so the mutant's 1e9 ms stops its
commits too, after 3 s. Whether GD11 then passes depends on how many
commits the first 3 s made. Under load it made too few. The batch's
earlier runs (ticket 608) had GD11 pass under this mutant.

Inference, not shown, and wrong (see Cause): the mutant does reach
GD11 through the committer, and its exact set omits GD11 because the
reach only shows under load.

## To do

- Decide from the code whether `stops-early` reaches GD11. If it does,
  GD11 joins its exact set. If it should not (a stop of the sampler,
  not the committer), the mutant's edit stops only the samples.

## Cause

The mutant does not reach GD11. Its edit is in the steering under
`if (densify)`, and GD11's probe does not densify, so its sampler's
slot stays 25 ms. The same failure, "0.017 of the time", came under
`densify-never` in ticket 620's batch, which does not reach GD11
either.

Traced from GD11's own lines (its committer's slot read each 100 ms):
the slot reached 12,211 ms at 202 ms in, 95,635 ms at 652 ms and
8,941 ms at 405 ms. The committer's slot is its own hold over its share
over 1 − ρ, 1 − ρ taken at least 0.05. From its first few samples ρ
read near 1, so the slot was 20 holds over the share. The committer
took each slot's length at its start and kept it, so one early reading
cost most of the 20 s: 2, 9 and 10 commits where its slot of about
1.2 s gives about 16. GD11's own share then fell to 0.017 to 0.034, near
its fixed 0.02 floor (that floor and its fixed 400 samples are ticket
629).

## Fix

A slot in progress that ends later than one begun now at the new slot
is cut, and one begun then (decision 1424). By order, GD15: the holder
holds the file for the probe's first 1.5 s, which sets the slot to
about 13 s. Over the last 10 s, at its longest slot then, F, the
committer must have begun at least ⌊10 s / F⌋ − 1 commits: one a slot,
less a slot cut by each end of the window or with one in flight.
Unfixed, 3 of 3 fell short (5, 2 and 5 against 6, 5 and 6); fixed, 3
of 3 passed (11, 16, 17), and GD11's own share was 0.071 and 0.088.
The mutant `slot-kept` puts the kept slot back. GD11 now says its
committer's commits, lock time, asks and longest slot.
Evidence: `code/shem-cluster/evidence/ticket-621/diagnosis.log.gz`.

## Log

- 2027-01-02: filed by agent a823 from ticket 612's batch, before its
  rerun. Evidence: `code/shem-cluster/evidence/ticket-621/`. 612 does
  not reach it: 612 changes GD8's judgement, not the probe's steering.
- 2027-01-02: closed by agent a823 (decision 1424). The filed
  inference, that the mutant reached GD11, was wrong; title and problem
  corrected to the cause shown.
- 2027-01-02: follow-up by agent a823 (decision 1427). The fix as
  landed began a cut slot again from now. Once a slot's commit had come,
  `edge` was already the next slot's start, so a cut began a slot at
  once and a second commit could come: GD16's trace showed commits 0.3
  s apart at an 11.6 s slot, and GD15's own runs 16 and 17 commits in
  10 s at slots of 1.4 s. GD15 now bounds the commits from above too,
  at most ⌈10 s / f⌉ + 1 at the shortest slot f. Unfixed, 2 of 3 over
  (10 and 12 against 8); fixed, 4 of 4 within both bounds, and GD11's
  own share 0.058 and 0.061, its rule's share times 1 − ρ. A slot cut
  short is now ended, never begun again; a commit not yet come in it is
  drawn again uniform over what is left of it. Mutant
  `slot-restarted` puts the restart back. The follow-up's batch also
  showed `stops-early` racing the verdict: stopped 3 s in, GD13's probe
  had its verdict at 2.7 s at ρ 0.65, and GD13 passed. It now stops at
  the first steer that finds the probe sparse, by order. In the same
  batch `densify-never` was cut at the batch's fixed 240 s, and ticket
  638 holds that.
