---
id: 160
title: "cli-restart RESTART2: the 2.5 s call can end before restart --crash reaches it on a loaded machine (exit 0, not 3)"
state: open
kind: test
area: [core, tests]
assignee: unassigned
created: 2026-12-25
updated: 2026-12-25
decisions: []
resolution: null
closed_by: null
---

## Problem

In core's `npm test` (2026-12-25 19:47, ticket 111's landing verdict,
core tree identical to main's), RESTART2 failed with "the call in
flight: exit 3 (stderr [])", `0 !== 3`. The call (`millis:=2500`) ended
before `restart --crash`, launched after `turnTaken`'s polled `shem
inspect` calls, reached it. It passed alone 3 of 3, and in 10 earlier
logged suites (`code/shem/test/cli-restart.ts:117-121`).

## Expected

RESTART2 cuts a call that is still in flight whatever the machine's
load: the call is held until the restart has begun, not timed.

## Plan

Hold the call's work open until the restart is seen (a gate the test
opens after `restart --crash` returns), not for a fixed 2.5 s.

## Done when

RESTART2 waits on no time, and passes in two full core runs.
