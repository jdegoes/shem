---
id: 393
title: "Cluster: the close-frozen mutant refusal-skips-then went uncaught once on a busy machine"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [819]
resolution: null
closed_by: null
---

## Problem

`test/close-frozen-mutants.mjs` (ticket 176) failed once in Cluster's `npm
test` with `not ok - cluster close-frozen mutant refusal-skips-then: not
caught, CB1 passed`. That was on ticket 383's tree, `effect` 4.1.2, with no
Cluster code changed, on 2026-12-30 while the machine ran Golem servers and
another session's suites. Run alone right after, the same script caught the
mutant three times in three (`node test/close-frozen-mutants.mjs`, exit 0 each
time). So CB1's catch of `refusal-skips-then` depends on timing. A mutant
check that can pass the mutant stops `npm test` for a reason that is not the
product's.

Unverified: whether the mutant's skipped `then` shows only when CB1's
deadline falls before the holder's refusal, which a slow machine moves.

## Plan

- Find what CB1 measures that the mutant changes, and make the check tell
  the mutant by an event, not by a time (or widen the margin and say why).
- Repeat the mutant script under load (beside a running suite) to show it
  catches the mutant every time.

## Done when

- `node test/close-frozen-mutants.mjs` catches `refusal-skips-then` in 20
  runs out of 20 beside another suite's run, and Cluster's `npm test` passes.

## Log

- 2026-12-30: found by the agent on console-189 (ticket 383's checks):
  uncaught once, then caught 3 of 3 alone.
