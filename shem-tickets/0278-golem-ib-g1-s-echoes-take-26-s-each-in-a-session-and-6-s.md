---
id: 278
title: "Golem: IB-G1's echoes take 26 s each in a session of all four input-bound checks, and under 6 s alone"
state: open
kind: test
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: []
resolution: null
closed_by: null
---

## Problem

`scripts/input-bound.mjs`'s IB-G1 sends `ibecho.pour` 10 elements of
1 MB each over HTTP and reads the 10 echoes. After its gate opens, the
echoes take very different times depending on how the check is run:

- In a session of IB-G1 to IB-G4, IB-G1 running first: 260 to 265 s
  for the 10 echoes, about 26 s each. That held in three runs on
  2026-12-27, ticket 111's ib-all4 and the controls of ib-mut3 and
  ib-mut5. In ib-mut5's control
  (`/Users/john/.tmp/agent-a823-logs/t111/ib-mut5/control.out`), the
  gate opened at 17:59:34.8 and IB-G2's first state was read at
  18:03:54.8. That session's server had first run the five mutants'
  sessions, each with its own deploy.
- IB-G1 run alone, traced, on a fresh server after the warm-up: 56 s
  for the 10 echoes, at most 7.0 s apart (2026-12-27 18:49:13 to
  18:50:09 UTC). Every oplog was kept, in
  `/Users/john/.tmp/agent-a823-logs/t111/ibg1-measure/`; its
  `ibg1.out` has the client's receive times.

In ticket 111's verdict f111c (2026-12-27), IB-G1 ran in the full
shared part on a fresh server after its setup part. There the 10 echoes
took 56 s (20:26:52.2 to 20:27:48.5 UTC), as alone. So the 26 s an echo
is not the full suite's as such. It was seen only on the servers of the
mutant sessions, which had first run other sessions' deploys.

The oplogs of the run alone account for its whole path. The inbox
(`ShemInbox`) had the 7 parked echoes pushed within 1.8 s of the gate's
opening. Each actor turn took under 0.2 s. The 3 elements not yet sent
went in 13 s apart. No element waited on the waker's 8 s wakes. What is
left is each echo's way back through the router to the client, about
5.6 s for 1 MB, the same transfer as an element's way in (`GIVE`,
10.4 s measured). No term of the path gives 26 s an echo, so ticket
111's `END_BY` is derived from the terms (409.5 s) and does not absorb
the sessions' times.

Unverified: what the sessions differ in is the server's history (the
earlier runs' agents and deploys). Ticket 279's growing `~tick` chain,
which goes on after a run ends, is one candidate.

## Expected

IB-G1's echoes take the same time per echo, within the path's terms,
however the check is run, or the difference is explained by a term with
its source.

## Plan

1. Run IB-G1 alone, then IB-G1 to IB-G4, then IB-G1 alone again, all on
   one server under one lock, traced, keeping every oplog after each.
2. Compare the router's and the inbox's timings per echo across the
   three runs, and name the term that grows.
3. Fix it, or, if it is Golem's, report it with a repro for John and
   record it here.

## Done when

- The 26 s an echo is explained by a named term with its source, and
  either fixed or reported.
- IB-G1's per-echo time in a full session is within `END_BY`'s terms.
