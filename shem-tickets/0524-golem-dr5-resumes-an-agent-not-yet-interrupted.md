---
id: 524
title: "Golem: DR-5 resumed an agent its waker had started again, and
the CLI refused"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-a823
resolution: fixed
closed_by: agent-a823
created: 2027-01-01
updated: 2027-01-01
decisions: []
---

## Problem

In ticket 496's live row (the same run as ticket 523),
`scripts/deletion-replay.mjs`'s DR-5 failed at its
`golem agent resume`:

> Worker .../ShemIdcaller("arg:{\"run\":1798819234}") is not
> suspended, interrupted, idle, or retrying (VALIDATION_ERROR)

So the check resumed the agent before Golem had it in a state that may
be resumed: the agent was still running, or already resumed. Ticket 496
does not reach it: DR-5 uses none of `scripts/creations.mjs`'s waits.

Evidence, in `/Users/john/.tmp/agent-a823-logs/t496/live/`: the
run's output, `shared.log`, and the server's log,
`shared-server.log.gz`.

## To do

- Read the server's log for that agent around the resume, and say which
  state it was in.
- Make DR-5 wait for the state it resumes from, seen in Golem's
  metadata, before it resumes. If Golem reports a state it cannot
  resume from after the interrupt has returned, package that for John
  as a Golem bug report.

## Found

The check's fault, not Golem's. From 496's server log
(`shared-server.log.gz`), for `ShemIdcaller("arg:{\"run\":1798819234}")`:

- 16:22:49.616: unloaded, reason Interrupt. The interrupt returned at
  16:22:49.631.
- 16:22:49.667: its waker, a `ShemWaker`, sent it a deliver (its
  `~tick`), fire-and-forget. Golem starts an interrupted agent when an
  invocation reaches it, and it did: the instance was made at
  16:22:49.690 and was replaying `deliver` at 16:22:49.727.
- 16:22:50.019: the resume came, and Golem refused it, the agent
  running. That is the right answer.

DR-5 took the agent to stay stopped from its interrupt to its resume.
Its sender, held on its send, has a waker that ticks it, so that gap
is a race. DR-10 had the same one, a status read just before its resume.

## Fix

`scripts/deletion-replay.mjs`'s `resumeStopped(agent)`, used by DR-5
and DR-10: it resumes, and takes Golem's refusal only with the agent
then seen Running, or Idle once more. Any other state fails the check.

Fail-first, on one fresh server, DR-5 with its sender started between
interrupt and resume by a triggered call (a copy of the script, not
kept): on main's code the resume was refused as before (`golem agent
resume`: "Invalid request: Worker ... is not suspended, interrupted,
idle, or retrying"), the sender seen Running 217 ms after the trigger;
with the fix DR-5 passed, the sender Running 162 ms after the trigger.
The whole fixed `deletion-replay.mjs` then gave 11 ok, DR-5 and DR-10
among them (DR-10 resumed its waiter). DR-2 failed only for the run's
launcher, which passed `none` for the other component's id that DR-2
reads (`test.sh` passes the real one); 524 does not reach it. Evidence:
`/Users/john/.tmp/agent-a823-logs/t524/live/` (`run.log`,
`server.log.gz`).

## Log

- 2027-01-01: filed by agent a823 from ticket 496's live row.
- 2027-01-01: found and fixed by agent a823: the check's race with the
  sender's waker, not a Golem fault.
