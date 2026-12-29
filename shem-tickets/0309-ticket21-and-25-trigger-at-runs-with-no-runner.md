---
id: 309
title: "Cluster: ticket21's and ticket25's triggerAt through Http.provider runs while no runner is up"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-28
updated: 2026-12-28
decisions: [867]
resolution: null
closed_by: null
---

## Problem

In the 28 full Cluster runs kept from 2026-12-24 23:57 to 2026-12-28
19:01 (in `/Users/john/.tmp`: `t126-logs`, `t127` and
`agent-a823-logs`), ticket21 failed in 27 and ticket25 in 28. In 23 and
26 of those the words were "it ran with no runner" (1 !== 0). Once,
ticket25 failed with "after the runner's restart it did not run once
with its key". The tests schedule a function's or actor's triggerAt
through Http.provider, let the caller go, restart the runner before the
time, and assert it ran once, with its key, after the restart. The count
of runs made with no runner up was 1, not 0.

**Class:** pending the isolated run. Each file is run alone on an idle
machine, one build of main, right after ticket 143 lands (`iso1.sh`). A
file that fails alone is a real bug; one that passes alone is load.

## Expected

A triggerAt kept by the cluster runs once, at its time, on a runner,
never while no runner is up.

## Plan

Find what the test counts as a run with no runner, and whether Cluster
runs the timer during the restart; fix the provider or the test's
premise.

## Done when

- ticket21 and ticket25 pass in full runs and alone.

## Log

- 2026-12-28: filed with Cluster's converted known-fail list (decision
  867), which lists each of its ways by its words until it is fixed.
