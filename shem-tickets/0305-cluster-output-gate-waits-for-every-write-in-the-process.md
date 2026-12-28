---
id: 305
title: "Cluster: the output gate makes every send wait for every write in flight in the process, not only the writes it causally follows"
state: open
kind: bug
area: [provider-cluster]
assignee: agent-ae3e45c1ff0b4a32a (after ticket 287)
created: 2026-12-28
updated: 2026-12-28
decisions: [434, 481, 801, 821]
resolution: null
closed_by: null
---

## Problem

Cluster's output gate (`code/shem-cluster/src/shem-cluster.ts`) covers the
whole process.

- Each entity has its own gate (`gateOf(true)`), and the provider's own
  writes have `base` (`gateOf(false)`).
- But every write any gate issues, and every pending read any gate
  depends on (`depend`), is also added to one process-wide set,
  `inflight`.
- `writesBefore()` waits for every fiber in that set. Every send to
  the cluster waits on `writesBefore()`:
  - `ordered`, which carries every delivery, reply, `Room` and
    `Applied`;
  - a persisted timer's `DeliverLater`.

So a send waits for every write in flight on that runner, whoever made it.
A slow write of actor A stalls every send of an unrelated actor B, and of
the provider's bookkeeping. This includes:

- a write behind another process's lock (busy retries);
- a write behind a storage stall;
- a write that waits out a lease.

Evidence: ticket 291's reproduction, run stall4, 2026-12-28, branch
tstall-2 at 3e3f47496.

- A test hook (`latchWrite`) held every actor write of one runner. It
  then placed one call on an actor in each of that runner's 150 shards.
- Only 66 (attempt 1) and 78 (attempt 2) of those calls ever reached
  their actor's first write within 90 s. The runner was alive
  throughout.
- The rest were stuck behind writes held for other actors (12 held
  for the base workload's actors, among others). Their `ShemCall`
  entities' deliveries to them were sends gated on `writesBefore`.
- The recorded state shows one such delivery as `UNPROCESSED
  ShemCall/... Open`, its shard held by that runner.
- The test now holds one actor only (ticket 291).

## Scope and cost today

- **Scope:** one runner process. Every send of every entity it hosts waits
  for every store write and pending read in flight in that process.
  Other processes are not affected.
- **Cost:**
  - Head-of-line blocking. A runner's send latency is the latency of
    its slowest write in flight, not of the writes the send depends
    on.
  - Under a storage stall (ticket 291 measured a worst commit of
    9150 ms) or lock contention (ticket 123), one slow write delays
    every actor on the runner. Each delayed turn issues more writes,
    so the set may never empty while writes keep coming (inference,
    not measured).
  - A write of no shard waits until the file is free, with no lease
    bounding it. It blocks every send as long as it waits.
  - Unverified inference: this may add to the liveness loss under load
    that decision 434 left open, and to ticket 291's hang.

## A bug against decision 434

This is a bug against a recorded decision, not an open design question
(coordinator, 2026-12-28). Decision 434 scopes Cluster's gate to each
entity's own writes; the code waits for every write in the process. No
decision chose process-wide.

- Decision 434 introduced the gate. It says "the provider gates each
  entity's replies and sends on its writes", per entity. It also says,
  of core, "a suspended write closes an output gate: no delivery,
  reply, send or other write leaves until it ends".
- Research note `shem-store-output-gate.md` states the Cluster contract
  as "each entity has a sticky gate … every send waits for the writes
  made before it". It gives no reason for "every write", rather than
  the entity's own writes and those it read.
- Decisions 801 (item 3: no stale wake) and 821 (a function run sends
  nothing until its count is written) rely on `writesBefore` ordering a
  send after a write. In both, the write is causally before the send
  (the same flow's mark, the same run's count). So they need causal
  ordering, not process-wide ordering. This must be checked before any
  change.

Process-wide waiting is a conservative way to get causal order without
tracking causality. Cloudflare's Durable Object output gate is scoped to
one object: an object's outputs wait only for its own storage writes.

## Expected

A send waits only for the writes it causally follows:

- the writes its own entity issued before it;
- the pending writes its turn read (`depend`);
- for a send that carries another gate's output onward, that gate's
  writes;
- the provider's own writes that the send's flow made.

A slow write of A never delays a send of an unrelated B.

## Plan

Frozen at filing (coordinator, 2026-12-28): no change to the gate under
ticket 291.

Taken up after ticket 287 (coordinator, 2026-12-28):

- Scope the gate to each entity's own writes, as decision 434 says
  (the reads it depends on and the provider writes of its own flow
  with it).
- List each `writesBefore` caller and the writes it actually needs.
  Show that decisions 801 (item 3) and 821 hold under the per-entity
  gate.
- Add a test with one write of actor A held while B's sends are timed.
  B's sends must leave while A's write waits.
- Add a mutant restoring the process-wide wait, which that test must
  catch.

## Done when

- A held write of one actor does not hold another actor's sends (the new
  test, with its mutant).
- Ticket 111's turn-is-one-commit checks, ticket 113's no-stale-wake and
  decision 821's run-count checks still pass.
- The guide's Cluster notes and the website say what a send waits for.
