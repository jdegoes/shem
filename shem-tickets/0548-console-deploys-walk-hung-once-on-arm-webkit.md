---
id: 548
title: "Console tests: deploys.walk hung past 120 s once on the ARM WebKit tier"
state: open
kind: test
area: [console, tests, ci]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

On jdegoes/shem, run 53176609175 (938d2ec) failed
`properties (ubuntu-24.04-arm)` in its web on WebKit tier:

```text
FAIL web test/system/web/deploys.walk.ts > Deploys, keyboard only, on
SQLite > no deployments by the palette and by the sidebar; SQLite's
rollback note; no rollback; every request a GET
TestTimeoutError: Test timed out in 120000ms.
```

The same test passed in that job's Firefox tier in 13 s. In the last
green properties jobs (run 53169164258, 7c2c76a) it took 12 to 14 s on
WebKit and 15 to 19 s on Firefox, on every runner. The console code did
not change between 7c2c76a and 938d2ec: `git diff ecc5ed55c..11942cd --
code/shem-console` is empty. So this is not a slow runner (9 times its
usual time) and not a regression. Something in the walk waited and
never returned, once.

The log names no step. The walk's waits (`waitFor`, `quiet`, the
keypress loop) carry no timeouts of their own below the test's 120 s,
so a stuck wait shows only as the test's timeout.

Inference, not verified: one wait in the walk met a state it never
leaves on WebKit, such as the Escape back to the Actors list or the
sidebar entry's focus, and waited for it until the test timed out.

## Expected

A stuck step fails at that step, with its name and the page's state,
well inside the test's limit. Whatever it waited on either happens every
time or is a bug filed with its repro.

## Plan

- First, give each wait in deploys.walk.ts its own timeout, well under
  120 s, with a message naming the step. Check the shared walk helpers
  (`quiet`, `region`, `walk.press`) for waits with no bound, and bound
  them the same way. This pays off on every runner, so it comes first.
- The hang was on `ubuntu-24.04-arm`, under Playwright's Linux WebKit
  build, not the macOS build this machine runs, so a local repeat may
  never reproduce it. Repeat the file's web on WebKit tier in an arm64
  Linux container with Playwright's WebKit, under the test lock, the
  way ticket 436 ran a Golem server under Docker. Go until it either
  fails, naming its step, or passes 50 times. On a failure, fix it
  fail-first.
- If Docker is unavailable, the bounded waits and the next CI runs are
  the evidence, and this ticket's Log says so.
- If it never fails in the container, land the bounded waits so that
  the next CI failure names its step. Keep the ticket open until a CI
  run names the step or 10 green ARM properties runs have passed.

## Done when

- Every wait in the walk has a bound and a step name, and a planted
  stuck wait fails the walk at its step, naming it.
- The container repeat batch's counts (or why there was none) are in
  this Log, with a fix landed if one failed.
- The web tiers pass through the runner.

## Log

- 2027-01-01: filed by the console lead from run 53176609175's
  `properties (ubuntu-24.04-arm)` job log. deploys.walk.ts times in the
  properties jobs, one gh query per job:

  | Run | Sync | Runner | Firefox | WebKit |
  | --- | --- | --- | --- | --- |
  | 53169164258 | 7c2c76a | ubuntu-24.04-arm | 19.4 s | 13.8 s |
  | 53169164258 | 7c2c76a | macos-15 | 15.4 s | 12.2 s |
  | 53169164258 | 7c2c76a | ubuntu-24.04 | 17.9 s | 13.4 s |
  | 53176609175 | 938d2ec | ubuntu-24.04-arm | 13.1 s | 122.2 s, failed |

- 2027-01-01: the coordinator added the arm64 Linux container repeat,
  since the hang was under Linux WebKit. Docker is on this machine
  (aarch64).
