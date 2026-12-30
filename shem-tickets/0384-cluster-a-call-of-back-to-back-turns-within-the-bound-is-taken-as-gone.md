---
id: 384
title: "Cluster: a call of turns each within the mid-call bound, run back to back, is taken as gone"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [517]
resolution: null
closed_by: null
---

## Problem

Ticket 392's law has two halves. The first: a turn that runs without
awaiting for longer than its provider's mid-call bound is taken as
gone. The second: a call whose turns each end within the bound is live
however long it runs. On Effect Cluster the second half fails when the
turns run back to back.

Found on 2026-12-30 by ticket 392's Cluster check,
`test/spin-past-bound.ts`'s SPB1. It runs in the suite, marked known
for this ticket by its exact words (`KNOWN_384`): a failure in those
words prints `not ok - ... # TODO known: ticket 384`, which the runner
counts and does not fail. Any other failure fails, and a pass says the
mark is to be removed. The setup:

- A child runner (`test/start-bound-runner.ts`) holds every shard, and
  the caller's runner holds none.
- The caller's mid-call bound is set to 15 s, past the 10 s a poll waits
  for news.
- The call is `sbrun.steps` (`test/start-bound-app.ts`): turns of 7.5 s,
  then 5 s each, for 60 s in all. Each turn ends by the clock, and each
  after the first begins on a 1 ms timer's answer.

The call ended 33.8 s in, with:

```text
sbrun: Unavailable: the actor sbrun (no runner answered the call for
16 s, its mid-call bound (15 s): no runner holds its shard: ...)
```

No single turn ran longer than 7.5 s. With a 6 s bound and 3 s and 2 s
turns, the call ended at 12.1 s the same way.

Inference, unverified: between turns the child's event loop runs only
the timer's answer and the next turn. A poll answer, or a new poll read
from the socket, needs I/O turns that a back-to-back call starves. So
the caller's polls go unanswered, as if the runner were gone. On Golem
each turn after the first is a new invocation, a wire and so a sign of
life. ticket 392's live `attach-past-budget` is the check there.

## Expected

A call whose turns each end within the caller's mid-call bound answers
however long it runs, on Cluster as on Golem.

## Plan

- Measure where a poll waits during such a call: in the child, before
  its answer is written, or in the caller, before the next poll is
  read.
- Fix where it waits, for example by letting the runner's I/O run
  between turns. Work it together with ticket 317's step 2, which also
  points at a starved event loop.
- In the same commit, ticket 385's fix: a `midCallBound` under the
  poll's wait refused at construction, by name.

## Done when

- SPB1 passes in `test/spin-past-bound.ts` with its `KNOWN_384` mark
  removed: a call of turns each within the bound, back to back, for
  four bounds, answers, its longest turn as measured under the bound.
- Ticket 385 closes in the same commit.
- The Cluster README's and the website's gap line for this ticket is
  removed.

## Log

- 2026-12-30: the coordinator ruled it a real fault against ticket 392's
  law, ranked first once 392 lands, worked with ticket 317's step 2;
  SPB1 in the suite, marked known by its exact words, so the fix flips
  it; ticket 385 folded into this ticket's commit.
