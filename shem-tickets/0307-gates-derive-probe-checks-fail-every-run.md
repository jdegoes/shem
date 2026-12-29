---
id: 307
title: "Cluster: gates-derive's probe checks GD2, GD3 and GD6 fail in every full run"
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

GD6 failed in all 28 of the 28 full Cluster runs kept from 2026-12-24
23:57 to 2026-12-28 19:01 (in `/Users/john/.tmp`: `t126-logs`, `t127`
and `agent-a823-logs`): "the other held the file 0.892 of the time, not
about half" (in s143p's run). GD3 failed in 12 ("the control: 0 commits
asked through a gap their asks could not miss") and GD2 in 18 ("the
bound was N ms", "the other held the file N of the time", and once "on a
file held N of the time the probe measured ρ N"). Each check has another
process hold the SQLite file in a set pattern and judges the storage
probe's measure of it. In GD6 the other process held the file far longer
than the half it was set to, so the pattern itself was not kept.

**Class:** pending the isolated run. Each file is run alone on an idle
machine, one build of main, right after ticket 143 lands (`iso1.sh`). A
file that fails alone is a real bug; one that passes alone is load.

## Expected

Each check keeps its hold pattern, or judges against the pattern the
other process actually kept, and passes on a busy machine as on an idle
one.

## Plan

Measure the holder's own pattern alongside the probe's, and judge the
probe against what was held, not what was asked. Find why the holder
overran its half.

## Done when

- gates-derive passes in full runs, and a mutant that breaks the
  probe's occupancy fails GD6 in its own words.

## Log

- 2026-12-28: filed with Cluster's converted known-fail list (decision
  867), which lists each of its ways by its words until it is fixed.
