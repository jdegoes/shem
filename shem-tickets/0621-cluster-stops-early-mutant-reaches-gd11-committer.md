---
id: 621
title: "Cluster: the stops-early mutant also fails GD11 under load, its committer's slot following the steered slot"
state: open
kind: test
area: [provider-cluster, tests]
assignee: null
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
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

Inference, not shown: the mutant does reach GD11 through the
committer, and its exact set omits GD11 because the reach only shows
under load.

## To do

- Decide from the code whether `stops-early` reaches GD11. If it does,
  GD11 joins its exact set. If it should not (a stop of the sampler,
  not the committer), the mutant's edit stops only the samples.

## Log

- 2027-01-02: filed by agent a823 from ticket 612's batch, before its
  rerun. Evidence: `code/shem-cluster/evidence/ticket-621/`. 612 does
  not reach it: 612 changes GD8's judgement, not the probe's steering.
