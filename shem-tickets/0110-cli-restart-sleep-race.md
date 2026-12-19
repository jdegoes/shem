---
id: 110
title: "Core: cli-restart RESTART2 assumes the call's turn is taken within 1 s"
state: closed
kind: bug
area: [core, cli, tests]
assignee: agent (ticket 76)
created: 2026-12-19
updated: 2026-12-19
decisions: []
resolution: "fixed: RESTART2 waits until `shem inspect` shows the call served and asleep on its timer, with a mutant; the ledger is read read-only with a busy timeout"
closed_by: 3dd0b771
---

## Problem

`code/shem/test/cli-restart.ts` RESTART2 starts `shem call nap … millis:=2500`,
then waits a fixed `await sleep(1000)` ("its turn taken: the actor asleep on
its timer") before `shem restart --crash`. Nothing checks that the turn has
been taken. On a loaded machine the crash can land before the call's turn
is recorded, so the test then sees a different outcome than the one it
asserts.

Observed on 2026-12-19: core's `npm test` at width 28 failed RESTART2 once,
on a machine at a 1-minute load of about 9 (a Golem suite was running). It
passed 3 times out of 3 alone. A pass on rerun doesn't clear it: the test
hides a race behind a sleep.

## Fix

Wait for an observable sign that the turn has been taken, not for a fixed
time. For example, the nap fixture (`test/cli-app-restart.ts`) notes its
`start` handler in the ledger (as it already notes runs and marks), and
RESTART2 waits for that note with its `waitFor` bound before the crash.
Add a mutant that crashes before the note and check that RESTART2 then
fails by name, not by a timeout.

## Log

- 2026-12-19: fixed (an agent). RESTART2 waits, within `waitFor`'s
  bound, until `shem inspect nap {"id":"b"} --json` shows the turn
  committed: the call served (`serving` holds `run`) and its timer set.
  That is what the crash must follow, so the fixture needs no note of
  its own. `--state` was no sign: it shows the actor's state
  (`{"id":"b"}`), which is there before the method's turn. Measured: the
  sign holds from about 0.6 s to 2.8 s of the 2.5 s nap. The mutant
  (RESTART2-MUTANT) waits so for an actor never called and must fail by
  name within 1 s. A second race turned up on the faster path:
  `marks()` read the ledger while the application wrote it and failed
  "database is locked" (in 1 of 5 runs). It now opens it read-only with
  a 5 s busy timeout. And `runWithChildren` (test/children.ts) printed a
  failure as `{ _id: 'Cause', ... [Error] }`, hiding its message; it
  prints `Cause.pretty` now. Passed 8 runs of 8 alone, and 8 of 8 four
  side by side (load 6.6 to 8).
