---
id: 444
title: "Console CI: the Intel job times out in properties, so no run can be green on all four runners"
state: closed
kind: ci
area: [console, ci]
assignee: console lead
created: 2026-12-31
updated: 2026-12-31
decisions: [1022, 1023]
resolution: fixed
closed_by: null
---

## Problem

In CI run 52975614113 (jdegoes/shem 325d14e), the macos-15-intel job
started at 13:49:50 and was killed at 15:20:11 by console.yml's
`timeout-minutes: 90`. Its `npm test` step passed. In `npm run
properties`, "web on Firefox" took 2168 s, about 36 min, against about
10 min locally and less on the Linux runners. The job then hit the
limit 8 min into "web on WebKit".

Each run times out there the same way, so no run can be green on all
four runners. That blocks tickets 418, 435 and 441, which all wait on
such a run. The coordinator found it. The lead's watch had read the
job's `cancelled` as no verdict.

## Expected

Each runner gives a verdict for both scripts. A slow `properties` run
neither kills nor hides `npm test`'s verdict, and the Intel runner's
`properties` finishes within its limit.

## Plan

Decision 1023:

- `npm test` and `npm run properties` become jobs of their own: a
  `suite` axis on the matrix, each script's steps gated on it.
- The Intel `properties` job gets 150 min; every other job keeps 90.
- `npm test` jobs install Chromium only.

The lead's CI watch now reads a cancelled job as red unless a newer run
superseded its run.

## Done when

- **Unit** (`test/unit/test-scripts.test.ts`): the workflow has the
  `suite` axis, the expression timeout and one 150-min include, for
  `macos-15-intel` `properties` only. Each script, and properties'
  dependencies, run in their own job. The case fails on main's
  workflow (9f3942d6c).
- **CI**: a Console run with all eight jobs green, the Intel
  `properties` job within 150 min. Its run id goes in the Log.

## Log

- 2026-12-31: filed by the console's lead from the coordinator's read
  of run 52975614113. The new unit case failed on main's workflow (1 of
  10) and passes after the change (10 of 10).
- 2026-12-31: renumbered from 443 to 444. The other session filed its
  own ticket 443 on main first, and by decision 917 a number is reserved
  only by its file on main.
- 2026-12-31: closed on Console CI run 53018316841 (jdegoes/shem at 061bd50,
  after this ticket's fix reached 9ac501a): green on all eight jobs, test and
  properties on ubuntu-24.04, ubuntu-24.04-arm, macos-15 and macos-15-intel.
  properties on macos-15-intel finished within its 150-minute timeout.
