---
id: 490
title: "Golem: the pool part's run-agents-seen failed on main, a page of the agent listing unanswered in 30 s"
state: open
kind: bug
area: [provider-golem, tests]
assignee: agent-a823b6689371f217e
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 481's chunk p1 ran the pool part alone as its control, on main
4d8006d8b, on a fresh Golem server of its own
(`SHEM_GOLEM_PARTS=pool node scripts/per-part.mjs`, under the suite
lock, 03:18 to 04:04). Every check of the part passed but one:

`not ok - run-agents-seen: the listing of
01a2d054-2150-7ab3-88bb-8c73bd64e5cb got no answer: TimeoutError: The
operation was aborted due to timeout`.

`scripts/run-agents.mjs` lists the run's agents at its end, a page of
500 at a time (`/v1/components/<id>/workers/find`, `precise: true`),
each page bounded at 30 s; one page took longer. The part makes many
agents (its peak RSS was 46.9 GiB, worker-pool's checks adding 22 GiB),
and the server's 1-minute load average was 10.4 to 42.2 over the run
(mean 17.8), other trees' suites running. So load or the listing's
size is suspected: unverified. Ticket 322 (closed) was this script's
earlier bound.

- The run's output:
  `/Users/john/.tmp/t126-logs/pool-490/control.out` (line 9032).
- Its server log:
  `/Users/john/.tmp/t126-logs/pool-490/control-server.log.gz`.

## Expected

The pool part's listing at its end answers within its bound on main, or
the bound is set from a measure of a page's time at the part's size.

## Plan

- Read the server log for the listing's requests at the run's end: how
  long each page took and how many agents it returned.
- Measure a page's time on an unsaturated run of the pool part, then
  fix the bound or the listing from that measure, with its check.

## Done when

- The cause is named from the logs and measure, and the pool part's
  control passes run-agents-seen. Ticket 481's pool chunk waits on this
  ticket.
