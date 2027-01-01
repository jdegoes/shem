---
id: 453
title: "Console: `--changed` runs every tier for a provider package's evidence files"
state: closed
kind: test
area: [console, tests]
assignee: console-changed-evidence
created: 2026-12-31
updated: 2026-12-31
decisions: [1126, 1210]
resolution: fixed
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
- The tiers decision 1126 names for a runner change pass.

## Log

- 2026-12-31: filed by the console lead from ticket 436's selection.
- 2026-12-31: assigned to the console-changed-evidence branch, which
  numbers its decisions 1210 to 1219. It first took 1180, which belongs
  to main-18, and was renumbered at the coordinator's word.
- 2026-12-31: fixed (decision 1210). `test/changed.mjs`'s `EVIDENCE`
  names `evidence/` in the console and in each `RUNS_ON` package, and
  `isDocs` takes them all. `test/unit/changed.test.ts` changed as
  follows:
  - The docs-only law now has an evidence file in each of the four
    packages.
  - The everything law gains `code/shem-golem/scripts/server.mjs`,
    since a provider's scripts still run every tier.
  - A planted twin runs every tier for shem-golem evidence, and the
    laws name it ("only code/shem-golem/evidence/ticket-436/server.log.gz:
    no tier, and it says so").
  - A guard checks that `EVIDENCE` covers every `RUNS_ON` package.
- 2026-12-31: **Failure before the fix.** The new test was run against
  main's `changed.mjs` (b6c3e0689's line), and 2 of 11 failed:
  - "every rule holds of choose" named the four provider evidence
    laws;
  - the guard failed, since `EVIDENCE` did not exist.

  After the fix, all 11 passed.
- 2026-12-31: merged main at 3fb04f369 (decision 1201's open console
  block). `decision-numbers.test.ts`'s `BLOCKS` gains `{ from: 1210,
  to: 1219, branch: "console-changed-evidence", tickets: [453] }`
  before the open 1200-and-up row, with planted cases:
  - 1210 naming 453 passes;
  - 1211 naming 459 fails ("in console-changed-evidence's block (1210
    to 1219) but names none of its tickets (453)");
  - 1220 falls in the open block again.

  Without the row, the planted 1211 case failed (1 of 2 in the file).
  With it, unit passed 672. A no-op `sed -i.bak ''` was once run on
  the test file. That breaks the rule to edit only with Edit and
  Write, though `git diff` shows the file unchanged by it.
- 2026-12-31: **Tiers** (decision 1126). `git diff --name-only
  origin/main HEAD` names `test/changed.mjs`, a runner file, so
  everything runs once.
- 2026-12-31: merged main at d95072fdd (it has 463's cf907b4f9, the
  web on Cluster fix) as b602b9fb7, while `npm test` was still queued
  for the lock, so the run tested the merged tree. `npm test` (run with
  `SHEM_CONSOLE_LOCK_DIR` unset) exited 0. Build passed in 28 s, unit
  in 5 s, integration in 288 s, web in 644 s, tui in 96 s, parity in
  32 s and acceptance in 0 s: "every tier passed: unit, integration,
  web, tui, parity, acceptance".
- 2026-12-31: `npm run properties` was started on its own after that
  (lock dir unset, nice 18). It ran on the same tree and exited 0.
  Build passed in 8 s, unit (full budgets) in 5 s, web timing in 25 s,
  web on Firefox in 1036 s, web on WebKit in 895 s, tui timing in 23 s,
  integration (full) in 316 s, golem actor detail in 65 s and web on
  Cluster in 32 s: "every tier passed". The golem actor detail server
  log is kept as
  `code/shem-console/evidence/ticket-453/golem-actor-detail-server.log.gz`.
- 2026-12-31: closed (fixed).
