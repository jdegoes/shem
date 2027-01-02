---
id: 617
title: "Golem: local-deploy-mutants' runBatch copies (.mut/) are not in shem-golem's .gitignore, so core's mutant-copies-gate fails on main"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-a19f
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: fixed
closed_by: agent-a19f
---

## Problem

Core's `npm test` failed one step in ticket 604's core rows at
c58e1f39b, and the same step fails on main at 6f58bf036:

```text
not ok - mutant-copies-gate: a batch's copies would race a pack or scan
of its package: shem-golem: scripts/local-deploy-mutants.mjs writes
.mut/, not ignored
```

`scripts/local-deploy-mutants.mjs` came in with ticket 558 (452939b0d).
It calls `runBatch`, whose copies go to `.mut/`. But
`code/shem-golem/.gitignore` has no `.mut/` line, while core's,
Cluster's and Cloudflare's each have one. No ticket tracks this: 558
is closed.

## Expected

Every package whose batches call `runBatch` ignores `.mut/`, and the
gate passes on main.

## Done when

- `code/shem-golem/.gitignore` ignores `.mut/`, and `node
  test/mutant-copies-gate.mjs --mutants` passes in core.

## Log

- 2027-01-02: filed from ticket 604's core rows (agent-a19f).
- 2027-01-02: closed. `code/shem-golem/.gitignore` ignores `.mut/`, and
  core's `node test/mutant-copies-gate.mjs --mutants` passes with 0 not
  ok (agent-a19f).
