---
id: 129
title: "deploy-disconnect-prompt saw one end 1148 ms after its router's interrupt, over its 1022 ms bound"
state: open
kind: bug
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-24
decisions: [680, 682]
resolution: null
closed_by: null
---

## Problem

In landing run 1 (load about 17), deploy-disconnect-prompt failed: 53 ends
10 ms to 1148 ms after Golem's logged interrupt of their router, against a
bound of 1000 ms plus twice the lag (1022 ms). None of three reruns
reproduced it (ends at most 767 ms). The split that decisions 680 and 682
print was armed after that run, so the failing end was never split.

Evidence:
/Users/john/.tmp/t32-env/helper-move/landing-full-1.log:44857.

## Expected

Every end lands within the disconnect promise: the gap in force, plus one
read, plus the scheduler's lateness (decision 679).

## Plan

At the next end past 1 s, read the printed split (decision 682), and trace
which part went over: Golem's interrupt, the watch's look, or the end's
delivery. Fix that part, or derive the bound from it.

## Done when

- A failing end is split and traced, and the fix or the derived bound is
  recorded in a decision.
- Or, if it never recurs, the deploy part has run five times alone with
  every end's split under 1 s, and the ticket is closed with those logs.
