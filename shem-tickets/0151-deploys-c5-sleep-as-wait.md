---
id: 151
title: "Cluster: deploys C5 waits 300 ms for an actor's request instead of for the request, and fails under load"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-25
updated: 2026-12-25
decisions: []
resolution: null
closed_by: null
---

## Problem

`test/deploys.ts` C5 ("a method removed: its open invocation, and a
new call over HTTP, die with Unavailable; the rest goes on") fails
under load:

```text
AssertionError: an actor's open request of it
+ 'unavailable (not run): no such method hold'
- 'unavailable (ran): no such method hold'
```

Its setup submits `Holder.viaHold`, whose actor then requests `hold` of
the counter "h", and then sleeps 300 ms before the deploy. A sleep is
not a wait for the request: on a loaded machine the request has not
reached the counter by then, and the open request is refused as "not
run" instead of "ran".

## Evidence

Found on ticket 113's stage B, and compared on main (stage A,
db4d461e) under the same load: 12 copies of `deploys` at once
(`SHEM_TEST_COPIES=12 node test/run.mjs test deploys`), twice each.

| Tree | Run 1 | Run 2 |
| --- | --- | --- |
| main, stage A | 12 of 12 fail C5 | 12 of 12 fail C5 |
| ticket 113 stage B (`t113-B2`) | 12 of 12 fail C5 | 10 of 12 fail C5 |

The failure is the same on both trees, so it is the test's, not stage
B's. Alone, deploys passes (13 of 13). In one full `npm test` of stage
B it failed, and in base's run it passed.

## Done when

C5 waits for the condition itself: the counter "h" serving the hold
request, observed and not slept for, with a deadline derived from what
it waits on. Twelve copies at once then pass.
