---
id: 579
title: "Golem: deploy-signal-during-deploy exited 3833 ms after SIGTERM, over its fixed 3 s bound, under load"
state: open
kind: bug
area: [provider-golem, tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

In ticket 489's take el2 (2027-01-01, the deploy part's control at
b81b4d393, under the suite lock, load average 15 to 36, mean 23),
`scripts/deploy-check.mjs` failed deploy-signal-during-deploy: "it
exited 3833 ms after SIGTERM, over 3000 ms", on the path where the
deployment was not loaded (the test's proxy refused `GET
components/.../revisions/5` with 500) and the script switched back
after it, 6 ms after the deployment. The other signal checks passed
in the same run (816 ms, 1232 ms, 2116 ms).

`STOPPED` (3 s) is a fixed wall-clock bound, measured on 2026-12-12
at 11 ms to 39 ms for unheld exits and 1,554 ms for an exit held
1.5 s by the proxy. Under load a bound in wall time judges the
machine, not the script (decision 1089's rule: a wait is judged by
progress).

Log: `t126-logs/t489/el2/control-deploy-end-unwritten-on-rpc-failure.out`,
line 9242.

## Expected

The check judges the script's exit by what it is waiting on (the REST
calls already sent and their answers, then the switch and the
loaders' deletes), not by a fixed 3 s, so it fails when the script
goes on after its last call is answered and passes when only the
machine is slow.

## Plan

- Read where the 3833 ms went: the calls the script made after the
  signal and their answer times, from its trace and the proxy's.
- Judge the exit from the last answered call (as
  deploy-signal-loader-made already does from a creation's answer),
  with a bound on the script's own work after it, under the hang
  guard.
- Fail-first: a mutant that sleeps after the last call fails it; the
  check passes under load.

## Done when

- deploy-signal-during-deploy judges the exit by progress, its mutant
  caught, checked live.

## Log

- 2027-01-01: filed from ticket 489's take el2 (the deploy part's
  control failed, so that take gave no verdict for the element
  mutant).
