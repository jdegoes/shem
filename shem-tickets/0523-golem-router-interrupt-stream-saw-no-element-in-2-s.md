---
id: 523
title: "Golem: router-interrupt-stream saw no element within its 2 s"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-ae3e45c1ff0b4a32a
created: 2027-01-01
updated: 2027-01-01
decisions: [1081, 1089]
resolution: fixed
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
- 2027-01-01: the server's log of that run
  (`shared-server.log.gz`): the stream's request began at
  16:05:22.075, its router created in 58 ms. Its `hangs` agent
  (`run + 1`, 1798819233) was created by the creator at 16:05:23.164,
  1.1 s on (its API request 1121 ms), and it sent its first element to
  its inbox at 16:05:24.182 ("Local direct agent invoke
  (fire-and-forget)" to `ShemInbox("pool-3-7")`, stored 16:05:24.190),
  2.1 s after the request began. The check's 2 s ended at about
  16:05:24.08, before it: the element came late, nothing was lost.
  Golem then interrupted the router (16:05:26.128).
- 2027-01-01: fixed (agent ae3e45c1ff0b4a32a). The check reads the
  stream until its first element comes and then drops it, as before.
  Its wait is judged by its own agents' progress (decision 1089,
  `ownDeadline` in `scripts/creations.mjs`): its request's router, by
  the request's path, and its `hangs` agent, by name. It fails after
  30 s with no record of either in the server's log, or the stream
  ending first. A far guard, 120 s, is kept only so that agents that
  go on logging with no element coming fail the check, not hang it. It
  says how long its first element took. Checked against the failing
  run's log: the names match 694 records of its own agents there, and
  none of a shorter run number's. Fail-first, on a fresh server under
  the Golem lock: the stream asked with `x-shem-test-unpolled: 4000`
  (its traced router waits 4 s before its first poll), the check as it
  was fails ("the stream saw []"), the check as it is passes.
- 2027-01-01: the live row, under the Golem lock on a fresh server
  (18:19). Fail-first: the old check failed on a first element past
  2 s ("the stream saw []"), the new one passed (its first element
  4358 ms after it was asked). The shared part then passed with 335
  ok, router-interrupt-stream's first element 638 ms after it was
  asked.
