---
id: 389
title: "Core: one of six processes saving to one SQLite store file at once failed with \"database is locked\""
state: open
kind: bug
area: [core, provider-sqlite]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: []
resolution: null
closed_by: null
---

## Problem

At ticket 146's landing run f146l (2026-12-30, core's `npm test` at width
28, about 11:10 EST, under the suite lock), `test/sqlite-store-shared.ts`
failed its second check:

```text
not ok - six processes saving to one store file at once all succeed
  AssertionError: every process saved
  +     'FAIL Error: database is locked'
  +     'FAIL Error: database is locked'
```

Two of the six child processes (each saving 10 entries of 400 bytes) gave
up with `database is locked`. The first check of the same file passed: "a
store's save waits for another process's write lock on its file, then
succeeds". The store sets `pragma busy_timeout = 5000`
(`src/shem/internal/launch.ts`), so a save that waits more than 5 s for the
write lock fails. Inference, not shown: under the suite's load, six writers
queued behind each other for more than 5 s.

146's change to core is only Golem's protocol 14 in
`src/shem/internal/history.ts`'s two tables, and the guide. It does not
touch the SQLite store.

Kept logs: `/Users/john/.tmp/t127/f146l-core-failures/sqlite-store-shared.log`
and the run's log `/Users/john/.tmp/t127/f146l-core-test.log`.

Likely fixed by ticket 304 (the coordinator, 2026-12-30): main's store
still busy-waits up to 5 s for the lock, and 304 replaces that with WAL
and an `Effect.sleep` retry. 304's six-process case should close this
ticket when it lands.

## Expected

Every process that saves to a shared store file succeeds, however long
another holds the write lock (ticket 57 made a save wait for it). A wait
is bounded by state, not by a fixed 5 s.

## Plan

Read the failing children's timing: how long each waited, and whether
the 5 s busy timeout was reached. If it was, the save retries or waits
on the lock past it, with a bound derived from the work queued, not a
wider constant.

## Done when

- The six-process check passes under the suite's load, and a check (with
  a mutant) shows a save that waits longer than 5 s for the lock still
  succeeds.

## Log

- 2026-12-30: filed from f146l's core `npm test`.
- 2026-12-30: linked to ticket 304, whose six-process case should close
  it when 304 lands (the coordinator). Accepted at ticket 146's landing
  by its exact words while open (146's provisional decision).
