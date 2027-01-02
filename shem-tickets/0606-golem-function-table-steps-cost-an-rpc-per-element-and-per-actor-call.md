---
id: 606
title: "Golem's function table costs an awaited table step per element, and every actor's function call now takes its steps"
state: open
kind: chore
area: [provider-golem]
assignee: unassigned
created: 2026-12-28
updated: 2027-01-01
decisions: [815, 1047]
resolution: null
closed_by: null
---

## Problem

Ticket 118's F4 (decision 1047, provisional) keeps a function's table of
calls by key on Golem in 16 table agents, `ShemFunction("fntable-<i>")`
(`code/shem-golem/src/shem-golem.ts`, `src/fn-table.ts`). Every step is
an awaited RPC from the call's worker to its shard's table agent, which
Golem runs one invocation at a time:

- a call one per key claims its key (`tClaim`) and records its end
  (`tEnd`), two awaited RPCs a call;
- its run tells the table each element it emits (`tEmit`) before its
  caller hears it: one awaited RPC per element, so a stream of `n`
  elements costs `n` round trips to one agent, serialised there with
  every other step of the shards it holds;
- an attached call reads the run by `tLook`, every 50 ms while elements
  come, backing off to 1 s;
- a look that brings nothing also reads the metadata of the run's
  worker (`getAgentMetadata`, so that an attached call ends once that
  worker is deleted), as does every claim of a key that is running at
  another call. That is at most about one read per second per idle
  waiter (the 1 s backoff), plus one per claim into a running key.
  Reading on every look instead would cost up to about 20 reads per
  second per waiter during a stream (one per 50 ms look). A claim of a
  used pooled worker slot reads its worker's metadata once too (the
  read a closing slot's claim already made, not yet measured), so a
  deleted worker's name is never used again.

Every call an actor makes of a function is one per key (scoped by the
actor, decision 815), so since F4 each one takes the claim and the end
too, where before it took neither: Golem's whole actor-to-function
traffic now passes through 16 agents.

Evidence, from the server log of F4's dev run 3 (2026-12-28, 05:02 EST,
`scripts/function-table.mjs` and `scripts/self-attach.mjs` on one
throwaway server), kept by `golem-server.mjs` at
`/private/tmp/shem-golem-failed/2026-12-28T10-03-33-277Z-29757/server.log.gz`:
its `rpc_invoke_retry` records, counted once per idempotency key, are
1004 RPC invocations in all, 66 of them to table agents: 31 `tClaim`,
22 `tEnd`, 9 `tEmit` and 4 `tLook`. That run's keyed calls made from
inside a worker were not yet marked one per key (fixed in 866902dd), so
it counts fewer table steps than the code now makes. No run since kept
its log (run 6 passed, and a passed run's server log is deleted), and
none measured the steps' latency.

## Expected

The table's cost per call is bounded and known: a stream's elements do
not each wait for a table agent's turn, and actor-to-function calls do
not contend on a few agents more than the law needs.

## Plan

- Measure first, on a locked run: per-step latency at a table agent,
  and a long stream's time with and without the table (`bigemit`, an
  actor's call of it).
- Then, by the measure: batch `tEmit` (the elements since the last
  step, told once per batch, as a worker's answers go out in batches,
  `pushAll`), and spread the shards over more table agents, or give
  each calling actor's shards to an agent near it.
- Not a blocker for F4: the law holds as it is.

## Done when

- The measure is recorded in this ticket, with its run and file.
- What it shows too costly is changed, `scripts/function-table.mjs`
  still passing, and the change's own check and mutant added.
