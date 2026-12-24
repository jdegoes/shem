---
id: 132
title: "await-watch's replayed case ends within 1 s of its bound"
state: open
kind: test
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-24
decisions: []
resolution: null
closed_by: null
---

## Problem

In landing-latency-1, await-watch's replayed case (fnfloodread on
ShemFunction("w-3-7-0")) was interrupted 10148 ms after its caller left,
against a bound of 11000 ms. The other cases took 4937 to 5986 ms. The
bound is not derived, so a passing run says little about the margin.

Evidence:
/Users/john/.tmp/t32-env/helper-move/landing-latency-1.log:7281.

## Expected

The bound is derived from its parts (the watch's gap, the replay's length,
the scheduler's lateness), and the replayed case keeps a stated margin.

## Plan

Split the replayed case's 10 s into the watch's notice and the replay, and
derive the bound from them, as decision 711 did for fn-cancel-suspended.

## Done when

- The bound is derived in the check's comment and in a decision.
- The check prints its split, and the latency part passes alone.
