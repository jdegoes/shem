---
id: 89
title: "Golem: a move interrupts an agent only mid-invocation, read from its oplog (G35)"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [503]
resolution: null
closed_by: null
---

## Problem

A TODO for a Golem bug (decision 503). On Golem 1.6.4 an agent interrupted
between invocations reads `Interrupted` for good, and `resume` answers 200 but
writes no `Resumed`; Golem also lists an agent as `Running` after a failed
update. So Shem's mover reads the agent's oplog tail (`inInvocation`) before
interrupting it, and never interrupts one between invocations.

What users see: normally nothing. Each move of a non-idle agent at deploy time
costs 1 to `OPLOG_PAGES` extra REST reads, and an agent whose history cannot
be read in time is not moved (`NotMoved`).

The report is G35 in the Golem bug-report package.

## Plan

The oplog read is the workaround, kept as a documented exception: it was
already built, is cheap and deploy-time only, and without it agents are left
stuck.

## Done when

- Golem ships G35's fix.
- `inInvocation` is removed, the mover interrupts on the agent's status, and
  UMV11 and UMV13 pass on the fixed Golem.
- The guide, README and tests no longer mention this ticket.
