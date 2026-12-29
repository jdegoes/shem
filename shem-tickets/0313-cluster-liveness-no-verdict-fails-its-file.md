---
id: 313
title: "Cluster: a liveness check with no verdict (its probe too sparse) fails its file"
state: open
kind: test
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-28
updated: 2026-12-28
decisions: [867]
resolution: null
closed_by: null
---

## Problem

In the 28 full Cluster runs kept from 2026-12-24 23:57 to 2026-12-28
19:01 (in `/Users/john/.tmp`: `t126-logs`, `t127` and
`agent-a823-logs`), audit4-end-kill failed 7 times, ticket28 6 times,
and ticket27 and ticket31 once or twice, with "liveness: no verdict,
probe too sparse: N samples put the bound a commit between ...". The
crash tests' `report` (`code/shem-cluster/test/gates.ts`) prints that
line as `not ok` and fails the file when the storage probe's samples
are too few to place a commit's bound, though nothing in the run went
wrong. Ticket 127's ticket31 loop saw the same at its run 8 alone
(2026-12-28).

The reason is on the `not ok` line itself, after the check's name, with
nothing indented under it, so it was first taken for a reason printed
where no judge reads it. It is not: the known-fail list names it by
those words.

**Class:** pending the isolated run. Each file is run alone on an idle
machine, one build of main, right after ticket 143 lands (`iso2.sh`).

## Expected

A run whose probe is too sparse to judge its liveness says so, and its
file fails only if something it can judge went wrong, or the probe
gathers enough samples to give a verdict.

## Plan

Decide with the coordinator whether "no verdict" fails a file. Then
either sample the probe densely enough for the gates the crash tests
use, or report "no verdict" without failing, keeping the safety
verdict.

## Done when

- No crash test fails on "no verdict" alone across full runs; the
  list's no-verdict entries are removed.

## Log

- 2026-12-28: filed with Cluster's converted known-fail list (decision
  867), which lists each of its ways by its words until it is fixed.
  First filed as a reason printed unindented; the ways are the
  liveness check's own lines.
