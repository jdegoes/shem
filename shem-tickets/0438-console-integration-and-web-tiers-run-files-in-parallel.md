---
id: 438
title: "Console: the integration and web tiers run their files one at a time"
state: closed
kind: test
area: [console, tests]
assignee: console-file-parallel
created: 2026-12-31
updated: 2027-01-01
decisions: [1126, 1162]
resolution: fixed
closed_by: null
---

## Problem

`code/shem-console/vitest.config.ts` sets `fileParallelism: false` on
the integration, web, parity, golem and acceptance projects. So the web
walks run one file after another (400 s under `npm test`, and 614 s on
Firefox and 543 s on WebKit under properties), and so does integration
(254 s). This is on a machine with many cores and 128 GiB. Nothing
records why each project is serial. It may be shared ports, a shared
`shem dev` or fixture, or timing budgets measured under load.
Unverified.

## Expected

Each tier runs its files in parallel where they share nothing. Files
that do share something are named, with the reason, and run apart. The
timing tiers stay serial, since their budgets assume an idle machine.

## Plan

- For each project, find what a file shares: ports, the throwaway
  server, the fixture, the test lock, the browser.
- Give each file its own server or port where it shares one.
- Turn on file parallelism, with a worker count chosen from
  measurement.
- Races aren't flakes: run each parallel tier 10 times with `--repeat`
  under the suite lock before turning it on. Each failure is a finding
  with its own ticket, never a retry.

## Done when

- The integration and web tiers run in parallel and pass 10 of 10 under
  `--repeat`, with the logs kept in evidence.
- Each tier's time before and after is in the Log, from the runner's
  `passed in N s` lines.
- A file that must stay serial is listed, with its reason, in the
  config.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: filed by the console's lead after John's review of where
  the build's time goes (decision 1126).
- 2026-12-31: taken by console-file-parallel from main 097bde5db.
- 2026-12-31: what files share. Each file starts its own `shem dev`
  (its own folder, free port and store), its own `shem console --web`
  (its own saved-views file) and its own browser. The runner's lock is
  per run, machine-wide since decision 1169. The one shared thing was
  the fixture's records folder, which every server start sweeps for
  servers whose owner is gone. So another file's start could sweep
  `fixture-leak.test.ts`'s planted dev before its case judged it.
  That file's planted owners now record in a folder of its own
  (`$SHEM_CONSOLE_FIXTURE_RECORDS`, `sweepOrphans(records)`). Evidence:
  ticket 486's throttled batch ran 438's parallel config without this
  change, and its run 10 failed that case with "the sweep names the dev
  it stopped: expected [] to include 47691"
  (`evidence/ticket-486/load-old-run-10.log.gz`).
- 2026-12-31: before, serial, from the runner's `passed in N s` lines
  (`--repeat <tier> 1` on 097bde5db): integration 317 s, web 500 s.
  The web run failed ticket 442's race, which is now fixed.
- 2026-12-31: worker counts measured, one run each
  (`$SHEM_CONSOLE_WORKERS`): integration 69 s at 4, 39 s at 8 and 51 s
  at 12; web 172 s at 3 (ticket 442 again), 120 s at 6 and 126 s at 9.
  Chosen: 8 and 6, at most half the machine's cores (decision 1162).
- 2026-12-31: findings from the batches, each its own ticket: 442 (the
  loading walk held too few reads), 445 (the fixture's stop returned
  before its tree was gone), 486 (the Events resume case read a full
  window; open, its diagnostic landed) and 498 (ECONNRESET after a
  blocking `shem`).
- 2027-01-01: Done-when run on main 8db0ee80f, rebased, with 442 and
  445 landed. All steps ran on the machine's lock, each its own step
  with its own exit file.
  - `--repeat integration 10`: 10 of 10 (exit 0), 46 to 85 s each.
  - `--repeat web 10`: 10 of 10 (exit 0), 125 to 136 s each.
  - `npm test`: exit 0. Integration took 51 s and web 127 s, against
    317 s and 500 s serial. Tui took 101 s and parity 35 s.
  - `npm run properties`: exit 0. Firefox took 208 s and WebKit 177 s,
    against 977 s and 954 s in 445's serial run. Integration (full) took
    62 s, against 312 s. Web timing (serial) took 25 s.
  - The logs are in `evidence/ticket-438/`.
- 2027-01-01: on the squash onto main 6d26e5712, which adds tests
  that import the fixture and now run under this config (decision
  1203): `node test/run.mjs --changed origin/main` chose every tier,
  since the config changed, and passed (exit 0). Unit took 8 s,
  integration 53 s, web 131 s, tui 97 s and parity 33 s
  (`evidence/ticket-438/squash-changed.runner.txt`).
- 2027-01-01: kept serial, with the reasons in `vitest.config.ts`: web
  under `SHEM_CONSOLE_FULL` (the timing tier), parity, golem and
  acceptance. Closed.
- 2027-01-01: decision 1203's CI line, added by the console lead:
  Console run 53157837809 on jdegoes/shem 73a0268, the first green
  run at or after this ticket's sync 82f5881, all 8 jobs green.
