---
id: 325
title: "Cluster: a runner holds none of its assigned shards for 90 s"
state: closed
kind: bug
area: [provider-cluster, tests]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-29
updated: 2026-12-31
decisions: [867, 1035]
resolution: fixed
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
- 2026-12-31: re-scoped and fixed (agent ae3e45, moved from a823's
  chain by the coordinator). The runner holding none had never started.
  - Every kept failure with the control's words (44, 16 to 30
    December, `~/.shem-test-failures`): the runner holding none is a
    child, its siblings hold exactly 150 each (the two-runner ring:
    it never entered it), and in 41 of 44 it never logged "Listening
    on". The "unhealthy" line quoted above is a sibling's, recovered in
    1.2 s; ticket 317's refresh lead does not fit (an overrun refresh
    marks the locks unhealthy and they are retaken within seconds).
  - The cause, reproduced offline on main's build: another process
    holding the file's write lock (`BEGIN IMMEDIATE`) for 8 s while
    `ticket27-runner.js` starts; at 5.3 s the child exited 0 with no
    output. Its host's Layer runs Effect Cluster's runner storage
    migrations in a write transaction (`Effect.orDie`); Shem's
    statement loop gives a busy file `BUSY_TIMEOUT` (5 s), then fails;
    the children start with `Effect.runFork(Layer.launch(...))`, which
    reports nothing.
  - Ruled by the coordinator: a host's start follows the same busy rule
    as every statement (decision 1035, provisional); a fixed 5 s under
    load is ticket 85's class. Shem's own entry points already report a
    failed start (checked: `shem serve` with a Layer that dies says
    "the application did not start: ...", exit 3; Cluster's
    `src/main.ts` under the same held lock prints the
    `LockTimeoutError` and exits 1).
  - Fixed, the part that is this ticket's own (the failure names why):
    `test/child-runner.ts` `runChild` starts the six child runners
    (ticket27, deploys, fencing, start-bound, audit4, ticket32): a
    failure that is not only an interruption is written to stderr
    (`runner <name> failed: <cause>`) and beside the file, and the
    process exits 70. `shardsShared`'s failure names, for each runner
    holding none, why (`runnerState`): `failed: <cause> <- ... <-
    Error: database is locked`, else `not registered`, or `registered,
    heartbeat <n> s ago`.
  - `test/ticket325.ts`: CR325-1 (a held lock: the child exits 70
    naming it, and the control reads it) and CR325-2 (a runner never
    started is named `not registered`, beside a registered one).
    `test/ticket325-mutants.mjs`: `failure-unsaid` caught by CR325-1,
    `state-unnamed` caught by CR325-2, each exactly.
  - The known-fail entries listed under this ticket move to ticket 85
    in the new named words (a runner holding none `failed: ...
    database is locked`); a runner holding none in other words holds.
  - The probe answering `refresh([])` as a failure before the first
    heartbeat (a sibling's spurious "unhealthy" line) is filed as its
    own ticket, 423 (landed on main).
