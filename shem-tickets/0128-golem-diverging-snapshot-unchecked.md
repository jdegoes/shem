---
id: 128
title: "No check catches Golem abandoning a pooled worker's diverging snapshot outside the restore check"
state: open
kind: test
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-24
decisions: [698, 699]
resolution: null
closed_by: null
---

## Problem

Golem 1.6.5 abandons a snapshot whose replay diverges from the oplog and
replays from an earlier one, or from the start, silently: the agent still
answers (decision 699, DR-5's finding). A pooled function worker snapshots
every invocation (decision 698), so one divergence makes its next resume
replay every run since the last good snapshot, up to `WORKER_RETIRE` runs,
and a suspended worker's cancel waits for all of it.

Only scripts/await-dropped.mjs's `await-dropped-restore` reads Golem's
recoveries ("Abandoning periodic snapshot", "Replay state"), and only for
its own rounds' workers. No other part looks.

Evidence: decision 699; the live mutant `restore-drops-winc`, which applied
and passed the old check,
/Users/john/.tmp/t32-env/helper-move/mut-restore-drops-winc-live.log:7235.

## Expected

A pooled worker's restore never diverges in any part, and a divergence is
named where it happens.

## Plan

Read the server log at each part's end for "Abandoning periodic snapshot"
or "diverged from the recorded oplog" naming any Shem agent, and fail
naming the agent and the snapshot's index.

## Done when

- Every Golem part runs the scan, and a server log not read fails it.
- The live mutant `restore-drops-winc`, run in a part other than shared,
  is caught by the scan's words.
- shem-golem's README names the check.
