---
id: 623
title: "Cluster: a caller's lease renewal still reads its lease on the event loop, and stalls it up to 502 ms under disk load"
state: open
kind: bug
area: [provider-cluster]
assignee: agent-459
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 577 moves Cluster's background reads off the event loop: the
protocol renewal, the lease watch and the `ShemCall` entity's read of
a call's record. Ticket 527's profile was rerun on 577's build
(1bd5ef2c1) under Cluster's lock, runs 4a, 4b, 8a and 8b (4 and 8
loaders), on 2027-01-02. It shows:

- No stall over 50 ms from any of the reads 577 moved. Before 577,
  the same four runs had 18 read stalls. 13 came from those callers
  (dist lines 610, 1356 and 1406 of the measured build), up to 383 ms.
- 12 read stalls, all from one caller that 577 did not move: the
  caller's lease renewal, `renew` in `shem-cluster.ts`. Each lease
  `o` this process holds is read with `store.load(leaseKey(o))` on
  the loop, to see whether the lease was lost. The stalls were 501.8,
  291.4, 146.1, 128.3, 97.0, 94.2, 85.0, 73.9, 72.0, 65.8, 54.2 and
  53.8 ms.
- Before 577 the same read had 5 of the 18 read stalls (dist line
  1326, up to 217.2 ms). Inference, not shown: with the other reads
  off the loop, this one now meets the slow pages alone.
- The 2 write stalls (178.3 and 107.4 ms) are the writing
  connection's, ticket 526's, as before.

Kept in `code/shem-cluster/evidence/ticket-623/`: the four runs'
`stalls-577-*.txt`, `classify.py` (each stall over 50 ms outside module
loading, classed by its stack and its calling line) and
`classified.txt` (its output, over 527's runs and 577's). The rerun's
whole output is in `/Users/john/.tmp/agent-459/t577/m527/`.

## Expected

No store read in Cluster's runtime fibers blocks the event loop.
Ticket 527 closes once the profile shows no read stall.

## Plan

- Read the lease in `renew` through 577's `loadLater`, as `watchLease`
  does. It must stay exact: the renewal compares what is committed with
  what this process last wrote, and a write still waiting is already
  skipped (`store.waiting`).
- Fail-first: hold the read in the worker and show the loop free, with
  a mutant that puts the read back on the loop.
- Rerun 527's profile and expect no read stall.

## Log

- 2027-01-02: filed by agent-459, from ticket 577's rerun of 527's
  profile.
