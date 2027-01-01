---
id: 523
title: "Golem: router-interrupt-stream saw no element within its 2 s"
state: open
kind: bug
area: [provider-golem, tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
---

## Problem

In ticket 496's live row (Golem's shared part on a fresh server, under
the suite lock, 2027-01-01 10:59 to 12:05, load 13 to 25),
`scripts/router-checks.mjs`'s router-interrupt-stream failed: "the
stream saw [] and ended Failure". The check reads `drip()` through the
router for a fixed 2 s (`Effect.timeout(..., "2 seconds")`) and expects
its first element in that time. None came.

Ticket 496 does not reach it: the check uses none of
`scripts/creations.mjs`'s waits. Its 2 s is a fixed time, of the kind
decision 1089 replaces by the own agents' progress; the first element
may simply have come later on a loaded server. That is inference, not
read from the log.

Evidence, in `/Users/john/.tmp/agent-a823-logs/t496/live/`: the
run's output, `shared.log`, and the server's log,
`shared-server.log.gz`.

## To do

- Read the server's log for the run's `Hangs` agent (`run + 1`) and say
  when its first element was sent.
- Wait for the first element by progress, not a fixed 2 s, and then
  drop the stream.

## Log

- 2027-01-01: filed by agent a823 from ticket 496's live row.
