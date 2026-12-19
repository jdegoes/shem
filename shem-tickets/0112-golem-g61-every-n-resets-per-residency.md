---
id: 112
title: "Golem: everyN snapshots count only within one residency, so pooled workers never snapshot (G61)"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-19
updated: 2026-12-19
decisions: [503, 589, 596]
resolution: null
closed_by: null
---

## Problem

A TODO for a Golem bug (decision 503): Shem builds no workaround.

Golem 1.6.4 counts `EveryNInvocation` toward a snapshot only within one
residency of the agent. The count is set to 0 each time the invocation
loop is rebuilt: on an executor restart, on a recovery, and on every
filesystem-limit update. On a busy server, the update reaches every
resident agent once a minute, after each resource-usage batch. An agent
that completes fewer than N invocations between rebuilds never writes a
`Snapshot`.

Shem's pooled workers (decision 596) have `everyN(50)` and take one call
at a time. One completed 56 runs with 9,055 oplog entries and no
snapshot; another reached oplog index 10,018. So a pooled worker's
recovery replays its whole history, and that history grows without bound.
This is what decision 589's snapshot rule was meant to prevent. It also
fails pool-worker-restart-generation (ticket 32): no snapshot follows a
worker's runs, so the check can't restore a worker from one. Timer agents
share the agent type and its `everyN(50)`, so a timer agent that takes
fewer than 50 arms a minute is affected the same way.

Reproduced on 2026-12-19 in the repro app (`EveryN`, everyN(5), four
server lives of 3 calls each): 1.6.4 wrote 0 snapshots for 13 completed
invocations, 1.6.5 wrote 2. Golem 1.6.5 fixes it (commit 9bab8aeda,
"Preserve snapshot progress on 1.6.x"). The report is G61 in the Golem
bug-report package John takes to the Golem team.

## Plan

No Shem workaround. Moving the pinned Golem to 1.6.5 fixes it, and ticket
108 stands in the way of that; both are John's call. Until then,
pool-worker-restart-generation is skipped on Golem older than 1.6.5 with
the reason "waits on G61 (ticket 112)", as checks waiting on G32 and G38
are.

## Done when

- Golem's pinned version counts everyN per agent (1.6.5 or later), and a
  pooled worker's oplog shows a `Snapshot` after every 50 runs on a busy
  server.
- pool-worker-restart-generation passes, and mutant
  worker-generation-unsnapshotted fails it, on a server.
