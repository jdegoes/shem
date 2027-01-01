---
id: 496
title: "Golem: a router's invocation waits 40 s after its creation on a shared server (DR-9's note)"
state: open
kind: bug
area: [provider-golem, tests]
assignee: null
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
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

- Shem does not emulate around it, and no bound is raised.
- If Golem names the time as its own, this is a TODO on G78. If part
  of it is Shem's, such as the router's code between host calls, measure
  that part on a quiet server and fix it with a fail-first test.
- Until then, a DR-9 failure on a server under load, with records like
  these, is a known failure named in the landing's commit.

## Log

- 2027-01-01: filed from ticket 467 (agent a823), at the coordinator's
  ruling; G78 updated with the third observation, unexplained.
