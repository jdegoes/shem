---
id: 180
title: "Cluster: ticket71's T71-CL1 decides a runner's answer by a 15 s request window, not by its state"
state: open
kind: test
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-28
decisions: [867]
resolution: null
closed_by: null
---

## Problem

`test/ticket71.ts` (decision 810, ticket 143) aborts every request
past `REQUEST_MS = 15_000` and fails the check by the request's
name. Its header calls this "no step races the clock": k requests in
a row end within k × REQUEST_MS or fail.

That is still a wall-clock window. Under load a runner can take longer
than 15 s to answer one request while the law holds, and the check
then fails. That breaks the rule that a check decides by an exact
observation of state, never by a timer.

Evidence, from 171's core-judge landing on 2026-12-27 (tree
`landmx`, whose `code/` differs from main's only in core's
`test/mutant-run.mjs`, which ticket71 does not load):

- mx-land6 at 08:47: `POST :22281/t71counter/arg:{"start":1000}/get:
  The operation was aborted due to timeout`. ticket71 took 31.3 s,
  longest silence 26.8 s, at width 28.
- The rerun at 09:11: the same request on port 27721, aborted the same
  way. ticket71 took 30.9 s, longest silence 24.8 s.

The other Cluster files passed or failed only within their known set.
(audit6-stall failed once, at 08:47, and passed in the rerun.)

## Expected

T71-CL1 decides each step by the state it checks. A request that is
still pending is waited for while the runner is alive and the
request's effect is not yet observable. A request is never failed
because a set time has passed.

## Plan

1. Find which `get` waits, and on what (a restart, the shard's
   acquisition, a SQLite lock), from the failure's log
   (`~/.shem-test-failures/test-2026-12-27T14-11-34-698Z-mN3rIS/ticket71.log`).
2. Replace `AbortSignal.timeout(REQUEST_MS)` with a read of what the
   request waits for (the runner's shard assignment and its lease, or
   the timer's row), or with a gate the check opens. Keep the
   suite's hang deadline as the only bound on a request that never
   answers.
3. Derive `CANCEL_LEAD` from that read, not from 2 × REQUEST_MS.
4. Add a mutant: a runner that never answers `get` fails T71-CL1 by
   name through the hang deadline, not through a window.

## Done when

- `ticket71.ts` has no request window, and its leads are derived from
  state.
- T71-CL1 passes at width 28 in Cluster's npm test, and its mutant
  fails it with a recorded exact set.
- `ticket71` is removed from
  `/Users/john/.tmp/t141-tools/cluster-known-fail.txt`, where it is
  listed with this ticket's number until then.

## Log

- 2026-12-27: filed from 171's core-judge landing. ticket71 is added
  to Cluster's known-fail list as ticket 180 until it is fixed.
- 2026-12-28: listed on Cluster's known-fail list until this ticket is
  fixed, by their words only (decision 867): ticket71's T71-CL1 (its
  timeouts and closed sockets). Any other failure of those files holds a
  verdict.
