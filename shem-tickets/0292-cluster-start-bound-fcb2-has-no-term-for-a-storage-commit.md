---
id: 292
title: "Cluster: start-bound's FCB2 judges a call's start lag against a first-call bound with no term for a storage commit"
state: open
kind: test
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-28
updated: 2026-12-28
decisions: [799, 837]
resolution: null
closed_by: null
---

## Problem

At ticket 118 F2's verdict run 14 (2026-12-28, 06:32), FCB2 in
`code/shem-cluster/test/start-bound.ts` failed: "a call took 39918 ms,
past the bound of 37000 ms". The check kills a child runner, makes 24
calls, and asserts the longest took less than the first-call bound
(`startBoundOf`). That bound counts Cluster's configured steps (shard
lock expiry, health checks, refreshes, polls) times a factor, and has no
term for a storage commit, which nothing bounds. In the same minute the
disk stalled: ticket31's storage probe measured a worst commit of
9150 ms (ticket 291). On main the same morning the file passed.

This is the fault class of `trigger-at-kept` (ticket 284): a check that
judges by elapsed time against a bound that leaves out a term no source
bounds.

## Expected

FCB2 judges by state: every call starts and answers once the killed
runner's shards are taken, and the start lag is reported, not compared
with a bound that leaves out storage.

## Plan

- Judge FCB2 by what happened: each call answered, each one on the
  killed runner's shards after those shards were taken. Report the lag
  against the bound, and against the storage probe's commits, without
  failing on time alone.

## Done when

- FCB2 judges by state, with a mutant that fails it in its own words (a
  call that never starts), and the bound no longer decides it.
