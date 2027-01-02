---
id: 641
title: "Golem: guest host calls take up to 8.6 s under a burst of 64 calls (G79), so a router's lease can lapse over one host call"
state: open
kind: bug
area: [provider-golem]
assignee: null
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 635's cause was a router's cancel look: a `search-oplog` host call
between two polls. During the flood of await-watch-reuse, 64 calls at
once, in ticket 118 F4's `f4-rr3` run, it took 8.6 s.

Across that run, 1,665 looks had a median of 44 ms and a p99 of 8.1 s.
The 20 looks over 8 s all began between 09:47:07.6 and 09:47:10.1, a
second into the flood. Other host calls stalled in the same window (5.5
s between two host calls of `ShemFunction("w-3-6-4")`), and the
executor's log rate fell to about a third.

The pace is Golem's, not Shem's. The report for John is G79 in
`~/Documents/golem-bug-reports-2026-12-16`, with the log window and the
look times in `evidence/G79/`. It has not been sent.

## Plan

- Shem does not emulate around it.
- Ticket 635 renews the router's lease right before each look and at
  once after it, and makes the first look later (at Golem's cleanup
  point). With that, the lease lapses over a look only when one host
  call takes longer than `CALLER_LEASE` (10 s). That case is left to
  Golem's pace, in ticket 634's class (wall bounds on Golem's pace).
- A call answered 409 interrupted because one host call of its router
  outlasted the lease is a known failure under load, named in the
  landing's commit message.
- Close this ticket when a Golem release fixes G79.

## Log

- 2027-01-02: filed by agent-aaa7914e7a311b36e, at the coordinator's
  word (635's ruling, part c); G79 written.
