---
id: 479
title: "Harness: mutant-check passes a runBatch batch whose mutants have no exact set"
state: closed
kind: test
area: [harness, tests]
assignee: agent-aaa7914e7a311b36e
created: 2026-12-31
updated: 2026-12-31
decisions: [1075]
resolution: fixed
closed_by: agent-aaa7914e7a311b36e
---

## Problem

`test/mutant-run.mjs`'s `runBatch` judges a mutant without an exact set
(ticket 171) as "recorded, not exact": it passes, with the set to paste
printed on a `#` line, and the batch exits 0. Nothing refuses that, so a
batch can land, and keep landing, checking no exact set at all.

Four batches did, all found at ticket 297's landing (2026-12-31): core's
and Cluster's `self-attach-mutants.mjs` (ticket 283), Cloudflare's
`crash-report-mutants.mjs` (ticket 173) and core's
`cli-warnings-mutants.mjs` (ticket 289). Their sets were recorded in the
follow-up commit. `test/mutant-check.mjs` checks each batch's edits, not
its sets.

Ranked high, before F4 (the coordinator, 2026-12-31).

## Expected

A runBatch batch in which any mutant other than its self-test has no
recorded exact set is refused, by `--check`, `--check-expect` and a run
alike, naming the batch and each mutant without one.

## Plan

- `runBatch` refuses such a batch as a harness error, before anything is
  copied or run, naming the batch and the mutants.
- `test/mutant-check.mjs`: a toy batch with a mutant lacking a set is
  refused in those words; mutant "drops the refusal" (the runner with
  the refusal removed, in a copy) lets the toy batch through and is
  caught. Every runBatch batch in `code/` passes `--check-expect`.

## Done when

- `node test/mutant-check.mjs` passes, fail-first: the toy refusal is
  caught, and its mutant too.
- Every runBatch batch in `code/` passes `--check-expect`.
- The README and DECISIONS say so.

## Log

- 2026-12-31: the refusal's first run of mutant-check found two more
  batches with no sets: Cloudflare's `startup-mutants.mjs` (three
  mutants, `exact: null`) and Cluster's `protocol-boundary-mutants.mjs`
  (four, no `exact` at all). Both recorded from runs of each batch alone
  with `--record-sets`, then run again to fail exactly those sets.
- 2026-12-31: closed (decision 1075). The batches with runners of their
  own are ticket 480.
