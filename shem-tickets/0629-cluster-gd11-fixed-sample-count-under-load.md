---
id: 629
title: "Cluster: GD11 asks a fixed 400 samples in 20 s and a fixed 0.02 own share, and under load took 223 to 398"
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

In ticket 621's diagnosis runs, 2027-01-02 under 64 busy processes
(load 66 to 178), GD11 failed 5 of 6 on its fixed sample count:

```text
not ok - GD11 on GD2's file ... Cause([Die(AssertionError
[ERR_ASSERTION]: the probe took 247 samples in 20 s)])
```

The other runs took 223, 275, 372 and 398. GD11's probe has fixed
25 ms slots for 20 s. A sample whose timer fires too late is not
counted, and under load many are. `n >= 400` and the own share's
`mine >= 0.02` are both fixed numbers. GD11's claim is that ρ is within
4σ of the held fraction, and σ already counts the samples taken. The
two numbers give the check its power against `sample-commits`. They
are not derived from that power.

Inference, not shown: both are conditions on the check's power, and
should be derived from it (the own share against the σ the samples
give), or said by name as setup not met, not as a failure.

## To do

- Derive what GD11 needs for its power against `sample-commits` from
  its samples and σ, and judge a shortfall as such.

## Log

- 2027-01-02: filed by agent a823 from ticket 621's diagnosis runs.
  Evidence: `code/shem-cluster/evidence/ticket-629/gd11-load.log.gz`.
