---
id: 399
title: "Console web: the live tail's frames take about 100 ms of work on CI's macOS VMs"
state: closed
kind: bug
area: [console-web, tests]
assignee: console-ci
created: 2026-12-30
updated: 2026-12-30
decisions: [922, 936, 937]
resolution: fixed
closed_by: null
---

## Problem

Console run 52867631730 on jdegoes/shem failed `npm run properties` on
both macOS runners, in the web timing walk only. At 1 000 events a
second, each run's 95th-percentile frame work (long-animation-frame
duration) was 101.9 to 119.2 ms on macos-15 (median 109.7) and 101.3
to 107.1 ms on macos-15-intel (median 102.0), with 28 to 30 long frames
in each 3 s run. A blank page there runs at 33.4 ms a frame. Both Linux
runners measured 0 long frames and a 16.7 ms interval. So the work on
those VMs is real (decision 936's reading of the intervals as cadence
alone was wrong), but where it goes is not yet known.

On this Mac the tail is virtualised and coalesced: at most 14 row nodes
in a viewport of 23 rows, 18 drawn updates a second (one per 50 ms
batch), and Chromium's main thread busy about 155 ms in each 3 s run
(script 32, layout 31, style 9). No frame reaches 50 ms.

## Expected

Each frame's work on the tail stays under 50 ms on every runner, and the
walk names where the time goes when it does not.

## Log

- 2026-12-30: The walk now logs, for each run, the long frames'
  median duration, blocking, scripts, rendering, and style and layout
  times; the top scripts by invoker; Chromium's main-thread counters
  (tasks, script, layout, style); the most tail row nodes at once against
  the viewport's rows; and the drawn updates a second. It asserts the
  row nodes stay within the viewport's plus two, and the updates within
  one a batch and the browser's frame rate, so a regression in either
  fails on any machine. The fix waits on CI's attribution.
- 2026-12-30: run 52871092745 (2403bf431) attributed it. On macos-15
  the long frames lasted a median 95.5 to 98.4 ms with blocking 0.0,
  scripts 0.0, rendering 1.2 to 1.8 and style and layout 1.2 to 1.7 ms;
  the main thread was busy 246 to 317 ms over each 3 s; 14 row nodes,
  about 18 updates a second; a blank page's p95 interval 99.9 ms. The
  time is the VM's display, not the page. The budget is now on the
  page's own work in each long frame and the main thread's time a frame
  (decision 937); the duration and intervals are logged beside the
  blank page's, and the lines print on green runs. Closed.
