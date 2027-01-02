---
id: 643
title: "Cluster's LO5: a shard's first refresh on a free file answered it gone"
state: open
kind: bug
area: [shem-cluster, tests]
assignee: null
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Found in ticket 592's landing rows: the Cluster `npm test`, run under
Cluster's lock at width 28, at 592's branch head 494f1be0f, from
05:29 to 06:39 on 2027-01-02. Meanwhile the Console's properties ran
their web on Firefox tier on the same machine. lock-ops failed one
case, LO5:

```text
not ok - LO5 on a free file, where a statement ends as it is made,
refreshes go on renewing: a shard refreshed each second stays held
past its lease
  Cause([Die(AssertionError [ERR_ASSERTION]: shard 7 answered gone
  1 s after it was taken, refreshed each second
  + actual - expected

  + []
  - [
  -   'default:7'
  - ]
  )])
releasing 1 shard(s) of localhost:1 failed (their locks lapse within
the lease): effect/sql/SqlError: Failed to execute statement
```

(Lines wrapped here; the kept log has them whole.)

Every other lock-ops case passed in the same run, LO7 and LO11 (a
refresh under queued work and under loop stalls) among them. The run
kept its folder at
`/Users/john/.shem-test-failures/test-2027-01-02T11-37-33-595Z-wQRN4q/`
(`lock-ops.log`, copied here as
`code/shem-cluster/evidence/ticket-643/lock-ops.log.gz`). The suite's
full output is
`/Users/john/.tmp/t127/rows/l592/cluster-test.log`.

What the test says (read, `test/lock-ops.ts`): LO5 takes shard 7 on a
free file, then refreshes it each second (`INTERVAL` 1000 ms) for
twice the lease (`LEASE` 6000 ms), and asserts that each refresh
answers it held. The message's "1 s" is `i + 1` for `i = 0`, so the
refresh that answered it gone was the first, made at once after the
take, before any sleep. That is a reading of the code, not measured
in the run: the test records no times.

Not known: why a refresh made right after a take, on a file no other
process holds, answered the shard gone. No known-fail entry or open
ticket held LO5 (`/Users/john/.tmp/t141-tools/cluster-known-fail.txt`
lists only LO7 of lock-ops). The release error after it may be LO5's
scope ending, or LO6's start; the log does not say which.

Two open tickets change lock refresh, and either may turn out to fix
this failure, or to cause it, once it lands:

- Ticket 584 (agent a19f): FW1/FW2, a runner's renewal of its locks
  during and after a frozen writer's hold.
- Ticket 623 (agent a7ea): a caller's lease renewal reads its lease
  off the event loop.

Ticket 592's diff does not reach it (read): it changes only the
fenced store's `save` and `remove`, plus a test-only `refuse` hook
that `self-retake-run.ts` alone sets. LO5 makes no store write, only
`refresh`, `release` and the take.

## Plan

1. Record each LO5 refresh's start, end and answer, and the lock row
   it read, so a failure says which step answered it gone.
2. Run lock-ops through the runner beside the suite's load until it
   fails again, or until 584 and 623 land, then judge it against
   them.
3. Fix it by its cause, with a check that fails without the fix.

## Done when

LO5's failure is explained by its recorded times and fixed, or shown
to be the cause or the fix of 584 or 623.

## Log

- 2027-01-02: filed from ticket 592's landing rows, by the
  coordinator's direction, before 592 lands naming it.
