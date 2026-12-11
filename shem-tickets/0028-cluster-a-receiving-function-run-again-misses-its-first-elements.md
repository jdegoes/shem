---
id: 28
title: "Cluster: a receiving function run again misses the elements it had already received"
state: open
kind: bug
area: [provider-cluster]
assignee: unassigned
created: 2026-12-11
updated: 2026-12-11
decisions: [391]
resolution: null
closed_by: null
---

## Problem

`code/shem-cluster/README.md` says: "a receiving function run again
does not get the elements it had already received". A function call cut
off by its runner's end runs again from the start, yet on Cluster the
rerun's input stream starts after the elements the first run had taken.
On memory and SQLite, a function run again is sent every element again
(the core agent's report while fixing a third audit's finding 1). The
providers differ, and a rerun that starts from the beginning but sees
only the tail of its input computes on a different input than the
caller sent.

Unverified on a real cluster; read from the README and the core agent's
report.

## Expected

A receiving function run again gets its whole input, each element once,
from the first, on every provider, as on memory and SQLite.

## Plan

Write a test on a real cluster: a receiving function that records every
element it gets, its runner killed after it took some, and check what
the rerun receives. If it misses elements, keep the input so a rerun
reads it from the start (or show why it cannot be kept, with proof).

## Done when

A test on a real cluster, failing before the fix, shows a rerun gets its
whole input; Cluster's README and the website say so.

## Log

- 2026-12-11: opened from the core agent's report (decision 411's
  follow-up, a third audit).
