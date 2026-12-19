---
id: 110
title: "Core: cli-restart RESTART2 assumes the call's turn is taken within 1 s"
state: open
kind: bug
area: [core, cli, tests]
assignee: unassigned
created: 2026-12-19
updated: 2026-12-19
decisions: []
resolution: null
closed_by: null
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
