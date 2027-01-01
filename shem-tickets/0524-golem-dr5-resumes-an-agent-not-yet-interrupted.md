---
id: 524
title: "Golem: DR-5 resumes an agent not yet suspended or interrupted, and the CLI refuses"
state: open
kind: bug
area: [provider-golem, tests]
assignee: unassigned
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

## Log

- 2027-01-01: filed by agent a823 from ticket 496's live row.
