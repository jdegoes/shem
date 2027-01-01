---
id: 481
title: "Golem: the three mutant batches record their 65 null exact sets, and then refuse null"
state: open
kind: test
area: [provider-golem, harness, tests]
assignee: agent-aaa7914e7a311b36e
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

Split from ticket 480 (the coordinator, 2026-12-31). Golem's three
mutant batches judge exact sets of their own, but accept `exact: null`
as "recorded, not exact", judged by the check's words alone:
`scripts/receipt-retention-mutants.mjs` has 64 such mutants and
`scripts/crash-report-mutants.mjs` has one. `scripts/input-bound-mutants.mjs`
has none. Their runs are live, against a Golem server.

## Expected

Every mutant of the three has a set recorded from a real run, and the
batches refuse `exact: null` as ticket 480's rule does for the others.

## Plan

- Until this ticket closes, the three Golem batches are exempt from
  ticket 480's refusal, naming this ticket. It is the only exemption,
  and it ends when this ticket closes.
- Record the 65 sets in chunks of about 8 mutants. Each chunk takes the
  suite lock on its own, so landings queued for Golem go between chunks.
  Keep each chunk's server log (`SHEM_GOLEM_KEEP_LOG`) beside its
  evidence.
- Land each chunk's sets as they come: a recorded set is checked from
  then on.
- When every set is recorded, drop the exemption.

## Done when

- The three batches have no `exact: null`, and the refusal covers them
  with no exemption.
- Each chunk's server log is kept.
