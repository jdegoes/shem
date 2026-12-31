---
id: 325
title: "Cluster: a runner holds none of its assigned shards for 90 s"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-29
updated: 2026-12-30
decisions: [867]
resolution: null
closed_by: null
---

## Problem

The kill tests' control (`test/shards.ts`, `shardsShared`) waits for
the runners to hold the shards as the assignment gives them before a
test begins. In four verdicts, one of three runners held none of its 150
shards when the control's gate ran out, the other two holding theirs:

- s142h (ticket 142), ticket31: "the control: the runners never held
  the shards as assigned in 96773 ms (104 not yet): localhost:23100 150,
  localhost:23101 150, localhost:23102 0".
- s143t (ticket 143), ticket27: "... in 93271 ms (110 not yet):
  localhost:39020 150, localhost:39021 0, localhost:39022 150".
- s314o (ticket 314), audit4-end-kill: "... in 93680 ms (104 not yet):
  localhost:28540 150, localhost:28541 0, localhost:28542 150".
- s314o, t314-outbox-kill (cut-handle-w5): "... in 95587 ms (103 not
  yet): localhost:23720 150, localhost:23721 0, localhost:23722 150"; the
  section logs "Shard lock storage is unhealthy" at 23:24:38.441 and
  "has recovered" 1.2 s later.

The first two ran without ticket 314's code. The way was listed under
ticket 85 (fixed bounds under load) for audit4-end-kill, ticket27,
ticket27-end, ticket28, ticket30 and ticket31.

## Expected

A runner that is up takes the shards the assignment gives it within the
gate derived for the storage, or the failure names why it did not.

## Notes

- Not a fixed bound under load (ticket 85): a runner holding 0 of 150
  shards for over 90 s, while its two siblings hold all of theirs, is a
  fault of its own (the coordinator, 2026-12-29).
- Unverified: ticket 317's shard lock refresh, timing out shorter than a
  statement under a stall, may release or never take a runner's shards.
  317's step 2 (event-loop lag against statement waits) examines this
  ticket's runs too; ranked with 317.

## Log

- 2026-12-29: filed from s314o (the coordinator: its own ticket, not
  ticket 105 or 85). Cluster's known-fail list names the control's words
  ("the control: the runners never held the shards as assigned in \d+ ms")
  under this ticket for audit4-end-kill, t314-outbox-kill, ticket27,
  ticket27-end, ticket28, ticket30 and ticket31, by its words only: any
  other failure of these files holds.
- 2026-12-30: a related way, filed as ticket 407: ticket27's control found
  no call ran on a child runner under saturated storage (t315-land16).
