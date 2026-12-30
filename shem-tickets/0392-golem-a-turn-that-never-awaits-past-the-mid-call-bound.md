---
id: 392
title: "Golem: a turn that runs past the mid-call bound without awaiting answers Unavailable; long-turn's law says still running"
state: in-progress
kind: bug
area: [provider-golem, core, tests, docs]
assignee: agent-a823b6689371f217e
created: 2026-12-30
updated: 2026-12-30
decisions: [517, 802, 874, 917]
resolution: null
closed_by: null
---

## Problem

Golem's long-turn part fails on main in `attach-past-budget`, found by
ticket 327's landing run (s327b, the first full Golem suite since
2026-12-23):

```text
not ok - attach-past-budget: ... attach 1: 500 {"defect":"Unavailable:
the actor longturn (its actor's agent gave no sign of life for 100 s,
past the mid-call bound (68 s): frozen in a host call, or busy in its
own code: ...
```

The check's turn, `LongTurn.spin` in `src/app.ts`, is a synchronous loop
of 5 minutes in a synchronous handler. It never awaits, so under
decision 802 it never beats, and 144 (b)'s mid-call bound (68 s) takes
it as gone. Attach 0, at 50 s, answers still running; attach 1, at about
100 s, answers Unavailable. In the kept run's server log the agent logs
nothing of its own from the turn's start (14:22:29Z) to its end
(14:26:09Z). Decision 517's law, as the check tests it, says every
attach before the end answers still running. The part last passed on
2026-12-23, before 144 (b) (2026-12-25); no landing ran it since, since
landings ran only Golem's parts their changes needed.

## The law (the coordinator, 2026-12-30, provisional, amending 517)

A turn that runs without awaiting for longer than its provider's
mid-call bound is taken as gone, and its callers get Unavailable naming
the bound. A turn that awaits within each bound answers still running
for as long as it runs. This is decision 391's rule: a runner is alive
while its scheduler makes progress. A yield-point beat was weighed and
not taken: Golem's handlers run with scheduler yields prevented
(decision 540), and a synchronous handler has no yield to beat from.
Golem's worker status cannot tell frozen from busy (decision 802's
record).

## Plan

1. `attach-past-budget`: its turn becomes yielding steps, each well
   under the bound, for the full 5 minutes; every attach answers still
   running.
2. A new check, the other half: a spin past the bound answers
   Unavailable in its words, within the bound plus a derived slack,
   never a hang. Its mutant: the bound ignored.
3. The law stated once in the guide and on the website, with each
   provider's bound. Cluster gets the same pair of checks if a spin
   there loses the runner; an answer other than Unavailable there is a
   decision 391 bug, filed. Cloudflare relies on the platform's CPU
   limit: documented, not emulated. Memory: a spin blocks the process,
   documented.
4. The decision amending 517, logged with the fix; the exception below
   removed.

## Done when

- On Golem, `attach-past-budget` (yielding steps, every attach answered
  within its bound) and `turn-past-bound` (a spin to a clock deadline
  answered Unavailable naming the bound) pass, each with its mutant
  caught; on Cluster, SPB2 passes, SPB1 listed under ticket 384.
- The law is in the guide and on the website, with each provider's
  bound, and the decision amending 517 is logged.
- The exception below is removed.

## The exception until then

Until this ticket closes, a landing whose only failure is this line, in
the long-turn part, is not held on it (`parts-judge-392.py`,
the shape of decision 874's for ticket 287; its decision is logged with
ticket 327's landing).

## Log

- 2026-12-30: filed from s327b's hold; the cause read from the kept
  run's server log and the source; the law and the plan the
  coordinator's.
- 2026-12-30: plan steps 1 and 2 built on branch t383: `attach-past-budget`
  runs yielding steps, and `turn-past-bound` spins to a clock deadline;
  on Cluster, `test/spin-past-bound.ts` (SPB1, SPB2), filing tickets
  384, 385 and 386. Evidence run e383a found one attach answering in
  95 s: its bound restarted after its first look (fixed on the branch,
  mutant `bound-restarted`); where the look waits, behind ticks already
  queued, is ticket 390's.
- 2026-12-30: renumbered from 383 (and, before that, 330): another
  session filed its own ticket 383 on main first, while this one lived
  only on branches. Its file lands now, tickets-only (decision 917).
  In progress at priority, ahead of 384 (the coordinator).
