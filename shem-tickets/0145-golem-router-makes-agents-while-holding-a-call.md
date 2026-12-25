---
id: 145
title: A router can make an agent while it holds a call, which can fence the call
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-25
updated: 2026-12-25
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 139 found that making an agent from a router is a host call
that holds the router's whole instance until Golem has made it. On a
loaded server that took 20 s. A router that does not poll for
`CALLER_LEASE` (10 s) has its call fenced as interrupted, live or not.
Ticket 139 fixed that for the slow-poll logs. A read of
`src/shem-golem.ts` (2026-12-25) finds two more paths where a router
can make an agent while it holds a call:

- `wakeProducer`, on the poll path. A poll that answers `room` wakes
  an actor producer that waits for room. It goes through
  `deliverText`, which calls `Sender.client.get({ slot })` and awaits
  `deliver`. That makes the sender agent (`ShemOtherSender`) on first
  use. This is not logging: a function's or actor's call that streams,
  with a slow reader, can reach it in production.
- `forkFailed`, after a router's touch of its call's inbox fails. It
  writes the log `fork-failed` (`ShemLog`, traced or not), which makes
  it on first use.

The router's other log writes either answer the call as they happen
(`failed500`, the log `router`) or come after its end (`closingFailed`).
So neither can fence a live call.

Inference, not verified live: either path, on a server as slow as run
r2's, holds the router past its caller's lease and fences a live call.

## Expected

No router makes an agent while it holds a call. An agent it may need
is made before the call begins, or the work goes to an agent that is
already there, or a delay there is shown to be bounded below
`CALLER_LEASE`.

## Plan

Make the sender slots and the `fork-failed` log before any call a
router holds can need them. Alternatively, have the router ask the
call's inbox to wake the producer, since the inbox is already there.
Then add a check for each path that a router stalled by a creation
still has its call answered, with a mutant.

## Done when

- Neither path makes an agent while a router holds a call, and each is
  checked live with a mutant.
- The guide and the shem-golem README say so.
