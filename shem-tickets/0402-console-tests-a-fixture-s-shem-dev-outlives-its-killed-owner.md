---
id: 402
title: "Console tests: a fixture's `shem dev` outlives an owner that is killed"
state: closed
kind: bug
area: [console, tests]
assignee: agent (console-191)
created: 2026-12-30
updated: 2026-12-31
decisions: [944]
resolution: fixed
closed_by: null
---

## Problem

A `shem dev` that `code/shem-console/test/fixture/shem-dev.ts` started
from the console-infra worktree ran for about 6.5 hours after the agent
that ran its test stalled: `shem dev` at PID 84997, orphaned (PPID 1),
its version `shem serve` under it, and its versions' ports file in
`/tmp/shem-dev-*`. The coordinator stopped them by hand.

The cause: nothing tied `shem dev`'s life to its owner, the test
process that spawned it. The fixture's `stop` (from a `finally` or an
`afterAll`) was the only thing that stopped it, and `stop` never runs
when the owner is killed (SIGKILL), or ends on a signal's default
action (SIGINT, SIGTERM). A version `shem serve` does stop with dev (it
is spawned with an IPC channel and stops on its `disconnect`), so the
orphan is dev, and its version with it. dev's own temporary folder
(`$TMPDIR/shem-dev-*`, the versions' ports files) sat outside the
fixture's folder, so even a dev that did stop on its own left nothing
the fixture could remove. `test/fixture/console.ts` (`shem console
--web` over the dev) had the same gap.

`test/integration/fixture-leak.test.ts`, written first, showed it: on
the old fixture, a killed worker, SIGINT or SIGTERM to the runner, and
the runner and worker killed outright each left the recorded dev and
its version running under PPID 1 (run on 2026-12-30, 6 of 6 red).

## Expected

A fixture's server dies with its owner however the owner ends, and
leaves no process and no ports file.

## Plan

- `spawnTethered` in `shem-dev.ts` starts each fixture server (dev, and
  `shem console --web`):
  - as the leader of its own process group, which `stop` kills too;
  - with `test/fixture/tether.mjs` loaded (`node --import`): every
    200 ms it checks that its parent is the one that started it and
    still runs. When not, the server stops as on SIGTERM, the fixture's
    folder is removed as it exits, and it is killed after 5 s if still
    there;
  - recorded in `$TMPDIR/shem-console-fixture-records/` (the package,
    the owner's and the server's PID and start time, its folder). The
    next start sweeps the servers this package's fixture recorded whose
    owner is gone, and only those.
- An owner that exits sends its servers' groups SIGTERM and removes
  their folders (`exit`).
- dev's `TMPDIR` is inside the fixture's folder, so removing that folder
  removes its versions' ports files too.
- A process is identified by its PID and its start time, never by name.

## Done when

- `test/integration/fixture-leak.test.ts` passes: a failed test, a
  killed worker (with and without a `shem console --web` over the dev),
  SIGINT and SIGTERM to the runner, and the runner and worker killed
  outright each leave none of the recorded processes running and no
  fixture folder; a dev stopped (SIGSTOP) so its tether cannot act is
  found and stopped by the next start's sweep.
- `npm test` in `code/shem-console` passes.

## Log

- 2026-12-30: filed and fixed together. The leak test was red on the
  old fixture (6 of 6) and green on the fix (7 of 7, the web console
  case added). Decision 944.
- 2026-12-31: the record of runs (the audit of closed console tickets): Console
  CI run 52905047948 on jdegoes/shem (f08982d, main at b74215988) passed `npm
  test` and `npm run properties` on all four runners, with this ticket in it.
