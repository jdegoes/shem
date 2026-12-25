---
id: 150
title: "Cluster: pre-read is reported hung in the suite (silent past 204 s under disk load)"
state: closed
kind: bug
area: [provider-cluster, tests]
assignee: agent (tickets 125, 134, 33)
created: 2026-12-25
updated: 2026-12-25
decisions: [765]
resolution: fixed
closed_by: 58ea4851
---

## Problem

**Priority: high** (a hang).

`test/pre-read.ts` in code/shem-cluster was reported hung three runs in
a row of shem-cluster's `npm test` on 2026-12-24 and 12-25, once on
base (1ca44637, origin/main then): "printed nothing for 204 s (deadline
204 s)", its hang report "open handles: Immediate x1", and "CPU 0.0 s"
over about 205 s. Logs in `~/.tmp/agent-a823-logs/`: `cluster-test.log`,
`cluster-test2.log` and `cluster-base-full.log`. Ticket 105 had measured
it at 19 to 20 s alone and argued it was slow, not hung.

## Cause

It was not blocked:

- "CPU 0.0 s" is no measurement. The runner reads a file's CPU time in
  an `exit` handler (code/shem/test/hang-report.mjs), and a file killed
  with SIGKILL never runs it, so every file killed as hung reports 0.0.
- The file answered the hang report's SIGUSR2, so its event loop ran.
  The one Immediate is Effect's scheduler yielding.
- Alone, at load 12 to 15, it took 15 to 17 s, five runs out of five
  (`pr/driver.log`).
- Beside four processes each doing `F_FULLFSYNC` on 4 KB in a loop (57
  syncs a second each, as the suite's other SQLite files do), it took
  222 s, printing nothing until its end (`sync/before.out`). That is the
  suite's "hang".

Each of its 1985 table states was written twice by the test's own
connection, a statement at a time (about five autocommitted, synced
commits a state), and read by Effect Cluster's message read, a write
transaction on the provider's connection, which syncs with `fullfsync`
(decision 479). Some 10,000 syncs, each waiting behind the other files'
syncs, and no output until the end: the runner's silence deadline,
meant for stalls, measured the file's length.

## Fix

What pre-read checks is the answers of two queries over the same rows,
which no disk takes part in. So:

- its tables are in memory (`:memory:`), behind the provider client's
  one connection, and each state is written through that connection in
  one transaction;
- it prints how far it has got every 250 states, so a silence is a
  stall's;
- PR3 checks that the client's database is in memory
  (`pragma database_list`), failing "its tables are on disk";
- PR4 keeps a small file-backed case (below).

## The file path

pre-read never tested the file store: its header named only the two
queries, as Effect Cluster runs them. But on a file it did, in passing,
check one thing the memory run cannot: both reads, through the
provider's client on a WAL file, see rows that another connection
committed, as another process's would be. Moving all of it to memory
dropped that, so PR4 keeps it, small: 21 states (none, every twelfth
class alone, four pairs sharing a request), each written in one
transaction of a second connection to a file in the provider's own
WAL mode (checked), then both reads compared. It found 4 and missed
17, and takes about 0.1 s. Under the same contention as above that is
some 60 syncs, about a second at the 57 syncs a second measured.

What covers the file store itself, its WAL, synced commits, lock and
turn, is `sqlite-one-writer`, `synchronous`, `lock-ops`, `lock-turn`,
`store-busy` and `group-commit` (with its crash child), not pre-read.

It now takes 0.8 s through the runner (longest silence 0.5 s) and 2 s
beside the same four syncing processes at load 25 (`sync/after` run).
Its answers are unchanged: 1985 states, 166 found, 1819 not. Its
deadline is re-derived by the manifest's rule (three times its longest
silence alone, 0.5 s, then 1.7 times that): 3 s, which the runner
stretches by the load.

## Test and mutant

`test/pre-read-mutants.mjs`, in `npm test`: `on-disk` puts the tables on
a file again and is caught by PR3 in its own words ("its tables are on
disk"); the self-test (the same edit judged by PR1, which passes on a
file, slowly) is reported not caught, as it must be. `file-stale-state`
asks the storage made with the plain read after the second connection
has committed no rows, and is caught by PR4 in its own words ("ours [],
Effect Cluster's").
