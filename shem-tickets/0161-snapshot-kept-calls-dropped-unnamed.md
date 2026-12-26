---
id: 161
title: "A snapshot from before decision 796 loses its calls kept by key, none named"
state: open
kind: bug
area: [core, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-25
updated: 2026-12-25
decisions: [570, 714, 780, 796]
resolution: null
closed_by: null
---

## Problem

Ticket 118's stage 2 (decision 796, 10fcd8fb) moved the calls an actor
keeps by key from its snapshot's `kept` (decision 714) to `running`
(the calls under way) and `table` (the calls it ended).
`ActorHost.restore` (`code/shem/src/shem/internal/host.ts`) now reads
only `running` and `table`. A snapshot written before decision 796
still loads, because the actor's state is kept, but its `kept` is not
read, and nothing names what is lost:

- an ended call kept by its key: the same key after the upgrade runs
  again;
- a call under way with callers attached by its key: the call runs on,
  but its attached callers are no longer recorded, so they never hear
  its end from it. Only their own leases end their wait.

This holds on every provider that keeps snapshots across a Shem
upgrade: SQLite (`ShemProvider.persistent`), Effect Cluster, Cloudflare
and Golem. On Cluster, stage 3 of ticket 118 moves the protocol to 5,
so the loss falls at a protocol boundary. But decision 570's boundary
names each piece of work it drops, and this one is dropped without a
word. Found while writing that stage.

## Expected

Work dropped across the change is named, as decision 570 names a
boundary's: each dropped record is logged with its actor, method and
key. And where a caller attached by key waits, it ends `Unavailable` by
name, not by its lease running out. No migration code (the working
rule): the old records are dropped, not converted.

## Plan

In `ActorHost.restore`, a snapshot that holds `kept` logs each record
it does not read (`transport.defect`, or a warning on the provider's
log), and tells each attached caller of a call under way that it is
`Unavailable` (`ProtocolRefused` on the providers that have protocols).
Then a check per provider restores a snapshot with `kept` and reads
the lines and the callers' ends.

## Done when

- `ActorHost.restore` names every `kept` record it drops, and ends each
  attached caller by name.
- A core check (memory and SQLite) and the providers' boundary checks
  (Cluster's `test/protocol-boundary.ts`, and Cloudflare's and Golem's)
  restore such a snapshot and see both.
- The guide and each provider's boundary notes say what is lost.
