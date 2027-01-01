---
id: 283
title: "A call one per key made inside its own run, with that run's key, attaches to itself and waits for ever"
state: in-progress
kind: bug
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem, docs, website]
assignee: agent-aaa7914e7a311b36e
created: 2026-12-27
updated: 2026-12-31
decisions: [391, 798, 800, 815, 1046]
resolution: null
closed_by: null
---

## Problem

A function's table of calls by key (decision 815) attaches a call to a
running call of the same function, scope and key. A run that makes
such a call itself, from its own code or a fiber it forked, with its
own key (`Idempotency.withIdempotencyKey` of its `IdempotencyKey`),
attaches to the run it is part of. The run waits on that call, and the
call waits on the run's end: a hang, on every provider with a table.

## Scope (coordinator, 2026-12-27)

- The direct case only, on every provider: the run itself, or code
  running inside it, calling its own function and key while it runs.
  The run knows its own function, scope and key, so no wire field and
  no protocol bump are needed. Decision 798's chain is built by memory's
  provider from its own tables and is carried on no call, so there is
  no chain to extend.
- The call ends `Unavailable`, reason `CallCycle` (a sibling of
  `BackpressureCycle`), `ran: true`, its `chain` the run and back.
- A cycle through other parties (another function or an actor calling
  back with the key) is not detected on any provider, even where one
  could see it exactly (decision 391: providers must not differ), and
  is documented under the law with the reason.
- A check per provider (memory, SQLite, Effect Cluster, Cloudflare,
  Golem) and mutants. Golem has no function table before ticket 118's
  F4, so Golem's check and mutant ship inside F4.

## Log

- 2026-12-27: Reserved and started. Core: `OwnRun` (given.ts), set by
  `executeCall` for a run of scope "" through `implementationKeyed`,
  live until the implementation ends; `throughTable` ends a call one
  per key naming that run's function and key, while it is live,
  `CallCycle`, and omits the caller's `OwnRun` from a callee's services.
  `test/self-attach.ts` (SA1 memory, SA2 SQLite) and
  `test/self-attach-mutants.mjs` (self-attach-unchecked, own-run-unset,
  callee-sees-callers-run; self-test live-ignored).
- 2026-12-28: SA3 memory and SA4 SQLite (the coordinator's ruling: a
  keyed call through `ShemProvider.remote` attaches and ends
  `CallCycle` exactly as a direct call does, so a provider path around
  the table fails a check), with mutant `remote-around-table` in core
  (`callJson` run around the table); Cluster's and Cloudflare's checks
  judge the same edit in their copies of core. The batch's sets are
  recorded from the landing's locked run.
- 2026-12-28: Cluster's part, on ticket 118 F2's table: no code (the
  table entity runs a call through `executeCall` with scope "", which
  marks the run's own). `shem-cluster/test/self-attach.ts`, SA-CL1 (the
  direct cases) and SA-CL2 (through `ShemProvider.remote`, the second
  caller's attach seen by the runner's `fnAttached` hook), and
  `self-attach-mutants.mjs` with core's four edits in the installed
  core, each set recorded from the landing's locked run. Found: a run
  one per key on Cluster does not run with its caller's services, as
  on memory and SQLite: its own `Fn.client` call found no
  `shem/fn/saself` service. The check gives its runs the runner's
  context; the gap is ticket 297. Cloudflare's part follows on F3.
- 2026-12-31 (landing on main, after ticket 173): core's and
  Cluster's `self-attach-mutants.mjs` answer `--check` through the
  core's `checkEdits` (ticket 315's rule; core's mutant-check flagged
  both). Memory, SQLite and Cluster land here. Cloudflare's part and
  Golem's come with ticket 118's F3 and F4, the providers whose
  `callOnce` reaches the check.
