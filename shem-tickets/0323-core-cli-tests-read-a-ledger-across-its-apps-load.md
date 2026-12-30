---
id: 323
title: "Core: the CLI tests read an application's ledger across its load, and a read then fails it"
state: closed
kind: test
area: [core, tests]
assignee: agent-a823b6689371f217e
created: 2026-12-29
updated: 2026-12-29
decisions: [878]
resolution: fixed
closed_by: agent
---

## Problem

Ticket 314's verdict s314n failed core's `test/cli.ts` in CLI12: the
spawned `shem call fn/charge --app dist/test/cli-app-sqlite.js` exited 2,
not 130, with `shem: cannot load .../cli-app-sqlite.js: database is
locked`. The application made its ledger's table as its module loaded
(`ledger.exec("CREATE TABLE IF NOT EXISTS ...")`, on a connection with no
busy timeout), while the test opened the same file every 25 ms from the
moment it spawned the application, to see the charge kept. A read at the
instant of the CREATE took SQLite's shared lock, and the CREATE, unable
to take the file for its write, failed at once: the module did not load.

`test/cli-app-restart.ts` had the same shape (its ledger's table made as
its module loaded, `test/cli-restart.ts` polling the ledger while it ran),
answered on the reader's side by a 5 s busy timeout (ticket 110), a wait
that blocks the test's event loop.

## Expected

A read of the ledger never fails the application, and neither side waits
in SQLite (a busy timeout blocks the event loop, ticket 304).

## Resolution

- `test/ledger.ts` (new) holds both sides. The application's
  (`ledgerOf`) makes its table as its Layer starts, then writes
  `<ledger>.ready`; each statement, in autocommit, is tried again after
  an `Effect.sleep` of SQLite's own busy pauses (1 to 100 ms, as ticket
  304's store) while another connection holds the file, its first pause
  noted in `<ledger>.busy`. The tests' (`ledgerRows`, `ledgerSettled`)
  read only past `<ledger>.ready`, a file looked at with no lock taken,
  on a read-only connection with no busy timeout, a refused read given as
  not yet, to be looked at again.
- `test/cli-app-sqlite.ts` and `test/cli-app-restart.ts` use `ledgerOf`;
  `test/cli.ts`'s CLI12 and `test/cli-restart.ts` read through
  `ledgerRows`, the reader's busy timeout removed.
- The check, CLI20 in `test/cli.ts`, is the reproduction: a read held on
  the ledger from before the application starts until its first write
  has waited for it, then let go. The call must answer `"charge-1"`,
  exit 0. On the code before the fix it fails every time, with s314n's
  words: `exit 2 (stderr ["shem: cannot load ...: database is locked"])`.
- No other core CLI test polls a file an application writes as it
  loads: the only other `setInterval` poll and `DatabaseSync` reads in
  `test/cli*.ts` were these two.

## Log

- 2026-12-29: filed from ticket 314's verdict s314n, its own landing at
  priority 323 ahead of 314's fresh verdict (the coordinator). The
  reproduction held a read across the load and failed as s314n did; with
  the fix, the cli file passed three times and cli-restart once through
  the suite runner.
