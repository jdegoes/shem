---
id: 495
title: "Golem: rerun-turn-cut-once finds no interruption in the oplog on a shared server"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-a823b6689371f217e
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-a823
---

## Problem

In ticket 405's os-plant run (2027-01-01, the shared part on one
server), `rerun-turn-cut-once` failed:

```text
not ok - rerun-turn-cut-once: the oplog of
  ShemTurnonce("arg:{\"run\":\"1798767615-cut\"}") has no
  interruption and resume made during the cut: none
```

(The line is wrapped here; it is one line in the log.)

Its caller heard one run's 1, and the actor was seen running before the
cut; the control turn took 10,162 ms. The check's bounds are measured
beside it (three control turns and the cut), so this is not a wall
bound Golem's slow creation missed (ticket 467). What is not known:
whether Golem recorded no interruption, or the REST oplog read lagged
the agent, as it did elsewhere (2026-12-16).

Evidence: `/Users/john/.tmp/agent-a823-logs/t405/golem/os-plant.log`
and its server log `os-plant-server-shared.log.gz` beside it.

## Plan

- From the server log, find whether the interrupt reached the agent and
  when, against the oplog entries the check read.
- A Golem bug: a repro and diagnostics for John in the report folder,
  and a TODO here, with no emulation. A check bug: fix it with a
  fail-first test.

## Found: the cut hit the agent while Golem was initializing it

The kept server log (`os-plant-server-shared.log.gz`; the lines for
the cut's agent, extracted by
`/Users/john/.tmp/agent-a823-logs/t495/events.mjs` into
`/Users/john/.tmp/agent-a823-logs/t495/cut-events.txt`), in UTC:

| Time | What the server logged |
| --- | --- |
| 02:38:52.767 | the `bump` request begins at the router |
| 02:38:52.87 to 54.40 | REST reads: `AGENT_NOT_FOUND` (the check polls) |
| 02:38:54.530 | a metadata read succeeds (the check sees `Running`) |
| 02:38:54.711 | "Creating the worker instance" |
| 02:38:54.793 | "Stored invocation success for init-..." (its initialization) |
| 02:38:54.919 | WARN "Attempted interrupting worker which is idle" |
| 02:38:58.17 | the resume refused: "is not suspended, ..." |
| 02:39:00.180 | the `bump` answered, after 7,412 ms |

- The check interrupted the agent once its status read `Running`.
  That status was Golem setting up and initializing the agent, not the
  turn. By the interrupt (125 ms after initialization finished), the
  agent was idle between its initialization and the turn's `deliver`,
  so Golem ignored the interrupt with a warning and recorded nothing.
  `golem agent interrupt` still exited 0.
- The turn then ran uncut: its caller heard 1 and its count was 1, as
  they would be without a cut. The resume's refusal was taken as
  allowed, as it is when an interrupted agent resumed on its own.
- So the oplog was right, not lagging: there was no cut. This is a
  check bug, not Golem's. Golem's ignoring an interrupt of an idle
  agent is its documented behaviour (Golem's interrupt skill: an idle
  agent's interrupt is ignored). Its answering success, and its taking
  an agent with an invocation queued as idle, are not documented: filed
  as G08's third observation ("Seen again: an interrupt between two
  invocations, with one queued (1.6.5, 2027-01-01)"), with its evidence
  in the report folder's `evidence/G08/between-invocations-1.6.5/`. The
  check must not depend on either.
- In that run the turn's `deliver` (key 01d4e160) started at 54.948,
  29 ms after the interrupt, and ended at 59.759. The agent's `touch`
  invocation had finished at 54.886.

## Fix

- `scripts/turn-running.mjs`: a turn is running when the agent's
  status is `Running` and its oplog's last started invocation is a
  `deliver` not finished since.
- `rerun-turn.mjs` cuts once `turnRunning` holds (its status and
  oplog read every 50 ms, bounded as before by the control turn's
  time), and its failure says the turn was never seen running.
- `scripts/turn-running-check.mjs --mutants`, in `test.sh`'s setup
  part: cases `init-running` (the 495 shape), `init-done`,
  `turn-started`, `turn-finished`, `not-running`, `second-turn`,
  and that `rerun-turn.mjs` uses it. Mutant `status-only`, the
  judgement before this fix, fails `init-running` (fail first), and
  `any-method` and `finished-ignored` fail too. The initialization's
  oplog entry is modelled with no actor method; the judgement needs
  only the `deliver`'s name, which Golem records (`methodOf`).

## Log

- 2027-01-01: filed from ticket 467 (agent a823), outside its frozen
  scope.
- 2027-01-01: cause found in the kept server log and fixed (agent
  a823): the cut interrupted an agent Golem was still initializing.
  Offline rows passed; the live row (the shared part's
  `rerun-turn.mjs` on a fresh server) is queued behind tickets 452,
  485 and 496's.
- 2027-01-01: the live row failed (load 21 to 56): the cut's turn was
  never seen running within the control's 5,259 ms, a wall bound that
  Golem's creation of the cut's agent outran. `seenRunning` is now
  judged by progress (`untilOwn`): it gives up only once the request's
  router and the cut's agent have logged nothing for the control's
  time (decision 1089). The offline rows passed again, and the live
  row is queued again. Evidence:
  `/Users/john/.tmp/agent-a823-logs/t495/live1/` (`run.log`,
  `server.log.gz`).
- 2027-01-01: the live row passed (agent a823): three runs of
  `rerun-turn.mjs` on one fresh server, 6 ok of 6, control turns 3,390,
  3,267 and 3,278 ms, at load 18 to 23. Closed. Evidence:
  `/Users/john/.tmp/agent-a823-logs/t495/live/` (`run.log`,
  `server.log.gz`).
