---
id: 290
title: "A failed mutant batch leaves its logs in its TMPDIR, where the runner flags and removes them"
state: open
kind: test
area: [harness, tests]
assignee: unassigned
created: 2026-12-28
updated: 2026-12-28
decisions: []
resolution: null
closed_by: null
---

## Problem

A mutant batch (for example
`code/shem-cloudflare/test/check-seed-mutants.mjs`) removes its log
folder only when it passes. When it fails, it keeps the folder under
the run's TMPDIR and prints where. The test runner
(`code/shem/test/run-file.mjs`) then flags the batch for leaving files
in its TMPDIR, and removes them. At ticket 173's fourth landing
(2026-12-28) that was 4 files (`t/check-seed-mutants-16253`, its
`control-CF10.loaded`, `control-CF10.out` and `verdicts.txt`), and the
control's `.out`, the failure's record, was lost (tickets 288, 289).

## Expected

A batch cleans what it makes, and a failure's logs are kept where the
runner keeps a failed run's records.

## Plan

- Have each batch write its logs where the runner keeps a failed run's
  files (or copy them there before removing them), and remove its
  TMPDIR files in every case.

## Done when

- A failing batch leaves nothing in its TMPDIR, and its logs are in the
  kept failure folder; checked with a batch made to fail.
