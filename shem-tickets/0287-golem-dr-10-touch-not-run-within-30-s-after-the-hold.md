---
id: 287
title: "Golem: DR-10's touch under way at a worker's stop did not run within 30 s after the hold, at ticket 146's landing"
state: closed
kind: bug
area: [provider-golem]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-28
updated: 2026-12-31
decisions: [874]
resolution: fixed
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
- 2026-12-29: cause found in both runs' kept server logs. The touch did
  run after the hold: f318c's pool inbox `pool-3-6` ran its `take` 5 ms
  after the hold ended (15:03:55.439, then 15:03:55.444, the waiter's call
  queued at 15:03:47.759), and f146d's `pool-3-2` ran its take 7 ms after
  its hold (07:52:24.634, then 07:52:24.641). The fault is on the check's
  side. `takeAfterHold` read the inbox's oplog by count (`from += 100`)
  and stopped at the first page shorter than 100. Golem cuts a page by
  size too (its 8 MiB response budget, `src/oplog-page.ts`), so a pool
  inbox's long oplog could end the read before the
  hold, and every poll then said "no take after it". `invoked` had the
  same fault. Both now read by cursor (`oplogFrom`). A timeout now names
  what the last read found: entries read, the last hold's place, and the
  takes after it. That tells a read that never reached the hold apart
  from a touch not run, or from the REST oplog's lag (2026-12-16). The
  ticket stays open (decision 874's exception with it) until a full run's
  DR-10 passes on the fix. Other scripts with the same reader go to
  ticket 321.
- 2026-12-29: the reader moved into one shared function, `oplogEntries`
  in `scripts/oplog-cursor.mjs`, which DR-10's `oplogFrom` calls. Its
  offline check, `scripts/oplog-cursor-check.mjs` (setup part), reads a
  stand-in oplog of 250 entries whose pages its 8 MiB budget cuts at
  about 40. The reader must read all of them, the last one included.
  Mutant `count-paged` (step by 100, stop at a short page, DR-10's
  reader before the fix) reads 40 and misses the last (the coordinator,
  2026-12-29).
- 2026-12-30: DR-10 passed in ticket 146's full run f146m (Golem's full
  suite on 287's fix, main eb3bc94c8): "ok - DR-10 a worker stopped with
  a read of its call's inbox under way, the call fenced and its time up
  meanwhile, hears interruption", "# DR-10: the waiter answered 2171 ms
  after the resume (Interrupted before it)"
  (`/Users/john/.tmp/t127/f146m.log`). The coordinator: one pass is thin
  for an intermittent fault; 287 closes, and decision 874's exception
  ends, when DR-10 passes again in 146's rerun, two full runs in a row.
- 2026-12-31: DR-10 passed again in ticket 146's full run f146p (Golem's
  full suite on 287's fix, main 500d28767): "ok - DR-10 a worker stopped
  with a read of its call's inbox under way, the call fenced and its
  time up meanwhile, hears interruption", "# DR-10: the waiter answered
  1561 ms after the resume (Interrupted before it)"
  (`/Users/john/.tmp/t127/f146p.log`). The two runs between them, f146n
  and f146o, held before Golem's suite and never reached DR-10, so they
  do not break the run of passes (the coordinator). f146p itself held on
  other parts; DR-10 was not among them. Closed as fixed: the cause was
  the check's reader, fixed in b10fd015d. Decision 874's exception for
  DR-10 ends with this close, so any DR-10 failure now holds a landing.
