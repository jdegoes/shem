---
id: 638
title: "Cluster: the gates-derive batch cuts each run at a fixed 240 s, and cut densify-never, whose checks run to their deadlines"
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

In ticket 621's follow-up batch, 2027-01-02 at load 32 to 42, the
mutant `densify-never` gave no verdict:

```text
not ok - cluster gates-derive mutant densify-never: HARNESS ERROR, no
verdict: crashed or timed out: exit null, signal SIGKILL, timed out
after 240000 ms, its group killed, 240 s
```

`test/gates-derive-mutants.mjs` gives every run `timeout: 240_000`, a
fixed number. `densify-never` runs every check (its target has no
filter, so its exact set can be judged). Under it, GD8, GD12 and GD13
each run to their 55 s deadline before they judge. With the others,
among them GD11's and GD15's 20 s, the run passed 240 s. The batch's
earlier runs that day passed within it. GD15 (ticket 621) added 20 s.

Inference, not shown: the run was progressing when it was cut, since
each check prints its line as it ends.

## To do

- Judge each run by its progress, its checks' lines, not by a fixed
  time. Or derive its bound from its checks' own deadlines.

## Log

- 2027-01-02: filed by agent a823 from ticket 621's follow-up batch,
  before its rerun. Evidence:
  `code/shem-cluster/evidence/ticket-638/densify-never.log.gz`.
