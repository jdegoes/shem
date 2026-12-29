---
id: 287
title: "Golem: DR-10's touch under way at a worker's stop did not run within 30 s after the hold, at ticket 146's landing"
state: open
kind: bug
area: [provider-golem]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-28
updated: 2026-12-29
decisions: [874]
resolution: null
closed_by: null
---

## Problem

At ticket 146's landing run f146d (commit e29a20d9 on main 8a0184bf,
2026-12-28, shared part), `scripts/deletion-replay.mjs`'s DR-10 failed:
"the touch under way at the stop, run after the hold: not within 30 s".
DR-10 holds a call's pool inbox for 30 s while the worker of
`fnwaiter` (a router's call, which calls `hangs.hang` and touches its
inbox every second) is interrupted with a touch under way. After the
hold, Golem should run that touch, which fences the call. In the
failure, the pool inbox's events after the hold show only `lease` and
`save-snapshot` invocations, every 8 s, and no touch.

Evidence (recorded state, not reruns):

- the shared part's kept server log:
  `/private/tmp/shem-golem-failed/2026-12-28T08-16-30-052Z-30580`
  (`server.log.gz`, `progress.log`); deletion-replay ran 07:51:04 to
  07:53:12 UTC;
- the run's log: `/Users/john/.tmp/t127/f146d.log`.

Why it is not 146's beat (the lead the coordinator asked to rule out
first):

- 146's beat (`wBeat`) runs only for a run whose reply-to is an
  actor. DR-10's call is a router's (a client reply-to), and its worker
  calls an actor, so nothing in its chain beats;
- the server log has no `wBeat` invocation in deletion-replay's
  window. All 72 beats come from 08:10, when `fn-cancel` started;
- 146's new branch in the claim agent's watch acts only on an
  actor's call.

The only other change of 146's on DR-10's path is Golem's protocol 13
and the new ShemInbox method itself, which never ran in that window.
DR-10 has failed once before in the runs found
(`/Users/john/.tmp/t126-logs/base-golem-parts-1.log`, 2026-12-25),
with other words: "the call's slot ... in a pool inbox (probed in its
order): not within 60 s". Its cause is not known.

## Expected

After the hold ends, the touch under way when the worker stopped runs
and is answered within DR-10's 30 s (the coordinator's ruling,
2026-12-28: 146 lands only if f146e passes DR-10; if it fails there
too, 146 waits for this cause, found from that run's recorded state).

## Plan

Read the recorded state of any failing run: the pool inbox's oplog
and Golem's executor lines for the touch's invocation, from the
worker's stop to the check's end. Do not rerun to clear it.

## Done when

- The cause is found from recorded state, and fixed or filed with
  Golem; or DR-10 passes in the runs that follow and the ticket is
  closed on that evidence, by ruling.

## Log

- 2026-12-28: filed after f146d (the coordinator's ruling), with the
  evidence above.
- 2026-12-29: failed again in the same words at ticket 318's landing
  run f318c (HEAD 5dca51818 on main 31d030289, shared part, about
  15:04Z), which carries no 146 code: DR-10 fails on main. Kept state:
  `/Users/john/.tmp/t127/f318c-shared-failed/` (`server.log.gz`,
  `progress.log`) and `/Users/john/.tmp/t127/f318c-parts-1.log`
  (line 9645). Until this ticket closes, a landing accepts DR-10 in
  these exact words as this ticket's, and nothing else (decision 874,
  provisional). Assigned to ae3e45, ahead of 146's landing.
