---
id: 570
title: "Console: the actor list and counts read each type one after another"
state: open
kind: bug
area: [console]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

`LoadActors` (`src/core/actor-list.ts`) and `ActorCounts`
(`src/core/frame.ts`) read the connection's types serially: each type's
first page waits for the one before it. Against a remote server, with a
round trip of R, the list's first frame waits at least one round trip
per type, N × R, and the counts another N × R. It happens again at
every reload. This predates ticket 520, which kept the order (ticket
569's Log).

## Expected

The types' first pages are read concurrently, with a bound (for
example 8 at once), so the chain is one page per type in depth, not N.
Each type is still read and reported on its own (decision 1266), and
the rows keep the connection's order of types. `MAX_ROWS` and
`MAX_COUNTED` still bound what is kept, and the `more` and `capped`
notes stay the same.

## Done when

- Fail-first, on main: an integration case over a server that counts
  requests and answers each after a fixed delay asserts the longest
  chain on the list's read and on the counts' read: 1 request deep for
  the types' first pages, with N types. It fails on main with N.
- The list's rows, `more`, `unread`, and the counts' `capped` and
  `unread` are unchanged over the unit and integration cases that
  cover them today.
- Unit, integration, web, tui and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.

## Log

- 2027-01-02: filed by the console lead from ticket 569's code read. It
  doesn't explain 569's Intel start. The timing test's server is local,
  where the chain costs under a millisecond.
