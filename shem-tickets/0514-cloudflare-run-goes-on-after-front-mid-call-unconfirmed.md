---
id: 514
title: "Providers: does a call go on after its front's mid-call bound answers Unconfirmed? (RB-CF3's path)"
state: open
kind: question
area: [core, provider-cloudflare, provider-cluster, provider-golem]
assignee: agent-a823b6689371f217e
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

Found under ticket 507. On Cloudflare, RB-CF3 (`test/reconnect-bounds.mjs`)
shows this. A caller that cannot reach its function object for its
mid-call bound hears `Unavailable` (`Unconfirmed`, `ran: true`) from
the Worker. The call run again then goes on until its caller's lease
lapses and it is fenced, about 10 s later. That end comes from the
front, not the object. So ticket 507's mark (`fheard:`) is not stored,
and the run is not stopped when the caller hears it.

## The question, semantic first

Is an `Unavailable` `Unconfirmed` from a front's mid-call bound an end
the caller heard, after which no run may go on? Or is it "outcome
unknown", after which the call may still run, or go on, until it is
fenced?

Compare each provider's answer to the same bound:

- Cluster: a caller's record past its mid-call bound.
- Golem: a router's poll past its bound.
- Cloudflare: the Worker, RB-CF3.
- Memory and SQLite, where they have the bound.

## Expected

- If every provider lets the call go on after `Unconfirmed`, until its
  lease or fence, that is the contract. Record it (the guide and the
  website, where `Unconfirmed` is described), and close the ticket.
- If any provider stops the call, or they differ, it is a decision 391
  bug. Make them alike, with a test that fails first.

## Log

- 2027-01-01: filed by agent a823 at the coordinator's direction, from
  ticket 507's RB-CF3 observation. Taken after 507.
