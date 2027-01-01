---
id: 548
title: "Console tests: deploys.walk hung past 120 s once on the ARM WebKit tier"
state: open
kind: test
area: [console, tests, ci]
assignee: console-deploys-walk-548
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
- 2027-01-01: every wait is a named, bounded step (branch
  console-deploys-walk-548, decision 1265).
  - `test/system/web/walk.ts` has `step(name, run, page, ms)`. Past
    its bound, a step fails as "`step`: still waiting after N s; page
    `url`: busy regions [...], fetches n, streams opening n, focus
    ...". The page's state read is bounded at 2 s too. A step that
    fails inside says which step it was in, and nested steps read
    outer to inner.
  - Bounded: `quiet`, `settle`, a press's key, settle and axe, each
    dead-control probe, and the load's "console drawn". A step made
    of steps (the load, a press, a state read with its probes) is
    named but bounded only by its parts (`ms` 0), since it may run
    many probes in a row.
  - Every wait in `deploys.walk.ts` is a named step.
  - Planted: a case adds a busy region that never clears. The walk
    fails with "the planted step: quiet (section): still waiting
    after 2 s; page http://...: busy regions [planted]" in under
    10 s.
- 2027-01-01: the container repeat, under the machine's test lock. It
  ran `deploys.walk.ts` on Playwright 1.66.1's Linux WebKit in the
  shem-console-linux image (ubuntu:24.04, aarch64, 12 cores) and
  passed 50 of 50, at 15 to 18 s a run. It never hung.
  `evidence/ticket-548/container-repeat.txt`, `container-repeat.sh`
  and `container-runs.log.gz`.
  - The container had 12 cores, while GitHub's ubuntu-24.04-arm
    runner has 4. So a clean 50 here does not rule out a race that
    shows only with fewer cores. At the lead's ruling, it is not
    rerun with `--cpus=4`: the bounded waits name the step if it
    recurs on CI.
  - The repeat recorded no step times. It copied the tree before the
    timing log was added, and its environment was fixed at launch.
- 2027-01-01: the bounds, measured at background priority
  (`taskpolicy -c background nice -n 18`), each bounded step's time
  logged with `SHEM_CONSOLE_STEP_TIMES`. The Chromium run (pid 40070)
  passed its web tier. It meant to be `--tiers web`, but the branch's
  base (0d8482c9d) predated ticket 510, so the flag was ignored and
  it ran every plain tier. That was harmless, and the rebase fixes
  it. The Firefox web tier (pid 88125, `--repeat "web on Firefox"
  1`) failed one case, `events.walk.ts`'s first, at its 120 s test
  timeout with no step bound reached: slow, not stuck. That is
  ticket 555. The slowest time per step, in ms:

  | Step | Chromium | Firefox | Bound |
  | --- | --- | --- | --- |
  | dead-control probe | 2168 | 19941 | 60 s |
  | quiet | 1778 | 19442 | 60 s |
  | axe | 1102 | 3613 | 60 s |
  | the console drawn | 827 | 2941 | 60 s |
  | settle | 659 | 1249 | 30 s |
  | the key | 122 | 515 | 30 s |

  - The rule, the lead's, replacing the 20× on normal-speed times: a
    bound is 20× the step's slowest time at background priority, and
    at most 60 s, half the walks' 120 s limit. Background priority is
    about 4× slower than normal here: 549's dialog-frame case took
    32 s normally and 128 s so. The Intel runner is 10 to 20× slower
    than normal, so about 3 to 5× a throttled time. 20× the throttled
    slowest then leaves 4 to 7× of margin on Intel.
  - The probe's and quiet's slowest, about 20 s on Firefox, do not
    fit 20× under 60 s. That is on purpose. A step bound at half the
    test limit names the step before the test's own timeout, and
    those outliers are a cost bug, tracked in 549 and 555, not a
    reason to widen the bound. Their p99s (1991 and 1171 ms) fit at
    about 30× and 50×.
  - axe's bound is 17× its slowest, not 20×, at the lead's ruling.
  - A few walks' tests and hooks have a 60 s limit. There, a 60 s
    wait bound fires with the test's own timeout, and names the step
    only if it wins that race.
  - `evidence/ticket-548/step-times-*-throttled.*` and
    `throttled-*.runner.txt`.
- 2027-01-01: after the rebase onto main 671293d74 (549 part 2a,
  f5ccc8b0f), each run its own step under the lock, with the step
  times on and each record naming its file:
  - `--tiers web` passed (pid 14872, exit 0), web 157 s.
  - `--properties --tiers "web on Firefox,web on WebKit"` passed
    (pid 55395, exit 0), Firefox 248 s and WebKit 218 s.

  WebKit's times, unthrottled on macOS, share one file with
  Firefox's, and a record names no browser. So the column below is
  the two browsers' maximum, an upper bound on WebKit's. 20× it fits
  every bound:

  | Step | Firefox or WebKit, normal | 20× | Bound | Slowest's file |
  | --- | --- | --- | --- | --- |
  | dead-control probe | 1475 ms | 29.5 s | 60 s | walk.walk.ts |
  | quiet | 974 ms | 19.5 s | 60 s | walk.walk.ts |
  | axe | 735 ms | 14.7 s | 60 s | events-shop.walk.ts |
  | the console drawn | 798 ms | 16.0 s | 60 s | walk.walk.ts |
  | settle | 393 ms | 7.9 s | 30 s | actors-list.walk.ts |
  | the key | 108 ms | 2.2 s | 30 s | table-heads-shop.walk.ts |

  At normal speed, Chromium's slowest probe, quiet and console drawn
  come from walk.walk.ts too (1431, 999 and 793 ms). The throttled
  ~20 s probe and quiet maxima were measured before the records named
  a file, so their files are unknown. That events.walk.ts holds them
  is still a guess, for 555.
  `evidence/ticket-548/step-times-*-final.*` and `final-*.runner.txt`.
- 2027-01-01: lands open, by its Plan, with the bounded waits. It stays
  open until a CI run names the stuck step, or 10 green ARM properties
  runs have passed.
