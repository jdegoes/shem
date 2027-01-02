---
id: 626
title: "Golem: on 1.6.5 the server still stops itself when its shard lease cannot be persisted in 4 s (G18), cutting a deploy part"
state: open
kind: bug
area: [provider-golem, tests]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 544's landing check ran Golem's deploy part at 248a39e10 on a
throwaway 1.6.5 server (2027-01-02, under the suite lock, with two
other packages' suites loading the same disk). `deploy-check`'s deploy
exited 0 after 956 s, and its request streams ended. Then, at
09:36:31Z, the shard manager logged "persisting the shard lease state
timed out after 4s" and stopped. The executor panicked at
`golem-worker-executor/src/services/oplog/primary/handle.rs:458:13`
("Oplog actor for ... terminated unexpectedly"), and the server exited
with SIGABRT. `golem-server-aborted` failed, and the checks it cut off
(`deploy-check`'s verdict, deploy-loads) had no verdict.

This is Golem's G18, written for 1.6.4 ("the whole server stops itself
when the disk is slow for 4 s"), seen again on 1.6.5. It is not ticket
469's panic (G77, an oplog read on a SQLite pool timeout): here the
shard manager's lease write times out and the shard manager stops
first. The recurrence and its evidence are added to G18 in
`~/Documents/golem-bug-reports-2026-12-16` (not sent). The Golem
README names the behaviour; no ticket held it.

Logs: `agent-a19-logs/r544/g-deploy.log` (lines 9222 to 9282) and
`agent-a19-logs/r544/deploy-server.log.gz`.

## Plan

- Shem does not emulate around it (no retry of a part, no wait).
- A run cut by `golem-server-aborted` on this panic gives no verdict
  for the checks it cut; it is named in that landing's commit as this
  ticket's.
- Close this ticket when a Golem release fixes G18.

## Log

- 2027-01-02: filed by agent-a19f from ticket 544's deploy part.
