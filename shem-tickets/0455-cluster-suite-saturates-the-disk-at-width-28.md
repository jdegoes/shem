---
id: 455
title: "Cluster: the suite at width 28 saturates the store's disk, so its gated checks give no verdict"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: [430]
resolution: null
closed_by: null
---

## Problem

In ticket 443's runs of Cluster's `npm test` at width 28 on
2026-12-31 (full443-f1 and full443-f2, load 16 to 18), the gates'
storage probe measured the disk saturated in the files that carry one:

- ticket27-end: ρ 0.99, C 4.9 commits/s, E 31.8 s a commit;
- ticket30: ρ 1.00, C 6.2 commits/s, E 54 s a commit.

With E above the lease (15 s), a runner's lease cannot be kept. By
decision 430 those runs give no verdict, and no verdict never passes.
The same files pass at width 4 on the same build. The logs are
`/Users/john/.tmp/t127/rows/full443-f1-test.log` and
`/Users/john/.tmp/t127/rows/full443-f2-test.log`.

It is not known whether the suite's own files cause the saturation, or
other packages' suites running beside it on the same disk (unverified
either way: nothing recorded what else ran).

## Expected

The Cluster suite, run as main's full run runs it, leaves the disk
below saturation, so its gated checks give verdicts.

## Plan

- Measure once, with Cluster's suite alone on the machine: the probe's
  ρ, C and E at widths 4, 8, 16 and 28.
- If the suite alone saturates the disk, the runner's Cluster width is
  the bug. Set it to the widest width the disk sustains in that
  measurement, recorded with the measurement, not tuned until the suite
  passes.
- If it saturates only beside other suites, the full run must run it
  alone: say so where the full run is defined.

## Done when

- The measurement is recorded here, and the width or the full run's
  order follows from it, with a decision.

## Log

- 2026-12-31: filed at ticket 443's close (the coordinator's ruling:
  decision 430 stands, and the saturation is its own bug). Ranked right
  after ticket 456 (the agent).
