---
id: 478
title: "Cluster: a runner whose writing connection is gone keeps its shards while its process lives"
state: open
kind: bug
area: [provider-cluster]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 474 makes a file's writing connection gone when its worker does
not answer a call in time: every later call on it fails at once, naming
it. The store then fails, and so does every lock operation of a runner
on that file. Nothing hangs, and no call is given a stale answer.

But the runner's shards do not move. On one node a runner's life is its
process's (ticket 123): another runner judges it by its process id and
start time, not by its lock rows' age. A runner whose connection is
gone cannot write again, so it cannot release its shards or remove its
identity row, and its process lives on. Every other runner judges it
alive and never takes its shards. Its entities stay unreachable until
the process ends.

Ticket 474's plan asked that "another takes its shards within the
lease". That assumed a time lease, which decision 123's judge by process
replaced. So it is split out here: it needs a choice, not just a fix.

## Options

1. Stop the runner, then release its shards and its identity row
   through a fresh writing connection (a new worker), made off the loop.
   If that write commits, the shards move at once. If the file stays
   too busy for it, the shards stay held, as for any live runner on a
   busy file (ticket 123).
2. Reopen the writing connection and keep the runner: a worker that
   failed to answer is one fault, not the process's.
3. Judge a runner dead when its process lives but its lock rows are
   past the lease. This undoes ticket 123: a slow file is judged a dead
   runner again.

Provisional default: option 1. It keeps ticket 123's rule, and ends
the runner whose store failed, as ticket 474 asked.

## Done when

A runner whose connection is gone stops. Another runner holds its
shards within a stated bound once the release commits. A fail-first
two-process test checks this, a mutant is caught, and the guide says
what follows a gone connection.

## Log

- 2026-12-31: filed from ticket 474, whose runner clause conflicts with
  ticket 123's life by process.
