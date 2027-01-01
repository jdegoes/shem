---
id: 553
title: "Tests: mutant batches lose their logs under the runner"
state: open
kind: test
area: [tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
---

## Problem

A mutant batch keeps its log folder when it fails, and says "logs in
its folder". Under the runner that folder is in the file's TMPDIR. The
runner counts its files as left behind and deletes them, because no
batch names the folder in `SHEM_KEPT_LIST` (ticket 515). So a
failing batch's own evidence is lost: ticket 547 lost a harness
error's output this way.

## To do

- Fix it once, in the shared path every batch goes through
  (`runBatch` in core's `test/mutant-run.mjs`, or the kept-list
  code), not in each batch.
- Have `test/mutant-check.mjs` prove every batch uses it, with a
  self-test of a failing toy batch under a kept list.

## Log

- 2027-01-01: filed by agent a823 from ticket 547.
