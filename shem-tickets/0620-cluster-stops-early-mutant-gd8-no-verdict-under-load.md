---
id: 620
title: "Cluster: under load GD8 gives stops-early no verdict by its own rule, not a catch, so the batch has no verdict on it"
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

In ticket 608's second gates-derive mutant batch, 2027-01-02 at load 26
to 36, the mutant `stops-early` (the probe's slots set to 1e9 ms 3 s
in, so it stops sampling) came back "NO VERDICT, GD8 gave none":

```text
no verdict: by the deadline, 55086 ms, the probe had 34 effective
samples of the 798 a verdict needs at ρ 0.95, and its floors, its own
cost over its share (10%: median 81 ms, lowest 81 ms, highest 86 ms),
let it take at most 604
```

GD8 judges "no verdict" (decision 1170) when the samples its floors let
it take fall short of what a verdict needs. It does not tell a probe
that stopped from one whose floors were too high. At floors of 81 ms,
the margin's 0.9 quantile under that load over the share, the floors
allowed 604 of 798 samples, so GD8 gave stops-early no verdict. GD12
caught the same mutant in the same run, in its own words. The next
batch, at lower load, caught it exactly.

GD8's rule counts the floors a mutant that stopped sampling still
reports. The margin it froze at when sampling stopped stands for a
probe that could have gone on.

## To do

- Make GD8 tell a probe that stopped sampling (no samples for longer
  than its floor allows) from one whose floors were too high, so
  stops-early is caught whatever the load; or judge stops-early by the
  check whose words catch it at any load (GD12's), with its reason.

## Log

- 2027-01-02: filed by agent a823. Ticket 608's batch was rerun
  unchanged after this no-verdict, judged load, before any ticket held
  it; the coordinator's rule is that it is ticketed or fixed first.
