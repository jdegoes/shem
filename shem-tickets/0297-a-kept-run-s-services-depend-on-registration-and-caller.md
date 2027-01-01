---
id: 297
title: "A kept run had its caller's services, or on Cluster none of its host's when registered: it runs with its host's, never a caller's"
state: closed
kind: bug
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, tests, docs, website]
assignee: agent-aaa7914e7a311b36e
created: 2026-12-28
updated: 2026-12-31
decisions: [815, 1063]
resolution: fixed
closed_by: null
---

## Problem

On memory and SQLite, a call one per key from Effect code runs through
the function's table with its caller's services beside the
implementation's own (`throughTable`'s `withServices`, core's
`internal/launch.ts`: "it runs with its caller's services, as one run
here does"). On Effect Cluster (ticket 118 F2), the table's entity
runs the call with `executeCall`, which calls the implementation's
`call`. `call` is `throughTable` over the implementation's build
context, so the caller's services are not there.

Seen building ticket 283's Cluster check (2026-12-28, on F2's squash
onto main 8a0184bf). `saself`'s implementation calls
`Fn.client(SaSelf)` inside its run. Core's `self-attach.ts` builds
`saself` beside the other functions and runs them on memory and
SQLite, where that client is found in the caller's services. On one
Cluster runner, each such call died with `Error: Service not found:
shem/fn/saself`, so every case heard `e:Error: Service not found ...`
instead of its answer.

Not yet known: whether a call that `triggeredWith` holds (the caller's
own implementation, by handle) should keep its `run`, with the
caller's services, through `executeCall`, as memory does, or whether
Cluster means not to, since a kept call may run on another node.

## Expected

A run one per key sees the same services on Cluster as on memory and
SQLite, or the difference is a documented law with a check.

## Plan

- Find the path: `triggeredImplementation`, `executeCall`'s `f.call`,
  and `withServices`, which wraps `run` only.
- Decide with the coordinator which of the two the law is.
- Check it: a run calling another function's client from the caller's
  services, on memory, SQLite and Cluster.

## Done when

- The law is chosen, checked on Cluster with a mutant, and documented;
  ticket 283's Cluster check gives its runs the caller's services again
  if that is the law.

## Log

- 2026-12-28: the coordinator's ruling (decision 1063, provisional,
  superseding decision 815's Effect-callers clause and the guide's "with
  its caller's services beside its own"): a kept run executes with its
  host's services, never a caller's, on every provider. A run one per
  key is shared, so "the caller's services" would be its first caller's.
  - Searched first: of the 46 test files that make keyed calls, none
    reads a service from its caller in a kept run but SA1/SA2, whose
    functions call their own clients and siblings' clients, merged
    beside them. adversarial129's Outer gets Inner through
    `Layer.provide`, the host's.
  - Found with a probe on one Cluster runner: the split was by
    registration. A function not registered ran with its caller's
    services (`triggeredWith`); a registered one ran with its build
    context only, so its own client was missing. SQLite's rerun after a
    crash, with no caller, falls back to the registered or built one
    the same way.
  - Fixed in core: `keptRun` (`internal/launch.ts`, exported from
    `shem/provider`) gives a kept run a client of every function its
    host hosts (`ShemProvider.hostFunctions`), beside its build context.
    `throughTable` uses it in place of the caller's context. Memory's
    and SQLite's executor and Cluster's table `Run` and triggered lookup
    wrap every kept run from Effect code (scope "") in it, registered or
    not. A plain call is unchanged.
  - Checks: `shem/test/kept-services.ts` (KS1 memory, KS2 SQLite) and
    `shem-cluster/test/kept-services.ts` (KS-CL1), each for a function
    built over the provider and a registered one: a kept run sees its
    build service, its own and a sibling's client, and not a service
    only its caller provides; a plain call sees its caller's. Mutants:
    `caller-context-restored` (core, and in Cluster's installed core;
    the edit in `shem/test/kept-services-edits.mjs`) and
    `registered-without-host` (Cluster). Ticket 283's
    `callee-sees-callers-run` is re-aimed at the same edit with the
    caller's run left in, since a kept run no longer has its caller's
    context. 283's Cluster check drops its runner-context workaround.
  - Cloudflare and Golem: their tables (ticket 118 F3, F4) carry the
    same check in their Done-when.
- 2026-12-31: landed after tickets 173 and 283, its decision renumbered
  1063 (main's 837 is another's). Its two batches, core's and
  Cluster's `kept-services-mutants.mjs`, answer `--check` through the
  core's `checkEdits` (ticket 315's rule).
- 2026-12-31: core's full npm test of this branch on main's tip failed
  SK5 memory and SQLite (`test/same-key.ts`). `pair`'s kept run calls
  `samekey`, an actor hosted beside it but not provided to its Layer,
  and it was interrupted. Its `Actor.Available` had come from its
  caller, and a kept run no longer has the caller's context. SK5's
  control failing failed same-key's mutant batch too. The host's
  actors are its services as much as its functions are, so
  `keptRun(f, hosted, actors)` now also gives the evidence of every
  actor its host hosts (`Provider.hostActors`, on memory, SQLite and
  Cluster). KS1, KS2 and KS-CL1 add a kept run calling an actor hosted
  beside it, and mutant `host-actors-dropped` (core's edit, in both
  batches) is caught there in its own words. Both batches' exact sets
  are recorded. The same run's cli-output failure was this branch's
  `shem-output.json`, which lacked 283's `CallCycle`; it is
  regenerated. Input-bound's `taken-at-delivery` (IB5 SQLite) and
  sqlite-store-shared's `late-use-unguarded` each also failed one check
  outside its set; both batches passed when rerun on the fixed tree.
- 2026-12-31, every provider (decision 391, the coordinator's ruling):
  Cloudflare's kept run, in its function's keyed object, had its build
  context only, so its own client and its siblings' were not found. It
  now runs through `keptRun` with every function the object built
  (`implementations`). `test/function-table.mjs` adds CF-FT14 (build
  service, own and sibling clients, an actor the Worker hosts reached
  through the function's own Layer, and no caller-only service from
  Effect code in a function object), and mutant `kept-run-build-only`
  is caught there, failing exactly CF-FT14. A function object hosts no
  actor, so Cloudflare has no `hostActors`. Golem has no kept run on
  main (no `callOnce`); ticket 118 F4 adds them and carries CF-FT14's
  check.
