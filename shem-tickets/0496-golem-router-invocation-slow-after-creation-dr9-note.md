---
id: 496
title: "Golem: a router's invocation waits 40 s after its creation on a shared server (DR-9's note)"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-a823b6689371f217e
created: 2027-01-01
updated: 2027-01-01
decisions: [1089]
resolution: fixed
closed_by: decision 1089
---

## Problem

In ticket 405's os-plant run (2027-01-01, the shared part on one
server, load 7 to 20), DR-9 failed: `The operation was aborted due to
timeout`. Its note read, `POST /shem/hbnote/<dr9-...-callee>/get`,
began at 02:03:49.293 and was given up by the client at 60 s.

Ticket 467's bound, net of the check's own creations (decision 1081),
takes out the request's router creation (18.8 s, ending 02:04:09.289).
But the request then waited about 40 s more inside its router's one
invocation. The server's kept records, naming the router
`ShemHttp()[a9a4395b-e144-5575-aab1-d9d9b4d4d45b]` and then the sender
it awaited:

```text
02:04:11.018 Call to executor succeeded, duration_ms: 1239,
             op: "invoke_agent_session"
02:04:21.659 Ensuring local target worker exists: ShemInbox("pool-3-2")
02:04:26.425 golem::rpc::future-invoke-result::cancel called
02:04:27.788 DB migration: .../kv-store/kv-worker-...aaa18.db
02:04:32.050 wall_clock::now called
02:04:33.383 Ensuring local target worker exists: ShemSender("pool-2-15")
02:04:33.588 golem::rpc::wasm-rpc::invoke_and_await called
  (the sender)
02:04:37.924 Local direct agent invoke (fire-and-forget): ShemCreator()
02:04:50.317 wall_clock::now called
  (the router)
02:04:51.946 Classifying failed invocation ...
             owner_failure: Some(Lifecycle(Interrupt(...
```

- **Host calls.** The router's 84 host calls were logged a median 164 ms
  apart (p90 353 ms) from 02:04:09 to 02:04:34. The sender's were 100
  to 400 ms apart.
- **Its kv database.** It was made during the invocation (the "DB
  migration" record), and its next record came 4.3 s later.
- **The sender's trigger.** Its fire-and-forget invoke of the creator
  was followed by nothing from it for 12.4 s (compare G20).
- **Shem's own wait.** The 4 s wait on the inbox (`wait-for`, then
  `cancel`) is Shem's: the router probing its pool inbox within its
  own bound.

The rest of the time is inside Golem, or the agents' code descheduled
between host calls: the log does not tell the two apart. Either way it
is unexplained, and it is G78's third observation
(`~/Documents/golem-bug-reports-2026-12-16`, not sent), with these
records in `evidence/G78/one-router-request-host-calls.txt`.

Evidence: `/Users/john/.tmp/agent-a823-logs/t405/golem/os-plant.log`
and its server log `os-plant-server-shared.log.gz` beside it; the
traces in `/Users/john/.tmp/agent-a823-logs/t467/dr9-trace.txt` and
`dr9-sender.txt`.

## Plan

The coordinator's ruling: extend decision 1081's bound from the own
agents' creation to the own agents' progress, in
`scripts/creations.mjs`.

- **Progress.** Any record of an own agent in the server's log counts:
  a host call, an invoke, its kv database made, its creation. The
  wait's bound runs from the last such record, not from the wait's
  start. A router moving a call along every 164 ms is progressing. One
  that logs nothing for the bound is stalled, and fails.
- **Own agents only, as in 1081.** Own agents are the request's router
  (by its path and query, then by the agent id its `create_worker`
  names) and the agents the check names by id. Other agents' records
  never count.
- **No records.** A wait with no own record in the log fails at its
  bound, unchanged.
- **Mutants.** 1081's, restated for progress: count-all (others'
  records counted), since-start (the bound from the wait's start
  only), own-stall-amid-others (the own agent silent while others log,
  which must fail at the bound) and never-shows (no own record).
- No emulation and no raised bound.
- Until it lands, a DR-9 failure on a server under load, with records
  like these, is a known failure named in the landing's commit.
- Queued after tickets 490 and 452.

## Log

- 2027-01-01: filed from ticket 467 (agent a823), at the coordinator's
  ruling; G78 updated with the third observation, unexplained.
- 2027-01-01: plan set at the coordinator's ruling: bound by the own
  agents' progress (any record of theirs), from the last one; queued
  after 490 and 452.
- 2027-01-01: done (agent a823, decision 1089), as planned.
  `scripts/creations.mjs` judges a wait by its own agents' progress
  (`progressOf`, `stalledAt`). `ownDeadline`, `ownSignal` and `untilOwn`
  run their bound from the last own record. A router is found by its
  request's path, then by the agent id its records name. `creatingMs`
  stays net of own creations, for bounds on a measured time.
  `creations-check.mjs --mutants` adds the cases `progress-own`,
  `since-last`, `own-stall-amid-others` (progress), `never-shows`
  (progress) and `signal-progress`. The mutants `progress-count-all`,
  `progress-since-start`, `progress-never-shows-waits` and
  `routers-unlearned` are each caught.
