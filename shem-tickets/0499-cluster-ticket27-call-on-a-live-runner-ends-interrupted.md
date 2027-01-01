---
id: 499
title: "Cluster: ticket27 sometimes ends a call interrupted whose run was on a runner still alive"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

`test/ticket27.ts` fails now and then with "Fwd aN.relay, not on r1,
ended interrupted": a call whose run was on a runner that was not
killed heard interruption, not its run's result. Seen on main's code 1
of 10 runs (ticket 477's fix disabled in the build, load 11 to 17),
and in runs with ticket 477's fix.

In one traced run (`/Users/john/.tmp/agent-459/t477/ticket27-stop-trace.log`,
run 2, with the output `ticket27-with-fix-run2.log` beside it) the call
`a4`'s run was on r0 (elements `r0:...`), its function entity took an
end on r1 (so the entity was on r1 while r0's run went on), and its
actor ended the request interrupted, as for a later run heard, before
any stop made by ticket 477's fix. Unverified: whether the call's shard
moved between the two surviving runners while the run went on (a lease
lapsed under load, say), and whether interruption is then an answer the
check should accept.

## Expected

A call whose runner lives is heard as its one run, or the check says
why interruption is a correct answer there.

## Plan

- Trace the shard moves and the function entity's runs for such a call.
- Decide whether the check or the code is wrong.

## Done when

- The cause is shown by a test, and fixed, with a mutant caught.

## Log

- 2027-01-01: filed by agent-459 from ticket 477.
