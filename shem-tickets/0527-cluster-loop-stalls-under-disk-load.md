---
id: 527
title: "Cluster: the event loop stalls for up to half a second under disk load, not from the writer's statements"
state: open
kind: bug
area: [cluster]
assignee: agent-ae3e45c1ff0b4a32a
created: 2027-01-01
updated: 2027-01-01
decisions: [1180]
resolution: null
closed_by: null
---

## Problem

Found in ticket 113's close (decision 1180). In ticket 113's measurement
(`/Users/john/.tmp/t127/m113/measure113.mjs`) on main (94411ca1e), a
Cluster host making 50 sequential calls beside 4 processes making synced
commits had one event-loop delay of 525.3 ms (p99 12.1 ms), and beside 8
one of 243.4 ms (p99 19.7 ms). The statements of the writing connection
that wait on the loop were at most 6.5 and 21.1 ms in those runs, and
every commit ran off it. So something else holds the loop for up to
half a second. Candidates, none checked: the main thread's read
connection, a synchronous file call, a garbage collection.

A stall that long on the loop would starve the suite's liveness checks
(heartbeats, lease renewals, silence deadlines), so it may be a common
cause of failures seen only under the suite's load.

## Plan

1. In the same loaded setup, take a sampling profile (`node
   --cpu-prof`, with the event-loop delay recorded by time) and find
   the samples at the longest delay; name the call.
2. Fix it by the cause, with a check that fails on main.

## Done when

The call is named with its profile, and fixed or filed with its owner.
