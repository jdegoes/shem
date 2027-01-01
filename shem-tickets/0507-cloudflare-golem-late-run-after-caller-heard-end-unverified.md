---
id: 507
title: "Cloudflare and Golem: is a run again whose Effect-code caller heard the end stopped? (RAE3's shape, unverified)"
state: open
kind: bug
area: [provider-cloudflare, provider-golem]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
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

## Log

- 2027-01-01: filed by agent-459 from ticket 505, at the
  coordinator's request (decision 391).
