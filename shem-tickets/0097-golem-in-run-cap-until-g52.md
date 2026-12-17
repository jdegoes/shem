---
id: 97
title: "Golem: raise IN_RUN_CAP to the watch's cap once Golem resumes a suspended agent awaiting a promise (G52)"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [503]
resolution: null
closed_by: null
---

## Problem

A TODO for a Golem bug (decision 503). A function worker's in-run watch (its
watch fiber, and `releaseWhenRead` in `src/shem-golem.ts`) caps its backoff
at `IN_RUN_CAP`, 8 s, under Golem's `suspend.suspend_after` of 10 s. Golem
1.6.4 suspends a durable agent whose fiber sleeps longer while its run awaits
a promise, and never resumes it (G52 in the Golem bug-report package), which
left workers holding their callers' inboxes for good.

What users see: nothing, but a worker watched for N minutes makes about 7.5
looks a minute instead of the actor watch's backed-off O(log N + N/60).

## Done when

- G52 is fixed in the target Golem and its repro passes.
- `IN_RUN_CAP` equals `WATCH_CAP`, and watch-pace-check's cap rule is
  updated to match.
- A worker watched N minutes gets O(log N + N/60) looks.
