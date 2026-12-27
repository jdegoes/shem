---
id: 145
title: A router can make an agent while it holds a call, which can fence the call
state: closed
kind: bug
area: [provider-golem, core, tests, docs, website]
assignee: agent
created: 2026-12-25
updated: 2026-12-26
decisions: [814]
resolution: fixed
closed_by: agent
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

## Fix (decision 814, Golem protocol 10)

- **The wake goes aside.** A router forks each wake of a producer off
  its poll, so no wake holds the router's next poll. The wake goes
  through its component's sender, which the deploy made:
  - an actor gets a `~room` wire;
  - a function's worker gets the sender's new `complete`, which
    completes the promise the worker awaits for room. The completion
    is a host call that holds its caller's instance, so it runs in the
    sender, never in the router.
- **No wake is lost.** The call's inbox keeps a wait it answered `room`
  for until its producer writes again or waits anew. It answers `room`
  again `WAKE_AGAIN` (5 s) after, so a wake that failed, or never
  landed, is offered to the next reader. A producer woken twice reads
  it as once.
- **A failure is handed off at once.** A failure the router meets
  while it holds the call (its touch of the inbox failing) is said, and
  handed off at once to a sender's new `keep`, which writes it into the
  log `fork-failed`. The router never writes it, and never keeps it to
  write later. Golem cancels a router whose client has gone before it
  could (run wp2). The same holds for slow-poll traces, which is ticket
  163.
- **Protocol 10.** The sender's `complete` and `keep` are new methods,
  recorded in `scripts/wire-shapes.json`, and core's oplog reader knows
  protocol 10.
- **The checks.** `scripts/wake-paths.mjs` (latency part) runs WP-1 to
  WP-6, plus the offline WP-static. Each live mutant is judged on its
  actor's path and its function's:
  - `wake-inline`: "the call ended before its producer did";
  - `room-offered-once`: "did not end within";
  - `fork-failed-held`: "but its router handed off none to its sender";
  - `held-failure-dropped`: "is not in the log fork-failed";
  - offline, `worker-wake-in-router`.

  A check says "proves nothing" only when its fault did not fire. Its
  void message quotes no defect's words, so no judge counts a void run
  as caught (checked with `--judge` on wpc4's log and on a sample of
  void lines).
- **The live chain.** wpc5 (2026-12-26) ran the fixed code: WP-1 to
  WP-6 passed, and every control passed unmutated. Each mutant was
  caught in its own words, on both paths, and failed only its own pair.
