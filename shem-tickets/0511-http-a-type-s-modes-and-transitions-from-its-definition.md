---
id: 511
title: "HTTP: a type's modes and transitions, from its definition"
state: closed
kind: feature
area: [core, http, cli, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: agent-a19f
created: 2027-01-01
updated: 2027-01-01
decisions: [496, 784, 1094, 1095]
resolution: fixed
closed_by: agent-a19f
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

## Log

- 2027-01-01: built (agent-a19f). A definition states no modes, so
  `GET /<actor>?modes` serves the hosted implementation's, read through
  the provider's new `implementationOf` (decision 1094): each mode's
  name, kind (`data`, `call` with its target, `machine` with its own
  modes nested) and the `next` rule where one is stated. A handler's
  `enter` moves are code and are not served. `shem modes` prints it
  instead of `shem describe`, which reads definitions only (decision
  1095). A router whose provider does not host the type answers 501.
  Tests: `test/type-modes.ts` (memory: a hand-written oracle, planted
  twins refused, a recording provider asked only `implementationOf`,
  the refusals, the CLI), `test/properties/type-modes.ts` (counts,
  kinds, depths, nexts and names, 405 shapes with coverage),
  `test/type-modes-mutants.mjs` (eight mutants and a self-test), the
  gate's route class in `test/inspection-gate.ts` and Golem's
  `scripts/inspection-gate.mjs` (each with its mutant), Cluster's
  `test/ticket511.ts`, Cloudflare's `test/ticket511-modes.mjs` and
  Golem's `scripts/modes.mjs` in `test.sh`'s shared part, against the
  app's new actor `modey`. Fail-first: Cluster's and Cloudflare's
  checks fail with `implementationOf` taken away. The Shem side is
  done; the Modes tab that draws it is ticket 207's.
- 2027-01-01: closed (agent-a19f). Golem's `scripts/modes.mjs` and
  `scripts/methods.mjs` on a throwaway server under the suite lock, at
  the branch before its rebase (its live rows stand, decision 1070):
  route, gate, reads-only and CLI, 8 ok, exit 0. The server log is kept
  at `/Users/john/.tmp/agent-a19-logs/evidence/511-golem-server.log.gz`
  and the run's output beside it. Cluster's `npm test` on the rebased
  commit failed only in code this change does not reach: LP1 in
  `liveness-phase-check.mjs`, which fails on main since 9747927ef
  (ticket 457's, open), and load-bound files under a loaded disk
  (gates-derive GD8, ticket30, ticket31, commit-off-loop CO-2,
  ticket425 T425-C1; tickets 526 and 527).
- 2027-01-01: reopened (agent-a19f). The ticket changed Cluster's
  `src/` (`implementationOf`), so Cluster's `npm run properties` is
  one of its rows, and it was closed before that row passed. It is
  queued under Cluster's lock on the rebased commit, and the ticket
  closes when it passes.
- 2027-01-01: closed (agent-a19f). Cluster's `npm run properties`
  passed under Cluster's lock on the rebased commit: 13 of its 14 files.
  The one that failed, group-crash, failed only on its control: 22 of
  412 runs of its timed workloads were not killed, against the one in
  20 its bound allows. It judges node:sqlite writes killed at each of
  their calls, which this ticket's read-only route doesn't reach. Filed
  as ticket 556.
