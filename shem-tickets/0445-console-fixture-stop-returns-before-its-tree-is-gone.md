---
id: 445
title: "Console: the fixture's stop returns before a SIGKILLed process is gone"
state: closed
kind: test
area: [console, tests]
assignee: console-fixture-stop
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: fixed
closed_by: null
---

## Problem

In ticket 438's repeat batch of the integration tier, at 8 files at a
time, run 8 of 10 failed one case of `test/integration/fixture.test.ts`.
The case was "a failed test still stops its server, its descendants,
and removes its folder":

```text
AssertionError: pid 55004 is left: expected true to be false
 ❯ test/integration/fixture.test.ts:42:58
```

Runs 1 to 7 and run 9 passed. The case took 6.3 s.

Inference, not verified: `stopTree` (`test/fixture/shem-dev.ts`) sends
SIGTERM and waits up to 5 s. It then sends SIGKILL to what is left and
returns without waiting for those processes to die. A process just
killed, or a zombie not yet reaped, still answers `kill(pid, 0)`. Under
load, dev's shutdown takes more than 5 s, so the SIGKILL path runs and
the test looks before the tree is gone. A zombie that is a direct child
of the test process stays until that process reaps it, so waiting alone
would not clear it.

## Expected

When a fixture's `stop` resolves, no process of its tree runs, at any
load. If one is still running past a bound, `stop` fails and names
its PIDs.

## Plan

- Make it fail first: a planted server that ignores SIGTERM, so the
  SIGKILL path runs, checked right after `stop` resolves.
- After SIGKILL, wait (bounded) until no PID of the tree is alive, and
  await the direct child's `exit` so that it is reaped. Fail with the
  PIDs left.
- Decision 1126's scope (the change is test-only): the fixture's own
  tests, the integration and web files that use `stopTree`, and unit.

## Done when

- The planted server fails the check before the fix and passes after
  it.
- The fixture's tests and the files that use `stopTree` pass, and unit
  passes.

## Log

- 2026-12-31: filed by ticket 438's agent from its integration repeat
  batch (run 8 of 10, 8 files at a time). The lead assigned the number.
- 2026-12-31: taken by console-fixture-stop from main d2e60b52c.
- 2026-12-31: failed first. `test/fixture/term-ignorer.mjs` is a
  server that, with a child of its own, ignores SIGTERM. The new case
  in `fixture.test.ts` stops it with `spawnTethered`'s `stop` and
  checks both PIDs at once. Before the fix: `pid 94743 is left once
  stop resolved` (exit 1).
- 2026-12-31: the fix. After the SIGKILL, `stopTree` awaits the
  child's `exit`, so node reaps it and no zombie is left, then waits up
  to 5 s (`killMs`) for the rest of the tree. It fails, naming the PIDs,
  if any process is still running. With the fix, `fixture.test.ts`
  passed 5 of 5, tsc exited 0 and the unit tier passed.
- 2026-12-31: tiers. The change touches the fixture, which every tier
  starts, so `--changed` chose unit, integration, web, tui and parity.
  That run was `node test/run.mjs --changed origin/main` on c4843b908,
  with main 11ef92207 merged, on the machine's lock. All passed:
  integration in 408 s, web in 636 s, tui in 88 s and parity in 34 s
  (exit 0). Every properties tier extends one of those, so decision
  1126 needs properties too: `--properties --changed 11ef92207`. It
  passed every tier chosen (exit 0): unit (full budgets) in 1 s, web
  timing in 25 s, Firefox in 977 s, WebKit in 954 s, tui timing in
  24 s, integration (full) in 312 s and web on Cluster in 33 s. The
  golem actor detail was skipped, since vitest relates nothing in it to
  the change. Closed.
