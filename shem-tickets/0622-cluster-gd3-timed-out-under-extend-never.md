---
id: 622
title: "Cluster: GD3 timed out at its 60 s under the extend-never mutant at load 50, outside the mutant's set"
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
57, the mutant `extend-never` (GD9's span never extended while sparse)
failed GD3 as well as its set (GD9):

```text
not ok - GD3 on a file another process holds 100 ms in every 110, the
probe takes the lock in the next gap: ... Cause([Fail(TimeoutError:
Operation timed out after '1m')])
```

GD3 does not call `extendWhileSparse`, so the mutant's edit should not
reach it. GD3 passed in the same batch's controls and under the other
mutants. The check's 60 s is `Effect.timeout(body, "60 seconds")` in
`check`, a fixed bound, not one derived from GD3's own steps.

Inference, not shown: GD3 ran long under load, and 60 s is not derived
from what GD3 does. It is not known whether GD3 was progressing when
it was cut.

## To do

- From GD3's lines, show whether it was progressing at 60 s. If it
  was, derive its bound from its steps. If it was not, find the hang.

## Log

- 2027-01-02: filed by agent a823 from ticket 612's batch, before its
  rerun. Evidence: `code/shem-cluster/evidence/ticket-622/`. 612 does
  not reach GD3.
