---
id: 469
title: "Golem: the executor panics when an oplog read times out on the SQLite pool"
state: open
kind: bug
area: [provider-golem, tests]
assignee: null
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 392's landing check ran Golem's `deploy` part on a fresh server
(Golem 1.6.5). The server aborted with a panic:

```text
golem-worker-executor/src/services/oplog/primary/storage.rs:33:33:
Indexed storage operation 'read' failed ... after 3 attempts:
Transient storage error: pool timed out while waiting for an open
connection
```

The checks the abort cut off got no verdict.

During `deploy-check`, the server's RSS went from 6.6 GiB to 128 GiB in
about 4 minutes. Its log then shows 3,271 SQLite pool timeouts, each
about 30 s long, before the panic.

Golem's own fault: the panic is in Golem's oplog storage, and 392 does
not change the deploy part's code path. The report for John is G77 in
`~/Documents/golem-bug-reports-2026-12-16`, with the server's log, RSS
and load in `evidence/G77/`. It has not been sent.

## Plan

- Shem does not emulate around it.
- A deploy part that fails with `golem-server-aborted` on this panic is
  a known failure, named in the landing's commit message.
- If it comes back, measure the deploy part's RSS growth on its own.
  Its 128 GiB is a finding in itself (G60's limit).
- Close this ticket when a Golem release fixes G77.

## Log

- 2026-12-31: seen once, in 392's landing check; G77 written.
