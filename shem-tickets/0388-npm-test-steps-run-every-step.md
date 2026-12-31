---
id: 388
title: "npm test: one step runner runs every step and reports each, so one failure never hides the rest"
state: open
kind: test
area: [tests, provider-cluster, provider-cloudflare]
assignee: agent
created: 2026-12-30
updated: 2026-12-30
decisions: []
resolution: null
closed_by: null
---

## Problem

Each package's `npm test` is one shell chain of steps joined by `&&`,
so the first failing step stops it, and every later step goes unrun
with no verdict. On 2026-12-30 ticket 315's landing (t315-land9) held
because Cluster's `turn-one-commit-mutants.mjs` control failed once, in
ticket 387's bare interrupt. Nothing after it ran.

## Scope

One step runner, `code/shem/test/steps.mjs`, runs every step of each
package's `npm test` and reports each step's verdict, plus a summary.
The landing judge reads those step lines. This replaces the landing
scripts' wrapper around the `&&` chain (`control-kf.py` and
`chain-rest.mjs`).

## Rank

Lands right after ticket 315, by the coordinator's order.

## Log

- 2026-12-30: filed tickets-only, as a ticket number is reserved only by
  its file on main (the coordinator's ruling). The work is on branch
  `steps-runner-1`.
