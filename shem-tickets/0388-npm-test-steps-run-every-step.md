---
id: 388
title: "npm test: one step runner runs every step and reports each, so one failure never hides the rest"
state: closed
kind: test
area: [tests, provider-cluster, provider-cloudflare]
assignee: agent
created: 2026-12-30
updated: 2026-12-30
decisions: [1045]
resolution: fixed
closed_by: agent
---

## Problem

Each package's `npm test` was one shell chain of steps joined by `&&`,
so the first failing step stopped it. Every later step went unrun and
gave no verdict. On 2026-12-30 ticket 315's landing (t315-land9) held
because Cluster's `turn-one-commit-mutants.mjs` control failed once,
in ticket 387's bare interrupt. Nothing after it ran: twelve mutant
batches and the whole of `test/run.mjs`. That run gave no evidence
either way about the change it was testing. To recover, the landing
scripts gained a wrapper (`control-kf.py` and `chain-rest.mjs`) that
recognised the one listed control failure and ran the rest of the
chain. Every landing script needed a copy of it.

## Fix

`code/shem/test/steps.mjs` is the one step runner. Each package's
`npm test` runs its `test:steps` script through it, under the same
`test/lock.mjs` hold as before:

- core, Cluster and Cloudflare: `node .../lock.mjs hold test -- 'node
  .../steps.mjs test:steps'`;
- the machines and the website: `node ../shem/test/steps.mjs
  test:steps`.

`test:steps` keeps the steps joined by `" && "`, unchanged, so the
shared package.json merger merges them step by step as before.

The runner runs every step in order in the package's folder. Each step
says `# step <i>/<n>: ok in <s> s: <command>` or `# step <i>/<n>: FAILED
(exit <c>) in <s> s: <command>`. A summary line, `# steps: summary: <n>
steps, <k> failed: ...`, ends the run. It exits 0 when every step
passed, else with the first failed step's code. A failed build makes
the steps after it fail too, each saying so; none is skipped.

Golem's `npm test` is `scripts/per-part.mjs`, which already runs and
reports every part, and is unchanged. The `properties` scripts, a build
followed by one suite, are unchanged.

## Check

`code/shem/test/steps-check.mjs`, the first step of core's npm test,
runs the runner on a scratch package of three steps, the middle one
exiting 3:

- SR1: the third step runs after the second failed;
- SR2: each step says its verdict, and the summary names the failed
  step;
- SR3: the run exits 3, and 0 when every step passes.

Its mutant, "stops at first failure", skips every step after a failed
one, as `&&` did. It must fail SR1 with "the step after the failed one
did not run".

## Log

- 2026-12-30: filed, built and closed by the coordinator's order, right
  after ticket 315's landing. Number reserved by a823. The landing
  scripts' listed-control wrapper (`control-kf.py`, `chain-rest.mjs`)
  retires with it.
- 2026-12-30: its number was filed on main first as an open stub
  (926591f4f), as a number is reserved only by its file on main; this
  commit closes it.
