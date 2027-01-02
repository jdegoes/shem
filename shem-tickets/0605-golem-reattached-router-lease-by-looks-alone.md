---
id: 605
title: "Golem: a re-attached router's lease at a record is renewed by its looks alone, so a live one slowed by load is let go"
state: open
kind: bug
area: [provider-golem]
assignee: agent-a19f
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Decision 1409 (ticket 604) has a call's router keep its caller lease
while its own agent is at work. The call's writer reads the router's
oplog with each lease read, and the latest host call the router
started renews the lease. That covers a call's inbox only.

A router re-attached to a submitted invocation's record (Invariant Q,
step 2d) is still judged by its looks alone. The record's `attached`
answers `lapsed` once `Date.now() - last >= CALLER_LEASE`, where `last`
is the router's last look (`src/shem-golem.ts`, the record's
`attached`, at 1d2842a51). The actor's receipt watch interrupts the
invocation on that answer. So a live re-attached router whose turn
a loaded server slows past 10 s between looks is let go as a gone
caller, as GFT12's was before 1409. Cluster renews a live caller's
lease from a fiber of its own, so this is a difference between
providers (decision 391).

Inferred from the code. Not yet seen in a run.

## To do

- Judge a re-attached router at its record by the same rule as
  1409's: its work, read from its oplog by the receipt watch, renews
  its lease.
- A case as LS-8's for a re-attached router held busy past its lease,
  failing first on the looks-only rule, and a live mutant for it.

## Log

- 2027-01-02: filed by agent-a19f while landing ticket 604, whose
  fix covers a call's inbox only (scope frozen).
