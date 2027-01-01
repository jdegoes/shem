---
id: 495
title: "Golem: rerun-turn-cut-once finds no interruption in the oplog on a shared server"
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

## Log

- 2027-01-01: filed from ticket 467 (agent a823), outside its frozen
  scope.
