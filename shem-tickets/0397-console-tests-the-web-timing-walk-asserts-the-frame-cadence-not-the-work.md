---
id: 397
title: "Console tests: the web timing walk asserts the browser's frame cadence, not the console's frame work"
state: closed
kind: bug
area: [console-web, tests]
assignee: console-ci
created: 2026-12-30
updated: 2026-12-30
decisions: [922, 936]
resolution: fixed
closed_by: d6d7ec267
---

## Problem

Console run 52862922733 on jdegoes/shem failed `npm run properties` on
macos-15. The web timing walk, `test/system/web/first-slice-timing.walk.ts`,
asserts that the median of five runs' 95th-percentile frame is under
50 ms. It measured 116.6 ms. The runs' p95 frames were 100.1, 100.1,
116.7, 116.6 and 116.6 ms, and their longest 116.7 to 133.4 ms. The tail
kept up with the stream all the while: 850 to 883 rows a second added,
of 821 to 847 sent.

The walk measured `requestAnimationFrame` intervals (decision 922). An
interval is the time between frames, not the work in one. Every number
on that runner is a whole multiple of 16.7 ms (6, 7 and 8 frames of a
60 Hz clock). That is the shape of a compositor that skips vsyncs: a
GPU-less VM's headless Chromium. It is not the shape of a long task.

On this Mac, the walk's page in Playwright's Chromium kept a 16.7 ms
interval and produced no long animation frame, at 1 000 events a second
and with the CPU slowed 1, 4, 8 and 16 times (CDP
`Emulation.setCPUThrottlingRate`). The same probe, burning 80 ms in each
frame, gave long-animation-frame entries of 80 to 86 ms. So the entries
measure the work and the intervals do not.

## Expected

The budget holds the console's work in a frame to 50 ms. The browser's
cadence is recorded, not asserted.

## Plan

- Assert on each frame's work: its long-animation-frame entry's
  duration, from the frame's first task to the end of its rendering.
  Chromium reports one for each frame of 50 ms or more, so a frame with
  none did less, and counts as under the budget.
- Check that Chromium reports such entries, and that a frame burning
  80 ms is seen as one, so the measure cannot pass for want of entries.
- Keep the intervals in the log, with a blank page's interval beside
  them as the browser's own cadence. The next CI run then shows whether
  that cadence is the VM's.

## Done when

- **System** (`first-slice-timing.walk.ts`, under `npm run properties`):
  the median of five runs' p95 frame work is under 50 ms. The log
  records the work, the long frames, the intervals and a blank page's
  interval. The work measure is checked against a frame burning 80 ms.
- `npm run properties` passes on this Mac and in
  `scripts/linux-test.sh properties`.

## Log

- 2026-12-30: filed and fixed from run 52862922733 (ticket 335). That
  the cadence is the VM's is an inference from the numbers' shape and
  from this Mac's probe. The blank page's interval in the next macos-15
  run is the evidence.
