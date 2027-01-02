---
id: 584
title: "Cluster's FW1: a runner's first renewal after a frozen writer renewed 1 of its 150 locks"
state: open
kind: bug
area: [shem-cluster, tests]
assignee: null
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

`code/shem-cluster/test/frozen-writer.ts` (FW1) stops a holder process
while it holds the SQLite file's write lock, then lets the lock go.
Since ticket 457's fix (234a129d9), FW1 claims that each runner's first
commit renewing any of its locks after the release renews all of them
in one commit, within the lease.

In ticket 522's Cluster `npm test` (step 14,
`frozen-writer-mutants.mjs`, about 20:08 on 2027-01-01, load about 40),
the batch's unmutated control failed that claim:

```text
localhost:34700's first refresh after the holder let the lock go
renewed only 1 of its 150 locks (not: default:2, default:3, default:7,
default:8, default:9)
```

The other runner's log (`c.log`) shows its storage read loop failing
repeatedly with `LockTimeoutError: database is locked` while the file
was frozen. `holder.log` reads "holding" and then "released". No
lapse, lost write or doubled write was reported before the assertion.

The Cluster suite's other controls at the time were failing on load
too: lock-ops LO7, and self-retake's SR1, which is ticket 582. Of the
batch's earlier kept runs on 2027-01-01, the seven others all passed
their control, for example `cluster-frozen-writer-mutants-98198` at
21:17.

## Unverified

- Either a runner renews its locks in more than one commit after a
  freeze, which would be a liveness fault if the rest lapse, or FW1
  counts as a "refresh" a commit that is not the refresh. One
  candidate is a single shard's acquisition by the acquisition loop,
  which writes `acquired_at` for that one lock. Neither has been
  read in the code.
- The kept output does not say whether the other 149 locks were
  renewed later, within the lease.

## Evidence

In `code/shem-cluster/evidence/ticket-584/`:

- `control-FW1.out.gz`: the control's stdout and stderr, from the
  batch's log folder (`cluster-frozen-writer-mutants-32751`).
- `c.log.gz` and `holder.log`: the child runner's and the holder's
  logs, from the kept folder `shem-cluster-frozen-writer-azhVCC`.
- `suite-step14.txt.gz`: the suite's step 14 lines.

## Log

- 2027-01-01: filed by agent-a19f, from 522's Cluster suite, as the
  coordinator directed. 522's change (core's `implement.ts` handler
  path) does not reach lease renewal. 522 runs the batch alone once.
