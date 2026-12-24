---
id: 137
title: "receipt-retention-mutants --check applies each mutant but does not compile it"
state: open
kind: test
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-24
decisions: [700]
resolution: null
closed_by: null
---

## Problem

scripts/receipt-retention-mutants.mjs `--check` shows only that each
mutant's text applies. poll-failure-500 applied, but failed to build
(TS2339) after decision 709 moved pollWithin into src/poll-within.ts, and
was found only when run live (fixed in 16878e61). A mutant that does not
build makes its live run say nothing.

Evidence: commit 16878e61's message.

## Expected

`--check` fails for any mutant that does not type-check once applied.

## Plan

For each mutant, apply it to a copy of src/ and run tsc --noEmit there.
Run the copies in parallel, with nothing live beside them.

## Done when

- `--check` type-checks every mutant and names any that fails.
- A deliberately broken mutant text is caught by an offline case.
- setup runs the new `--check`.
