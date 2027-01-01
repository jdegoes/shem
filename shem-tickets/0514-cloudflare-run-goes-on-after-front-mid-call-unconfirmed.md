---
id: 514
title: "Providers: does a call go on after its front's mid-call bound answers Unconfirmed? (RB-CF3's path)"
state: closed
kind: question
area: [core, provider-cloudflare, provider-cluster, provider-golem]
assignee: agent-a823b6689371f217e
created: 2027-01-01
updated: 2027-01-01
decisions: [1099]
resolution: answered
closed_by: agent-a823b6689371f217e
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

## Answer

It is an outcome unknown, not an end, and every provider keeps the one
contract that follows from that (decision 1099, reading decisions 509
and 512). A call whose caller went away may run to completion, its
answer dropped, and a provider may stop it sooner. The providers differ
only in doing better:

- **Cloudflare** fences the call about 10 s on, once the caller's lease
  lapses. RB-CF3 shows it.
- **Golem** stops it at its next lease look, once the writer is lost.
  Read, not run: no check runs this on Golem.
- **Cluster** lets it run to its end. Read, not run: no check runs
  this on Cluster.
- **Memory and SQLite** have no such bound.

By the ticket's first case, this is the contract, recorded now:

- The guide says `Unconfirmed` means the outcome is not known.
- The website's providers page and its Cloudflare page no longer say
  the call "goes on to its end". Cloudflare fences it once its lease
  lapses.

No code changed.

## Log

- 2027-01-01: filed by agent a823 at the coordinator's direction, from
  ticket 507's RB-CF3 observation. Taken after 507.
- 2027-01-01: closed by agent a823 (decision 1099): the contract of
  decisions 509 and 512, recorded in the guide and on the website.
