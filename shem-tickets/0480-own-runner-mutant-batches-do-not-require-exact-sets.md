---
id: 480
title: "Harness: the mutant batches with runners of their own do not require exact sets"
state: closed
kind: test
area: [harness, tests, provider-cloudflare, provider-golem]
assignee: agent-aaa7914e7a311b36e
created: 2026-12-31
updated: 2026-12-31
decisions: [1076]
resolution: fixed
closed_by: agent-aaa7914e7a311b36e
---

## Problem

Ticket 479 makes `runBatch` refuse a batch whose mutants have no exact
set (ticket 171). Ten batches do not go through `runBatch`: they answer
`--check` through `checkEdits` and judge their mutants with runners of
their own, which have no exact sets at all. Found at ticket 479's
filing (2026-12-31), by `grep -L 'runBatch('`:

- Cloudflare's seven, `attach-bound-mutants.mjs`,
  `evict-cut-mutants.mjs`, `input-bound-mutants.mjs`,
  `same-key-mutants.mjs`, `ticket147-mutants.mjs`,
  `ticket425-mutants.mjs` and `trigger-at-first-mutants.mjs`, have no
  exact sets: the word `exact` is in none of them. Not verified: that
  each counts a mutant caught on its check's words alone, whatever else
  fails beside it.
- Golem's three, `scripts/crash-report-mutants.mjs`,
  `scripts/input-bound-mutants.mjs` and
  `scripts/receipt-retention-mutants.mjs`, judge exact sets of their own.
  They accept `exact: null` as "recorded, not exact", as `runBatch` did
  before ticket 479. Not verified: which of their mutants are null now.

Not verified: whether any of the ten could move to `runBatch` (Golem's
run live servers, through `runOnCopy`).

## Expected

Every batch judges each mutant by its exact set, or says why it cannot.

## Plan

Open. Per batch: move it to `runBatch`, or give its runner the exact
sets through the shared judge.

## Done when

Cloudflare's seven judge exact sets, each recorded from a run of the
batch alone, through the shared helper. `test/mutant-check.mjs` refuses
a batch that does not, with Golem's three exempt only until ticket 481
closes.

## Log

- 2026-12-31: split (the coordinator). This ticket is Cloudflare's
  seven batches and the shared helper they use, landed first. Golem's
  three are ticket 481, and stay exempt from the refusal, naming it,
  until it closes.
- 2026-12-31: closed (decision 1076). `exactSets` and `exactSetsOrExit`
  in `mutant-run.mjs`, shared with `runBatch`. Cloudflare's seven
  recorded their 32 sets from runs of each batch alone with
  `--record-sets`, then ran through Cloudflare's runner to fail exactly
  those sets. Golem's three are exempt, naming ticket 481.
