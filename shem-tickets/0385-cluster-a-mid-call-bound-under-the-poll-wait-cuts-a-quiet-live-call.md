---
id: 385
title: "Cluster: a midCallBound under the poll's 10 s wait cuts a quiet live call"
state: open
kind: bug
area: [provider-cluster, docs]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [596]
resolution: null
closed_by: null
---

## Problem

`ShemCluster.host`'s `midCallBound` takes any duration greater than zero
and at most 15 minutes (MCB3 in `test/mid-call-bound.ts`). A poll of a
live call waits up to `POLL_WAIT` (10 s, `src/shem-cluster.ts`) for news
before it answers. The bound counts from a poll's send, so a bound
under `POLL_WAIT` ends a call that is live and merely quiet.

Seen on 2026-12-30, in ticket 392's probe
(`test/start-bound-app.ts`'s `sbrun.hang`, which starts and never
answers). The child runner was alive and held every shard, and the
caller's bound was set to 6 s. The call ended after 6.7 s:

```text
sbrun: Unavailable: the actor sbrun (no runner answered the call for
6 s, its mid-call bound (6 s): no runner holds its shard: ...)
```

The detail says no runner holds the shard. The runner was there.

MCB2 uses a 6 s bound too, but it kills the runner, so it never meets
the case.

## Expected

A `midCallBound` under the poll's wait is refused when `host` or
`runner` is built, by name and with the poll's wait in its words: a
loud defect, never a quietly cut call (the coordinator's ruling,
2026-12-30).

## Plan

- Refuse such a bound in `host`'s and `runner`'s options, beside the
  checks MCB3 makes.
- Move MCB2's 6 s bound past the poll's wait.
- Land in ticket 384's commit, with its check.

## Done when

- MCB3 refuses a bound under the poll's wait, naming it.
- The Cluster README, the guide and the website say the least bound.

## Log

- 2026-12-30: the coordinator ruled the bound refused at construction,
  and the fix folded into ticket 384's commit.
