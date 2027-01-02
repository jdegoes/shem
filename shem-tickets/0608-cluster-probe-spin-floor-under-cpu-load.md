---
id: 608
title: "Cluster: under CPU load the gates' sampler's spin sets its floor, and GD8 can still give no verdict"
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

Ticket 603 takes the probe's commits off its samples: the samples are
pure asks in a process of their own, and the probe's own holds no
longer set their shortest slot. Under CPU load (64 busy processes),
GD8 gave a verdict in 5 of 6 runs of 603's probe, against 0 of 3 of
main's, whose floors, its own holds over its share, stood at 476 to
643 ms.

The sixth run gave no verdict by GD8's own rule (decision 1170): 174
effective samples of the 251 a verdict needed at ρ 0.82, its floors
125 to 316 ms (median 316 ms). That floor is now the sampler's spin
over its share, `EARLY / PROBE_SHARE`. Each sample's timer is set
`EARLY` ms early, from the latest of the last 100 firings' lateness,
and the sampler spins the rest. Under that load the timers fired up to
about 30 ms late, so each sample spun about 30 ms and the slot could
not go below about 300 ms. The probe keeps its CPU cost within its
share, as it should, and the share then leaves too few samples in
GD8's 55 s.

Not yet known: whether a margin taken from the latest lateness is what
the spin needs, or whether a high quantile, or a sample whose timer
fired late counted as not known (as it already is, past 0.05 ms)
without spinning for it, keeps the samples uniform (GD6) at a lower
cost.

Log: `code/shem-cluster/evidence/ticket-608/gd8-no-verdict-spin-floor.log.gz`
(GD8's lines from 603's runs under CPU load, cut at 380 characters).

## To do

- Measure the sampler's spin and timers' lateness under CPU load, with
  GD6's uniformity beside it.
- Find a margin, or a way of taking late samples, whose cost leaves
  GD8 a verdict under CPU load, with GD6 still passing.
- Acceptance: GD8 gives a verdict under CPU load (64 busy processes)
  in repeated runs.

## Log

- 2027-01-02: filed by agent a823 from ticket 603's acceptance runs,
  as the coordinator directed: 603 cured the floor its own holds set,
  not this one.
