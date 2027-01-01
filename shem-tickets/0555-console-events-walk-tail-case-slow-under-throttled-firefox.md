---
id: 555
title: "Console tests: events.walk's tail case passes 120 s on throttled Firefox; waits of about 20 s under the firehose"
state: open
kind: test
area: [console, tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 548 measured the web walks' step times on Firefox at background
priority (`taskpolicy -c background nice -n 18 node test/run.mjs
--repeat "web on Firefox" 1`, PID 88125). The tier exited 1 in 1263 s:
29 files passed and one failed.

```text
events.walk.ts > the tail at its cap, the rate, pause and resume, and a
filter
TestTimeoutError: Test timed out in 120000ms.
```

None of 548's step bounds fired: no step waited past its 30 s bound.
The case was slow, not stuck.

The same run's step times show two outliers, about 17 times their p99:

| Step | Count | Median | p99 | Max |
| --- | --- | --- | --- | --- |
| dead-control probe | 2601 | 1018 ms | 1991 ms | 19941 ms |
| quiet | 2620 | 449 ms | 1171 ms | 19442 ms |

Inference, not verified: both maxima come from events.walk, where the
500-a-second event firehose keeps the page busy, so `quiet` and the
dead-control probes wait far longer there than on any other screen. The
times file did not yet name each step's test file.

On the Intel runner, about 3 to 5 times slower than background
priority here, this case would pass its 120 s limit. A 20 s wait there
would also reach 548's 60 s step bounds.

## Expected

events.walk's tail case finishes well inside its limit on the slowest
runner, and no single wait in it takes more than a few seconds on this
machine at background priority.

## Plan

- Record the test file with each step time (548 adds
  `expect.getState().testPath` to the record), and confirm that the
  20 s waits are events.walk's.
- Find what keeps the page from going quiet under the firehose: the
  busy region, the stream, or the probe's fresh page load. Make the walk
  wait on what the case checks, such as pausing the tail before the
  checks that need a still page, not on a page-wide quiet that the
  firehose never gives.
- Keep every check in the case. A planted twin must still fail.

## Done when

- The case's time at background priority on Firefox is in this Log,
  before and after, and its slowest step is under a tenth of 548's
  bound.
- The case's planted twin still fails.
- The web tiers pass through the runner, then Firefox under
  properties.

## Log

- 2027-01-01: filed by the console lead from ticket 548's throttled
  Firefox measurement. It is kept apart from ticket 549's after-key
  `state()` cost, because the cause looks specific to the firehose.
  549's fix may still shorten it.
