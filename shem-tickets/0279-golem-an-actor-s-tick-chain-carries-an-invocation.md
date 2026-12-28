---
id: 279
title: "Golem: an actor's ~tick chain carries an invocation context that grows 3.5 KB a hop, and goes on after its run"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: []
resolution: null
closed_by: null
---

## Problem

A waker (`ShemWaker.wake`, `src/shem-golem.ts`) sleeps and then
triggers its actor's `deliver` with a `~tick` wire. The actor's tick
then arms the waker again. Each trigger's `invocationContext` holds
the spans of every earlier hop, marked `inherited`, so the invocation
grows with each hop, while the wire itself (`{"t":"~tick","at":...,"p":12}`)
stays the same size.

Evidence: IB-G1 run alone on 2026-12-27, with every oplog kept in
`/Users/john/.tmp/agent-a823-logs/t111/ibg1-measure/`. The actor is
`ShemIbecho`, `o2.json`. Its `~tick` deliveries came every 8.0 s and
grew by about 3.5 KB each:

- 43,831 bytes at 18:50:11.6 UTC;
- 123,756 bytes at 18:53:30.2, when the oplog was captured.

That is 24 deliveries over 3 minutes 20 seconds after IB-G1's response
had ended (18:50:09.4), so the chain went on with nothing left to do.
`oplog-grow.py` and `oplog-tickdiff.py` in the same folder read it.

Unverified:

- whether the chain ends;
- why the actor keeps arming its waker after its call ended;
- whether the context's growth is Golem's (an inherited context with no
  bound) or Shem's (a trigger that could start a fresh context).

## Expected

An actor arms its waker only while it has something to wake for. Each
hop's invocation is bounded and does not grow with the chain's length.

## Plan

1. Find what the actor's tick waits on after IB-G1's call ended, from
   its oplog and state, and whether the chain ends.
2. Find whether a trigger can start a fresh invocation context (Golem's
   API). If the growth is Golem's, write a repro in
   `~/Documents/golem-bug-reports-2026-12-16` for John, and record it
   here. Don't work around it.
3. Add a check that a chain of N ticks keeps its invocation's size
   bounded, and that an idle actor's waker stops.

## Done when

- The cause of each part (the chain going on, the context growing) is
  named with its evidence.
- Shem's part is fixed with a check, and Golem's is reported with a
  repro.
