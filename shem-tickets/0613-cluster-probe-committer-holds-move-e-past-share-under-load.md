---
id: 613
title: "Cluster: under CPU load the gates' committer's own holds moved E 12 to 29%, over the probe's 10% share"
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

Seen in ticket 608's acceptance runs, on 608's tree: GD8 and GD12 under
64 busy processes. In 4 of 9 runs the verdict said the probe's own
holds moved E by more than its share, where 603's committer slot is
meant to keep them within it:

- GD8: own holds 3.0% of the lock's time at ρ 0.90, moving E 29.3%.
- GD12: 3.8% at ρ 0.84, 24.1%; 2.9% at 0.85, 19.7%; 2.0% at 0.83,
  12.1%.

The committer's slot is `max(cur, H / (PROBE_SHARE (1 − ρ)))`
(decision 1410), read every `slot` ms, with `H` the mean of the last
32 holds and ρ the estimate then. So its holds should take at most
`PROBE_SHARE (1 − ρ)` of the lock's time, and move E at most the
share.

Not yet known: whether `H` lags holds that grow under load, whether ρ
read early was lower than the ρ the verdict reports, or whether the
steer's once-a-slot reading lets commits run at the 200 ms start for
a second. No check fails on it; the verdict only says it.

Log: `code/shem-cluster/evidence/ticket-608/runs.log.gz` on main once
608 lands (the GD8 and GD12 lines under CPU load).

## To do

- Trace the committer's slot, `H`, ρ and its holds over a loaded run.
- Keep the committer's holds within the share, by order, with a check
  that plants growing holds (the probe's `commitHold`).

## Log

- 2027-01-02: filed by agent a823 from ticket 608's runs, outside 608's
  scope (the sampler's spin).
