---
id: 314
title: "Cluster: ticket28's function run again after its runner is killed misses or reorders its first elements"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-28
updated: 2026-12-31
decisions: [867]
resolution: null
closed_by: null
---

## Problem

In two of the 28 full Cluster runs kept from 2026-12-24 23:57 to
2026-12-28 19:01 (in `/Users/john/.tmp`: `t126-logs`, `t127` and
`agent-a823-logs`) (`t126-logs/cluster-test-1.log` and
`t126-logs/base-cluster-test-1.log`), ticket28's safety check failed:
"Sender s2.send's run r0:f2ec8372 got w2,w3,w4,w5,w6,w7,w8, not
w1,w2,..." and "Sender s10.send's run r2:db9e87bb got w2,w1,w3,...". A
receiving function run again must get its whole input again, from the
first element, each once.

**Class:** pending the isolated run. Each file is run alone on an idle
machine, one build of main, right after ticket 143 lands (`iso1.sh`). A
file that fails alone is a real bug; one that passes alone is load.

## Expected

A function run again after its runner is killed gets its whole input
from the first element, in order, each once.

## Plan

Reproduce with the test's kill point; find where the first element is
lost or moved.

## Done when

- ticket28's safety holds across full runs and a reproduction; its list
  entry is removed.

## Log

- 2026-12-28: filed with Cluster's converted known-fail list (decision
  867), which lists each of its ways by its words until it is fixed.
- 2026-12-31: ticket 456 found a likely cause (inference, not shown for
  this ticket's runs). When Effect Cluster's reset of a taken shard's
  reads is lost, each message the killed runner had read stays unread
  for ten minutes. In 456 those were the `Run` and w1, and the call was
  never answered. If w1 alone had been read, the run again starts at w2,
  as here. The take now clears those reads (decision 1061). This ticket
  stays open until ticket28's safety holds across full runs.
