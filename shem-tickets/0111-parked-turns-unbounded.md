---
id: 111
title: "Core: turns parked behind a waiting turn have no bound on any provider"
state: open
kind: bug
area: [core, provider-memory, provider-sqlite, provider-cloudflare, provider-cluster, provider-golem]
assignee: unassigned
created: 2026-12-19
updated: 2026-12-19
decisions: [391]
resolution: null
closed_by: null
---

## Problem

When an actor's turn waits for room (a caller's back-pressure, see
`internal/bounds.ts`), the inbound wires that arrive behind it are parked
in the actor's state until it can go on. What a single call holds is
bounded (`HELD_ELEMENTS`, `HELD_CHARS`), but the number of parked wires
is not: every provider parks them the same way (memory's `roomWaits`,
Golem's caller-room `park`), so the actor's state can grow without bound
while one turn waits.

Found by ticket 32's agent on 2026-12-19 while it bounded the input an
actor keeps for a call before its worker names the input slot (decision
591). It is the same on every provider, so it is not a difference between
providers (decision 391), but it is growth without a bound.

## Fix

Bound the parked wires per actor on every provider, and decide what a
sender hears once the bound is reached: back-pressure through the sender's
own room (an awaiting sender waits), or a named refusal for a trigger. Add
a property over every provider (a flood of turns behind one waiting turn:
the actor's state stays within the bound, nothing is lost or reordered) and
a mutant that removes the bound.
