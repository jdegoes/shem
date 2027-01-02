---
id: 614
title: "Cluster: GD9 allows its stand-in's extension a fixed 210 ms past its cap, and under load it ran 233 ms past"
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

GD9 in `code/shem-cluster/test/gates-derive.ts` checks
`extendWhileSparse` with a stand-in gauge, never a probe. Its rounds
each sleep 10 ms, and a gauge that never gives a verdict must stop at
its cap: `took >= cap && took < cap + 10 + 200`. The 200 ms is fixed,
not derived.

In ticket 608's gates-derive mutant batch, 2027-01-02, GD9's control
failed unmutated: "a probe never giving a verdict ran 544 ms, its cap
311 ms (27 rounds)". 27 rounds of 10 ms took 544 ms, so each round's
sleep ran about 20 ms under the machine's load. The cap is checked
before each round, so the last round began before 311 ms and the run
ended 233 ms past it. 608's change does not reach GD9.

Log: the control's output, `control-gatesDerive9.out`, copied to
`code/shem-cluster/evidence/ticket-614/gd9-control.log.gz`.

## To do

- Derive GD9's allowance from what the run measured, for example the
  longest round it timed, not a fixed 200 ms, with a mutant that
  overruns its cap by more than that still failing.

## Log

- 2027-01-02: filed by agent a823 from ticket 608's mutant batch.
