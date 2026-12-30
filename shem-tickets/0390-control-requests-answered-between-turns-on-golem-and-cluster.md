---
id: 390
title: "Control requests (attach, look, leave) answered between turns, on Golem and Cluster"
state: open
kind: feature
area: [provider-golem, provider-cluster, core, docs]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [517]
resolution: null
closed_by: null
---

## Problem

A caller's control request to a busy actor can wait behind several of
its turns, not just the one running. Two providers show it:

- **Golem** (ticket 392's evidence run e383a, 2026-12-30). The call was
  `longturn.steps`, with turns at 0.5 to 55.3 s, 55.3 to 75.6 s and
  75.6 to 95.4 s, then every 20 s. Attach 1's first look reached the
  actor's agent at 50.7 s as an `invoke_and_await`, but ran only at
  95.4 s, behind two more turns.
- **Cluster** (ticket 384): a call of back-to-back turns, each within
  the bound, starves the runner's poll, and its caller takes the call
  as gone.

On Golem the order is FIFO; this is no Golem ordering bug. These are
the facts from the kept server log, with times in seconds from the
actor's first call (script: `diag4.py` in ticket 392's logs):

- The waker's `deliver` triggers carry `~tick` wires
  (`src/shem-golem.ts`, the waker's `deliver.trigger`). Two reached the
  agent's queue at 0.65 s and 0.93 s, while turn 1 was still running.
- The look was queued after them, at 50.72 s. The next tick arrived at
  55.37 s.
- The agent ran them first come, first served:
  1. the tick queued at 0.65 s, as turn 2 (55.3 to 75.6 s);
  2. the tick queued at 0.93 s, as turn 3 (75.6 to 95.4 s);
  3. the look (95.4 s);
  4. the tick queued at 55.37 s (95.5 s on).
- Each tick, when it runs, starts the turn of whatever wire is due then:
  here the 1 ms timer that the turn before had set. So ticks queued
  while the actor is busy become turns of wires that arrive later, and
  a control request queues behind every tick already pending.

Ticket 392 fixes the attach's own bound: it now counts from the
request's start, so the router answers "still running" at
ATTACH_BOUND however the turns run. What it does not fix is where the
look waits. A first look that cannot get in between turns is let go,
and its reader is not admitted until a later attach.

## Expected

A control request is answered between turns, never behind more than
the turn that is running. This is the candidate law (the coordinator,
2026-12-30).

## Plan

Options, for the coordinator's ruling. Nothing is to be built before
it.

- **Golem:**
  - (1) Coalesce the waker's ticks, so that one pending tick covers a
    busy actor and a control request waits behind at most one turn.
  - (2) Answer the look at the record's inbox, not the actor's agent.
    That is a change to Invariant Q's admission and the actor's receipt
    watch, touching LEAVE-ORDER.
- **Cluster:** the research is shared with ticket 384: let the runner's
  I/O, its polls and control requests, run between turns.

## Done when

- A check on each provider: during a call of back-to-back turns, an
  attach's first look runs before the second turn after it arrives.
- The law is in the guide, with each provider's bound.

## Log

- 2026-12-30: filed from ticket 392's evidence run (the coordinator's
  ruling). It ranks with tickets 384 and 317, its research shared with
  384.
