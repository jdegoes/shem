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

- Read the Intel properties job's tier times in the first run that
  finishes at or after 82f5881 (438). If it finishes well inside 150
  minutes, record the times here and close this ticket.
- If it does not, split the job (for example Firefox and WebKit as
  jobs of their own, each with its own timeout), or raise the
  workers for that runner. Either is a decision; log it.

## Done when

- One run at or after 82f5881 with the Intel properties job green, its
  tier times in this Log, and the margin to the timeout stated.
- If the workflow changes, two green runs after the change.

## Log

- 2027-01-01: filed by the console lead from run 53140151626's job log
  (job 164561417959), which the CI watch had mislabelled as superseded.
  The watch now marks a cancelled job whose steps had run as red.
