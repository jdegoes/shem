---
id: 34
title: A receipt's record keeps every element a long stream emits, so one record grows without bound
state: open
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-15
updated: 2026-12-15
decisions: [391]
resolution: null
closed_by: null
---

## Problem

A submitted invocation's record keeps every element the invocation has
emitted, so that an attach, made any time, hears the stream from its
start. Ticket 32 bounds how long a record is kept (while the invocation
runs, and for the retention after its end), but it does not bound how
much one record holds. A streaming method that runs for days and emits
steadily, submitted once, has a record whose element count, and so its
storage, grows for as long as it runs. This is true on every provider:
memory and SQLite keep the elements in the record's entry (`~receipt/`),
Cluster under `~call/<handle>/`, Cloudflare under `rel:<handle>:`, and
Golem in the record's inbox agent.

## Expected

Bounded storage for one record, however long its invocation streams,
with what an attach hears stated exactly: the same on every provider.

## Plan

A design decision first (John's), semantics first. Candidates: a bound
on the elements a record keeps, past which the oldest are dropped and
an attach hears it began late (a marker, or a typed error for the lost
prefix); or no elements kept for a receipt at all, an attach hearing
only those emitted while it is attached, and the end. Then the same on
every provider, with a test that a record's storage stays bounded over
a stream of N elements.

## Done when

The chosen rule is in the guide and on the website, every provider
keeps it, and a test on each shows a long stream's record bounded.

## Log

- 2026-12-15: opened from ticket 32, which bounds how long a record is
  kept, not how much it holds (left out of its scope).
- 2026-12-15: renumbered from 33 (33 went to memory and SQLite
  passivation).
