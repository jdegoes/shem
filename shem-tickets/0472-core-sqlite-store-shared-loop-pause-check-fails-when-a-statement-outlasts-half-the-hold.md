---
id: 472
title: "Core: sqlite-store-shared's event-loop check fails under load when one statement outlasts half the lock's hold"
state: open
kind: test
area: [core, provider-sqlite, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

`test/sqlite-store-shared.ts`'s check "while another process holds the
write lock, saves and loads go on and the event loop never waits on
it" takes the loop's longest pause while the lock is held and requires
it to be shorter than a wait for the lock inside SQLite, at least
`HOLD / 2` (500 ms). Under load, one statement alone can take longer
than that, and the check then fails with no wait for the lock in it.

Ticket 405's landing run (2026-12-31, core's npm test on main
8a103010a, load about 20 on 32 cores) failed it inside the mutant
batch `sqlite-store-shared-mutants.mjs`: under the mutant
`stale-wal-taken`, which does not touch that path, the check failed
outside the mutant's exact set:

> the event loop's longest pause while the lock was held, 504.9 ms, is
> shorter than a wait for the lock in SQLite, at least 500 ms
> (uncontended 508.0 ms, its longest statement 506.5 ms; the lock held
> 1000 ms)

The uncontended phase's own longest statement, 506.5 ms, was already
past the bound, so the pause measured the machine's load, not a wait
for the lock. The control and the other mutants passed in the same
batch.

## Expected

The check tells a wait for the lock from a slow statement: a pause no
longer than the run's own longest statement is not a wait, whatever
the machine's load. The bound is derived from what the run measured,
never padded.

## Evidence

`/Users/john/.tmp/agent-a823-logs/t425/evidence-sss/` (outside the
repository): the mutant's output (`stale-wal-taken.out`) and the
control's (`control-loop.out`), from
`/Users/john/.tmp/sqlite-store-shared-mutants-77898`.

## Log

- 2026-12-31: filed from ticket 405's landing run (agent a823). Not
  reached by 405, which changes no core source; named in its commit.
  Related: ticket 304.
