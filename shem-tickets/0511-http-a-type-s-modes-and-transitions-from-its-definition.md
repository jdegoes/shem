---
id: 511
title: "HTTP: a type's modes and transitions, from its definition"
state: open
kind: feature
area: [core, http]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: [496, 784]
resolution: null
closed_by: null
---

## Problem

The console's Modes tab (ticket 207, C16, guide §4.3) should draw a type's
modes and the transitions between them, from the definition (the guide's
`Mode.make`, G:2664-2723), with the actor's current mode lit. Shem serves
no route for this. `GET /<actor>?methods` (ticket 459) lists the methods
and their Schemas, and `GET /<actor>/<key>` gives the current mode
(`mode`, nested) but not the ones the type could be in. The console
cannot read a module's definitions itself: it holds a connection, not the
code.

So the Modes tab shows the current mode chain as inspected, and says on
screen that the type's modes and transitions are not served (ticket 207's
degraded state).

## Expected

- A read-only inspection route, behind the `inspection` verifier as the
  others are (decision 496), that answers a type's modes from its
  definition alone, waking no actor: each mode's name and the methods
  that move it, with nested modes. A shape to propose, for example
  `GET /<actor>?modes`.
- `shem describe <actor>` prints the same.

## Plan

- Part of #187 (the umbrella). Serves ticket 207's Modes tab.
- Test files are proposed names: `code/shem/test/http-modes.test.ts`, and
  each provider's router answering it alike.

## Done when

- The route and `describe` answer a type's modes and transitions on every
  provider, tested; the guide and the website document them.
- Ticket 207's Modes tab draws them (its `describe("modes from the
  definition")` lands).
