---
id: 445
title: "Console: the fixture's stop returns before a SIGKILLed process is gone"
state: open
kind: test
area: [console, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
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
