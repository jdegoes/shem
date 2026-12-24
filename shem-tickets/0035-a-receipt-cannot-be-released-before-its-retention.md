---
id: 35
title: A receipt cannot be released before its retention passes
state: open
kind: feature
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-15
updated: 2026-12-15
decisions: [391]
resolution: null
closed_by: null
---

## Problem

Ticket 32 keeps a submitted invocation's record while the invocation
runs and for the retention (`ShemProvider.ReceiptRetention`, 24 hours
by default) after its end, then deletes it. A program that has heard
what it needs from a receipt cannot say so: its record stays the whole
retention. One that submits many calls and attaches each at once keeps
a day's worth of records it will never read again. This was option C of
ticket 32's research (`research/shem-receipt-retention.md`), left for
later.

## Expected

A way to release a receipt's record early (say `Invocation.release`,
and an HTTP route for it), whose laws are stated: what an attach after a
release answers (ReceiptNotFound, as after the retention), whether a
release of a running invocation interrupts it or only forgets it, and
that a release is idempotent. The same on every provider.

## Plan

A design decision first (John's), semantics first: the operator's name
and form (beside `attach`), its laws, and its HTTP route. Then every
provider deletes the record as its retention does, with a test that an
attach after a release fails with ReceiptNotFound and the store keeps
nothing of the record.

## Done when

The operator is in the guide and on the website with its laws, every
provider keeps them, and a test on each shows a released record gone.

## Log

- 2026-12-15: opened from ticket 32 (option C of its research), which
  chose the retention alone for now.
- 2026-12-15: renumbered from 34 (33 went to memory and SQLite
  passivation, so 33 became 34).
