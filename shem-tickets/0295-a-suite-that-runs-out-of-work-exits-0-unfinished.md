---
id: 295
title: "A core suite left waiting on what never comes exits 0 unfinished, caught only by its manifest's count"
state: open
kind: test
area: [core, tests]
assignee: unassigned
created: 2026-12-28
updated: 2026-12-28
decisions: []
resolution: null
closed_by: null
---

## Problem

Found with ticket 143's flue F4 (the coordinator's ruling,
2026-12-28: flue's guard stays in `test/flue.ts`, and the other
suites get a ticket of their own). A suite run as
`Effect.runPromise(program).then(() => process.exit(0), ...)` whose
check waits on an Effect-internal wakeup that never comes (a
`Deferred`, a stream's take, a fiber's join, with no timer or I/O
pending) leaves Node nothing to do. Node then exits 0 with the run
unfinished and prints no failure. In core's `test/` folder, 30 suites
end with `process.exit(0)` in this way; only `flue.ts` now guards it
(`beforeExit`).

`test/run-file.mjs` still fails such a run, by its count ("4 passed,
the manifest says 12"), but it does not name the check that never
ended. Suites whose checks are each under `Effect.timeout` keep a timer
pending, so they fail by the timeout instead. Unverified: which of the
30 have a check with no timeout of its own.

## Expected

A suite that runs out of work with a check unfinished fails by that
check's name.

## Plan

Find the suites whose checks have no timeout of their own. Give each
one flue's guard, or one shared helper that the suites import.

## Done when

Each such suite fails by name when a check is left waiting, shown by a
hand break per suite, and core's `npm test` passes.
