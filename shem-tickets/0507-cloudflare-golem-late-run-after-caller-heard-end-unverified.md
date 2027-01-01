---
id: 507
title: "Cloudflare and Golem: is a run again whose Effect-code caller heard the end stopped? (RAE3's shape, unverified)"
state: closed
kind: bug
area: [provider-cloudflare, provider-golem]
assignee: agent-a823b6689371f217e
created: 2027-01-01
updated: 2027-01-01
decisions: [1093]
resolution: fixed
closed_by: decision 1093
---

## Problem

Ticket 505 found that on Cluster, a call one per key whose table
refused its end could run again after its caller's record heard that
end (`Unconfirmed`). The run went on unheard until the record was made
to stop it. Decision 391 keeps the providers' behaviours alike, so the
same question stands for Cloudflare and Golem. It has been answered
only by reading, not by a test.

What the code says (agent-459's reading, 2027-01-01; inference, not
verified):

- Neither provider has Cluster's caller record, a durable entity that
  drops late answers. A caller from Effect code is attached over a
  request (Cloudflare) or polls a router (Golem). It holds a caller's
  lease that it renews while it waits.
- Cloudflare records a call one per key's end in its function's table
  before answering (`fnRecord`, `src/shem-cloudflare.ts`). A refused
  record is answered `Unconfirmed`, and the call is forgotten once its
  end is delivered. A call kept through an eviction runs again from the
  object's alarm. Its caller, gone, no longer renews the lease, and
  `checkLeases` fences the call once the lease has gone unrenewed for
  `CALLER_LEASE`. That would stop the run, later than Cluster's stop
  but within a bound. Unverified: whether the lease key (`clease:`)
  outlives the delivered end, and whether a run again from the alarm
  is fenced or runs on.
- Golem has no refusal path for a table's end record (`FN_END_REFUSED`
  does not appear in `src/shem-golem.ts`). A call is fenced at the
  caller's last poll plus `CALLER_LEASE` (`fence`, around line 940).
  Whether a run again there can come after its caller heard the end is
  unverified.

## Expected

On every provider, a run again whose caller heard the end is stopped,
or does not start, as ticket 505 made it on Cluster.

## Plan

- Cloudflare: RAE3's shape in its test tree. Refuse the table's write
  of the end (its `fnTesting` hooks, extended to refuse as Cluster's
  `refuseWrite` does). Evict the function object after the end is
  delivered and before the call is forgotten. Record each run (as
  `ticket27-app.ts` does), with a run again held until stopped, and
  check that it is stopped within the caller's lease.
- Golem: find whether a run again can follow a heard end at all
  (Golem replays a cut invocation rather than running it again). If
  it can, do the same test against a throwaway server.

## Done when

- For each provider, either a test shows the run again cannot happen
  or is stopped, or the stop is made, with a test that fails first and
  a mutant caught.

## Found (agent a823, 2027-01-01)

### Cloudflare: the call ran again after its caller heard its end

CF-FT15 (`test/function-table.mjs`) is RAE3's shape on Miniflare:

- The test Worker's storage refuses the table write that records the
  end, as CF-FT9 does. It then refuses every delete of the call's
  record (`fcall:`), so the call is not forgotten. Its caller hears
  `Unconfirmed`.
- The function object is evicted, then loaded at once by another call.
  The test function records each run, and a run again is held.

Before the fix, the call ran again: fail-first, 1 run again. The run
started as the caller's lease lapsed, about 10 s after the caller heard
its end. The object's alarm started the kept call, and the lease check
fenced it a few ms later. So the run again had its effects for up to
`CALLER_LEASE` plus 2 s after the end was heard. On Cluster, ticket
505's caller's record stops such a run as it arrives. That is a
decision 391 difference.

### The fix (decision 1093)

- Before the end of a call over a request goes to its caller, the
  function object stores that end with its run (`heardKey`,
  `fheard:<handle>`, in `fnHeard`). A refused store is tried again,
  as the end's send is, and the caller hears the end only once it is
  stored.
- `fnStart` does not run a kept call whose end was heard. It forgets
  the call and keeps that end for a caller that reconnects. A refused
  forgetting leaves the call kept, and it is looked at again.
- `fnForget` deletes the mark with the call.
- The cost is one more storage write per call over a request. Durable
  Objects hold the end's answer until that write is durable.

After the fix, CF-FT15 asserts no run again at all, and that the call
is forgotten. It waits past the moment the old code ran the call again
(`CALLER_LEASE` plus 2 s).

- Mutant `heard-runs-again` (`test/function-table-mutants.mjs`):
  `fnStart` ignores the mark. CF-FT15 catches it.
- Mutant `fn-call-unfenced` (`test/reconnect-bounds-mutants.mjs`):
  `checkLeases` never fences a kept function call. CF-FT15 no longer
  reaches the fence, so RB-CF3 judges it: that check is the one that
  reaches a function call's fence.

### Golem: no counterpart on main

- On main, Golem's only table of calls by key is an actor's (core's
  `host.ts`, decision 780). It lives in the actor agent's state. That
  state is Golem's durable memory, written with the turn that ends the
  invocation, so no store write of the end can be refused, and the
  shape's first step cannot happen. `FN_END_REFUSED`, `fnShardOf` and
  a function's table are absent from `src/shem-golem.ts` at main.
- A turn cut by a crash is replayed by Golem from its oplog, so the run
  is the same run, not a new one. Its end was recorded in the state
  that the replay restores.
- This was settled by reading, as the ticket's plan allows.
- Ticket 118's F4, not on main (branch `f4-land5`), adds a function's
  table on Golem with table agents. There, `tEnd` can fail, and its
  callers hear `Unconfirmed` (`FN_END_REFUSED`). When F4 lands, the
  same question stands for its table. That belongs to F4's landing.

## Log

- 2027-01-01: filed by agent-459 from ticket 505, at the
  coordinator's request (decision 391).
- 2027-01-01: closed by agent a823, decision 1093. Cloudflare: a call
  whose end its caller heard is not run again (CF-FT15, fail-first;
  mutants `heard-runs-again` and `fn-call-unfenced`). Golem at main
  cannot reach the shape.
