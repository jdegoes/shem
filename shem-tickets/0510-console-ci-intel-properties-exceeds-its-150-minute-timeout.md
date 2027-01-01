---
id: 510
title: "Console CI: the Intel runner's properties job ran past its 150-minute timeout"
state: open
kind: ci
area: [console, ci]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

On jdegoes/shem, run 53140151626 (3a93f3d) cancelled its
`properties (macos-15-intel)` job at 150 minutes, the job's
`timeout-minutes` (decision 1023). Every tier that had finished had
passed. The job had just started `integration (full)` when it was
stopped. The other seven jobs passed.

The console workflow sets `cancel-in-progress: false`, so a newer push
cannot cancel a job that has started. This cancellation was the
timeout.

The Intel runner's two browser tiers, run one file at a time, have
grown with each batch of walks:

| Run | Sync | Firefox | WebKit | Job |
| --- | --- | --- | --- | --- |
| 52975614113 | (1023) | about 36 min | hit 90 min | timed out at 90 |
| 53122538481 | db7d069 (439) | 3304 s | 2607 s | passed, about 122 min |
| 53140151626 | 3a93f3d (after 206) | 4763 s | 3414 s | timed out at 150 |

Inference, not verified: ticket 438 (main e454b387e, Shem 82f5881)
runs the web tier's files in parallel, at most half the runner's
cores. Locally that took Firefox from 977 s to 208 s. On the Intel
runner it should help too, but how much depends on its cores. No run
with 438 in it has finished yet.

## Expected

The Intel runner's properties job finishes inside its timeout with
room to spare, and its time does not grow toward the limit with each
new walk.

## Plan

- The trend decides, not one run: Firefox grew 1459 s in one span,
  with 206's and 461's walks, and each new screen adds walks.
- Record the Intel properties job's per-tier times from the next two
  runs that finish at or after 82f5881 (438).
- Close this ticket only if, in both, Firefox plus WebKit stay under
  about 60% of the 150 minutes (5400 s).
- Otherwise split the browser tiers into jobs of their own, each with
  its own timeout, before the next console feature lands. Log it as a
  decision.

## Done when

- The two runs' per-tier times are in this Log, with Firefox plus
  WebKit against the 5400 s line.
- Either both are under it, or the split has landed with two green
  runs after it.

## Log

- 2027-01-01: filed by the console lead from run 53140151626's job log
  (job 164561417959), which the CI watch had mislabelled as superseded.
  The watch now marks a cancelled job whose steps had run as red.
- 2027-01-01: plan set by the coordinator: two finished runs, a 60%
  line for the browser tiers, else split them before the next feature.
  The coordinator's count of the last 25 runs found this the only
  cancelled job whose steps had run.
- 2027-01-01: first of the two runs, added by the console lead:
  Console run 53157837809 (73a0268, after 438's 82f5881), Intel
  properties job green in 86 min (15:30 to 16:56 UTC). Tiers: build
  51 s, unit (full budgets) 129 s, web timing 30 s, web on Firefox
  2481 s, web on WebKit 1527 s, tui timing 31 s, integration (full)
  436 s, golem actor detail 0 s, web on Cluster 79 s. Firefox plus
  WebKit: 4008 s, under the 5400 s line (74% of it). The second
  finished run decides.
- 2027-01-01: the next two finished runs, added by the console lead.
  Both Intel properties jobs stopped at web on Firefox (ticket 549's
  reds), so WebKit did not run in either:

  | Run | Sync | Build | Unit | Web timing | Firefox |
  | --- | --- | --- | --- | --- | --- |
  | 53169164258 | 7c2c76a | 54 s | 156 s | 37 s | 3929 s, failed |
  | 53176609175 | 938d2ec | 139 s | 197 s | 38 s | 4044 s, failed |

  Firefox alone is 3929 and 4044 s, up from 2481 s. With the last
  WebKit time (1527 s), Firefox plus WebKit comes to 5456 and 5571 s,
  over the 5400 s line in both. Those sums are projections, since
  WebKit did not run. Firefox alone is 73% and 75% of the line. So by
  the Plan, the browser tiers are split into jobs of their own before
  the next console feature lands. How much of Firefox's growth is
  549's slow walks, and how much is new walks, is not yet known.
