---
id: 111
title: "Core: turns parked behind a waiting turn have no bound on any provider"
state: open
kind: bug
area: [core, provider-memory, provider-sqlite, provider-cloudflare, provider-cluster, provider-golem]
assignee: unassigned
created: 2026-12-19
updated: 2026-12-25
decisions: [391, 794]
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

## Ruling (John, 2026-12-25)

"We do need backpressure. I might separate input and output limit. But
everything needs to be doubly-back-pressured. If this cannot be done,
involve me in finding a solution." So: design (a), every sender on every
provider back-pressured in both directions, the input limits their own
constants (`HELD_INPUT_ELEMENTS`, `HELD_INPUT_CHARS`), decision 794.

## Stage 1: core, memory and SQLite (2026-12-25)

What was parked behind a waiting turn was, nearly all of it, the input
its caller kept sending: nothing held a sender back. Now:

- `internal/bounds.ts`: the input bound and its law beside the output
  one; `hasInputRoom`.
- `internal/forms.ts`: a caller in Effect code takes its next element
  from its input only while its invocation has room, the port telling it
  of each element applied (`InvocationPort.start`'s `applied`). A port
  says it does with `applies: true`; one that does not (Cloudflare's and
  Golem's, and Cluster's own channel, until their stages) is unchanged.
- `internal/local.ts` (memory, SQLite): an element a client sent is
  applied once the turn handling it is saved, or once dropped; a stream
  between actors (an actor's input to a request it made, a callee's
  output to an actor calling it) is counted from the turn that sends on
  it until its receiver applies each element (`streams`, `counted`), and
  a turn that would leave it past the bound waits as for a client's
  output (`roomFor`, `roomNeeded`). A function run's element counts as
  applied once the run takes it (`CallInput.took`, `execute.ts`).
- Memory's room waits retried every message behind a turn on each read,
  each parking again: quadratic, minutes with 10,000 behind. Now the
  first is tried, and the next only once it is applied
  (`RoomWait.trying`).
- `Http.provider` puts an element in its request's body only as fetch
  reads it; `Http.handler` already read a body only as its call took it.
- `TestRuntime` tells each element applied once its queue delivered it.
- Check `test/input-bound.ts` (IB1 to IB9: an echo, a relay of four
  streams, a function run that holds back, a function through the
  provider, and HTTP both ways; by count on memory, by characters on
  SQLite), and `test/input-bound-mutants.mjs` (four mutants, each caught
  by name, and a self-test).

Left for the next stages: Effect Cluster (its Effect-code caller sends
through `ShemCall`'s persisted `Send`, unbounded; actor streams through the
outbox; a function's input through `Input`), Cloudflare (`/feed` answers once
the turn is stored, a ready acknowledgement; a function object's `/fn`
answers once stored, not taken; actor streams through the outbox) and
Golem (the callee's applied count relayed to the sender as `room` is
today). The survey of each is in this session's record.
