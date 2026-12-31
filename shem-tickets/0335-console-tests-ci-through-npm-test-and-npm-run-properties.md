---
id: 335
title: "Console tests: CI through npm test and npm run properties"
state: closed
kind: test
area: [console, console-web, console-tui, tests]
assignee: console-infra
created: 2026-12-30
updated: 2026-12-31
decisions: [915, 916, 932, 935, 936, 937]
resolution: fixed
closed_by: daa34e06f
---

## Problem

Every `code/` package runs by `npm test` and `npm run properties`, and its tests
start their own throwaway servers. The console package adds vitest projects,
Playwright's browsers and Bun to that (decision 916), and its tiers have to run
in the repository's CI (`code/.github/workflows/`) as well as on a developer's
machine.

## Expected

- `npm test` in `code/shem-console` runs, in order: the unit tier (#330), the
  integration tier (#331), the web system tier (#332), the TUI system tier on
  Bun (#333, by `test/system/tui/run.mjs`), parity (#334) and the acceptance
  tests that are ready (#269, #380); a tier that fails stops the run with its
  name. `npm run properties` runs the full `Story.check` and `Story.explore`
  budgets, the timing budgets (medians), Firefox and WebKit, and the other
  providers' suites, each on its own throwaway server.
- The suite takes the machine's test lock as Shem's suites do
  (`code/shem/test/lock.mjs`), and stops only the processes it started (its
  own PIDs and their descendants).
- A workflow in `code/.github/workflows/console.yml` installs Node, Bun 1.3.14
  or later and Playwright's browsers (`npx playwright install`) and runs both
  scripts, on a matrix of `macos-15` (arm64), `macos-15-intel` (x64), `ubuntu-24.04`
  (x64) and `ubuntu-24.04-arm` (arm64), #379's platforms; `code/test-all.mjs`
  includes the package.
- `code/README.md` lists the package and how to run its tests.

## Plan

- After #189 and #330 to #334; step 1 of the map's "Order to build".
- Folds in the CI part of #268 ("run in CI").
- Part of #187 (the umbrella).

## Done when

- **Unit** (`test/unit/test-scripts.test.ts`): the package's `test` and
  `properties` scripts list the tiers in the order above, and `run.mjs` lists
  every `*.frames.ts` file under `test/system/tui/`.
- **Integration** (`test/integration/test-run.test.ts`): a run with a planted
  failure in each tier in turn stops at that tier and names it; a run holds the
  test lock, and a second run waits for it; after a run killed mid-tier, no
  process it started is left (its PIDs and descendants checked).
- **System:** the workflow runs green on a clean checkout of jdegoes/shem
  (synced by `scripts/push-shem.sh`) on every runner of its matrix, and red
  with a planted failure; `code/test-all.mjs` runs the console package's `npm
  test`.

## Log

- 2026-12-30: built (decision 932).
  - Unit: `test/unit/test-scripts.test.ts` checks the scripts, the tiers'
    order, each tier's planted file, the TUI runner's list of every
    `*.frames.ts`, and that `code/test-all.mjs` runs the console.
    `test/unit/conflict-markers.test.ts` is the conflict-marker gate:
    none in the tracked tree, a planted one named by file and line, and
    the quoted prose forms quiet.
  - Integration: `test/integration/test-run.test.ts`:
    - a planted failure in each tier in turn stops the run there, names
      the tier and starts no later tier;
    - the run holds the lock, and a second run waits for it;
    - a run stopped mid-tier, in integration and in tui, leaves none of
      its PIDs or their descendants;
    - a process beside the run is left alone.
  - The workflow is `code/.github/workflows/console.yml`.

  Blocked on the system tier. It needs the workflow to run green on a
  clean checkout of jdegoes/shem on every runner of its matrix, and red
  with a planted failure. That repository is only ever synced from main
  by `scripts/push-shem.sh`, and this branch cannot run it. Once main
  holds this commit and the sync has run, the remaining steps are:
  1. dispatch the `Console` workflow there and check it is green;
  2. dispatch it again with the `plant` input naming a tier, which sets
     `SHEM_CONSOLE_PLANT`, and check it is red;
  3. close this ticket.
- 2026-12-30: the matrix's macOS labels were retired: GitHub's runner list
  (docs.github.com, Actions reference, GitHub-hosted runners, read
  2026-12-30) offers `macos-15` and `macos-15-intel`, not `macos-14` or
  `macos-13`, so a job asking for those would never start. The matrix is
  now `macos-15` (arm64), `macos-15-intel`, `ubuntu-24.04` and
  `ubuntu-24.04-arm`.
- 2026-12-30: the Console run the sync started (52826960427) has sat
  queued since about 18:11Z, with every other Actions run on jdegoes/shem,
  Pages included, during GitHub's open incident "Run start delays for
  Actions runners" (Actions: degraded performance). Still blocked; the
  steps above run once runners start.
- 2026-12-30: the first real Console run (52852606054) failed on all four
  runners, for causes found on machines slower than this Mac (decision
  935). Each is fixed at its cause, and no timeout was raised:
  - macos-15, macos-15-intel and ubuntu-24.04-arm stopped at the
    integration tier, which is ticket 396. A Play step's settle returned
    before the fixture's fetch had answered. Two tails waited a fixed
    time before their only call. On Intel, a blocking `shem` CLI run
    beside a pooled connection caused the `ECONNRESET`.
  - ubuntu-24.04 stopped at the tui tier, which is ticket 395. The pty
    helper read `ICANON` at macOS's bit, so on Linux the planted
    raw-mode crash was not named as raw mode. The console restores the
    terminal on Linux.
  - Linux runs on this machine in Docker:
    `code/shem-console/scripts/linux-test.sh test` (ubuntu:24.04, arm64).
  Local results, every run at nice 19 with its exit code checked:
  - macOS: `npm test` passed alone, and again beside a second
    integration run and a Docker run. `npm run properties` passed.
  - ubuntu:24.04 arm64 in Docker: `npm test` and `npm run properties`
    passed.

  Still blocked on the system tier: a green run and a planted red run on
  jdegoes/shem after the sync.
- 2026-12-30: the confirming run (52862922733, on main at 21a740d9a) had
  both Ubuntu runners green. Two failures were left, both fixed under
  decision 936:
  - macos-15-intel, integration: the fixture's first `post` in
    `commands.test.ts` was reset (`read ECONNRESET`) on a connection it
    had pooled before about 21 s of synchronous `shem` runs. This is
    ticket 398. The fixture no longer pools its own requests, and the
    console's client now resends a lost read once and never a write.
  - macos-15, properties: the web timing walk's p95 frame interval was
    116.6 ms, whole multiples of 16.7 ms. This is ticket 397. The budget
    is now on each frame's work, and the intervals are logged.
  Local results, every run at nice 19 with its exit code checked:
  `npm test` and `npm run properties` passed on macOS and in
  `scripts/linux-test.sh` (ubuntu:24.04, arm64), the two machines' runs
  side by side.
- 2026-12-30: run 52867631730 (d6d7ec267): `npm test` green on all
  four runners and both Linux runners fully green. Both macOS runners
  fail only the web timing walk, at about 100 ms of real frame work
  (ticket 399, open). The walk now attributes each run's long frames and
  asserts the tail stays virtualised and coalesced; the fix follows the
  next run's attribution.
- 2026-12-30: run 52871092745 (2403bf431) showed the macOS VMs' long
  frames are the VM's display, with about 3 ms of the page's work in
  each and the main thread idle. The budget is now on the page's own
  work (decision 937, ticket 399 closed); the timing lines print on
  green runs too.
- 2026-12-30: run 52873521398 (main 5c0c4b15a) was green on three runners
  and on macos-15 failed only the update-rate check: 17.7 model updates a
  second against a bound of 16.5, taken from a blank page's p95 frame
  interval (about 66 ms there), where the tail's own page drew 17 to 18
  frames a second. The bound now uses the frames that run's page drew,
  with one update a batch as before.
- 2026-12-31: run 52876664670 (main a1fbf2976) failed that bound on both
  macOS runners again (19 against 18.7, 18 against 17.6): the batches keep
  their own 50 ms clock, so a display drawing 16 to 18 frames a second sees
  slightly more updates than frames while each is still one a batch. The
  frame rate is no bound: the check is one update a batch (at most 22 a
  second), with the frames drawn logged beside it.
- 2026-12-31: the system tier holds. Console run 52878687826 on
  jdegoes/shem (synced from main daa34e06f) is green on all four runners:
  `macos-15`, `macos-15-intel`, `ubuntu-24.04` and `ubuntu-24.04-arm`,
  `npm test` and `npm run properties` both. The dispatched run 52881658892
  with `plant=unit` is red on all four, stopped at the unit tier by
  `test/unit/planted.test.ts` ("the unit tier's planted failure"). Closed.
