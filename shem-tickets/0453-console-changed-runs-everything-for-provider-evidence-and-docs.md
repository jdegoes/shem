---
id: 453
title: "Console: `--changed` runs every tier for a provider package's evidence files"
state: open
kind: test
area: [console, tests]
assignee: null
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

`test/changed.mjs` (ticket 437) lists `code/shem-golem/` and the other
provider packages in `RUNS_ON`. Any change under one of them, its docs
aside, runs every console tier. Ticket 436's branch got "a change to
code/shem-golem/evidence/... runs every tier" for its evidence gz files,
which no console tier reads.

Inside the console's own package, evidence files already run nothing
(the "only docs, tickets, DECISIONS, evidence" class). The provider
packages' evidence does not get the same treatment.

## Expected

A change to a provider package's `evidence/` runs no console tier, as
the console's own evidence does. Its source and scripts still run
everything: the golem actor detail tier starts its server through
shem-golem's scripts.

## Done when

- `--changed` classes `code/<provider>/evidence/` as evidence.
- A case in `changed.test.ts` covers it, with a planted twin that
  runs everything for it and fails.
- Unit passes (decision 1126: the runner's selection is test code).

## Log

- 2026-12-31: filed by the console lead from ticket 436's selection.
