---
id: 328
title: "Golem: how many agent instances, and how much memory, one Shem call costs"
state: open
kind: feature
area: [provider-golem]
assignee: null
created: 2026-12-30
updated: 2026-12-30
decisions: []
resolution: null
closed_by: null
---

## Problem

On Golem, one Shem call starts several agent instances, and each holds
tens of MiB of the server's memory while it is live. That is Shem's cost
on Golem, not Golem's fault: a design question, not a bug. The
coordinator raised it from ticket 327's repro (2026-12-30). The question
is whether each instance per call is needed.

## The numbers (ticket 327's runs, Golem 1.6.5)

The pool part's `inbox-pool` check starts its calls together. In the
first 20 s of the check, the server logged these distinct agent
instances (ephemeral agents counted by their phantom ids), and its RSS
rose by the amount shown (`rss-1s-<n>.log`, `rss.log`). The logs are in
G76's evidence in the bug folder (`evidence/G76/`). Each instance is
counted once, at its first line naming its agent id in the window.

| Agent type | s294c (failed) | r327c 1 | r327c 2 | r327c 3 |
| --- | --- | --- | --- | --- |
| ShemCreator | 91 | 129 | 129 | 128 |
| ShemHbnote | 90 | 128 | 128 | 127 |
| ShemWaker | 49 | 130 | 130 | 121 |
| ShemHttp | 70 | 80 | 83 | 80 |
| ShemFunction | 64 | 64 | 64 | 64 |
| ShemInbox | 24 | 24 | 24 | 24 |
| Senders | 16 | 16 | 64 | 64 |
| Other | 2 | 2 | 18 | 18 |
| All instances | 406 | 573 | 640 | 626 |
| RSS rise | +33.6 GiB | +38.9 GiB | +42.2 GiB | +41.0 GiB |

"Senders" counts ShemSender and ShemOtherSender. "Other" counts
ShemLog, ShemKeyer, ShemReaper and ShemOtherReaper.

- That is 67 to 85 MiB of RSS per instance. The logs give no RSS per
  type, so this is an average over all of them.
- Per ShemCreator, about one a call (an inference, unverified), it is
  300 to 380 MiB. Each call then costs about one creator, one hbnote,
  one waker, and a share of ShemHttp routers, ShemFunction and
  ShemInbox. That makes roughly 4 instances and about 400 MiB a call,
  the coordinator's figure.
- The memory is released once a check ends: RSS falls back between
  checks.

## Plan

1. For each agent type above, say what it does for one call and whether
   that call needs its own instance. Could an ephemeral router
   (ShemHttp, ShemCreator) be replaced by a call on an existing agent?
   Could the hbnote and waker be shared across calls, or be the same
   agent?
2. Measure RSS per type (one call at a time, on a fresh server) so that
   each choice can be weighed by what it saves.
3. Decide, and log it, before changing anything.

## Rank

After the open fault tickets. This is design, not a fault, and is not
worked until those are done.

## Log

- 2026-12-30: filed from ticket 327's repro, by the coordinator's
  direction, with the numbers above.
