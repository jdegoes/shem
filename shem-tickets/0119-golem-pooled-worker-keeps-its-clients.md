---
id: 119
title: "Golem: a pooled worker keeps its RPC clients across calls, instead of building seven per call"
state: open
kind: improvement
area: [provider-golem]
assignee: unassigned
created: 2026-12-21
updated: 2026-12-21
decisions: []
resolution: null
closed_by: null
---

## Problem

A pooled function worker on Golem builds its seven RPC clients (Sender,
claim inbox, pool inbox and the rest) fresh on every call. Each build is
four host calls (`get-environment`, `get_agent_type`, `wasm-rpc::new`,
`activate`): 28 of a price call's 63 host calls. Golem records each
`get_agent_type` answer, the agent type's full schema graph and up to
269 KB, in the worker's oplog. Measured by ticket 32's lead on
2026-12-21, on Golem 1.6.5:

- 285 oplog entries and 3.3 MB (as read back) per call, 2.34 MB of it
  host-call answers, mostly from client builds;
- about 3.3 KB per call once stored compressed;
- replay is flat at about 178 ms from 50 to 1000 calls, because Golem
  recovers from snapshots.

Ticket 32 bounds a worker's storage by retiring it after 1000 calls.
Keeping the clients would only lower the rate of writing, so it is an
optimisation, not a bound.

## Hazard

A snapshot cannot hold a client. After a restore, the replayed oplog
expects no client builds where a cache made none, and an empty cache
would make them. A worker's turn caches are turn-scoped for the same
reason (DR-5, fix 1). A safe form clears the cache at each snapshot
point. It must be shown that a full replay with no snapshot reaches the
same clearing point.

## Done when

- A pooled worker builds each client at most once between snapshot
  points, and a check counts the builds per call.
- A replay check, both from a snapshot and in full, passes with a
  mutant that keeps the cache across a snapshot and must fail.
- The per-call oplog size is measured before and after the change and
  recorded here.
