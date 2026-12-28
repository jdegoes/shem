---
id: 282
title: "Golem: a trigger chain's invocation context grows with every hop, without bound (G75)"
state: blocked
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [832]
resolution: null
closed_by: null
---

## Problem

Golem starts an invocation triggered from inside another with the
caller's whole invocation context: every earlier span, marked
`inherited`, plus three of the new hop's own. A chain of triggers
therefore grows by one hop's spans at each hop, with no bound, and each
hop's context is recorded in full in the callee's oplog.

Shem has such chains. An actor's waker (`ShemWaker.wake`,
`src/shem-golem.ts`) triggers its actor's `deliver` with a `~tick`,
and the actor arms the waker again while it has timers (its reader
watch, at most every 8 s, `WATCH_CAP`). In IB-G1's actor each wake
carried 3,475 bytes more than the one before (43,831 to 123,756 bytes
over 24 wakes, ticket 279). A call that runs for hours makes each wake
megabytes, and the actor's oplog grows with the square of the chain's
length.

Repro without Shem, with John:
`~/Documents/golem-bug-reports-2026-12-16/G75-invocation-context-grows-per-hop.md`.
Two agents trigger each other 30 times. Their context grows 1,635
bytes and 3 inherited spans a hop: hop 31 is 50,036 bytes with 92
spans. The same chain made with `schedule-invocation` stays flat at
892 bytes.

## Expected

A trigger's context is bounded, or Golem offers a trigger that starts
a fresh one.

## Plan

Blocked on Golem (G75). No workaround: making Shem's hops scheduled
invocations would be emulation, and slower (about 2 s a hop in the
repro). Once Golem bounds it, check that a chain of N wakes keeps each
hop's invocation size flat.

## Done when

Golem's fix is in the version Shem uses, and a check reads N wakes of
an actor's waker with each hop's context the same size.

## Log

- 2026-12-27: opened from ticket 279; blocked on Golem, G75 with
  John.
