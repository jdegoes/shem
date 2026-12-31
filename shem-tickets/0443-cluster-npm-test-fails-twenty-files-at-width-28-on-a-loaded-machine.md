---
id: 443
title: "Cluster: npm test fails the same 20 files at width 28 on a loaded machine, runner HTTP calls timing out"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

Cluster's `npm test` (`code/shem-cluster`, `test/run.mjs` at width 28)
fails the same 20 files in every run on John's machine on 2026-12-31.
That includes ticket 305's branch alone on main 71afbec3c (10:07 to
10:35 EST), with no other Cluster suite running:

```text
FAILED: 22 failures in test (113 files, 442 s, width 28)
```

The files: adversarial66, adversarial67, audit4-end-kill,
gates-derive, held-bound-http (hung), lock-ops, pre-read (hung),
shard-move, sqlite-one-writer, start-bound, store-busy, ticket21,
ticket25, ticket27, ticket27-end, ticket28, ticket30, ticket31,
ticket32 and ticket71. The other two failures are a file's leftover
TMPDIR files and close-frozen's `refusal-skips-then` (ticket 393).
Earlier runs that day, on the 386 stack's tree and on main d6a76039a,
failed the same set.

The words are runner HTTP calls that get no answer, and runs with no
runner:

```text
ADV67-1: plain: timeout after 3000 ms, 0 bytes in 6892 ms: "";
  doubled: timeout after 3000 ms, 0 bytes in 7406 ms: ""
T71-CL1: POST :39621/t71counter/...: The operation was aborted due to
  timeout
ticket 21 (Cluster): it ran with no runner
```

The kept failures are in
`~/.shem-test-failures/test-2026-12-31T15-28-04-848Z-pMSBHN`.
adversarial67 and ticket21 pass alone through the runner (3 ok in
14 s). The machine was loaded but not idle-bound: a load average of
about 23 on 32 cores, `fseventsd` at about 120% CPU, VMs and other
sessions' suites. Main's suite is red there. This is a defect, not
noise (the coordinator, 2026-12-31).

## Expected

Cluster's `npm test` passes at its own width on a loaded machine, or
fails with words that name what it waited on. A runner's port answers
within its bound, or the test says why it did not.

## Plan

- Don't raise any bound (the coordinator).
- Find why a runner's HTTP port gives 0 bytes for over 3 s at width
  28: event-loop stalls in the runner process, the shared SQLite file,
  or the number of child processes at once.
- Fix the cause, and check it by a run of the whole suite at width 28
  under the same kind of load.

## Done when

- Cluster's `npm test` passes those 20 files at width 28 on a loaded
  machine, its bounds unchanged, with the cause named in this ticket.

## Log

- 2026-12-31: filed at top priority, taken after agent ae3e45's
  landings and before ticket 421 (the coordinator).
