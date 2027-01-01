---
id: 471
title: "Console runner: `--changed` chooses before it waits for the lock, and diffs against the base's tip, not the merge base"
state: closed
kind: test
area: [console, tests]
assignee: console lead
created: 2027-01-01
updated: 2027-01-01
decisions: [1240]
resolution: fixed
closed_by: console-changed-after-lock
---

## Problem

Ticket 437's `node test/run.mjs --changed <base>` chooses its tiers and
files once, at start. Seen on ticket 483's run, two gaps in what it
chooses from, not in the choice itself:

1. **It chooses before it waits for the lock.** `test/run.mjs` computes
   `choice` (line 61) before the loop that takes the lock (line 74).
   The first 483 run was queued when the branch changed only
   `dialog-frame.walk.ts`, so it chose that one web file. `walk.ts`
   then changed while the run waited, and the run would have run the
   old choice against the new tree. The selector was right about what
   it saw: on the new tree `node test/related.mjs test/system/web/walk.ts`
   gives all 21 web walks, `walk-start.test.ts` (integration) and
   `parity.test.ts`, and the requeued run chose exactly those. A
   harness file is not skipped.
2. **It diffs two-dot.** The change is `git diff --name-only <base>`,
   the tree against the base's tip. On a branch behind `origin/main`,
   main's newer commits count as the branch's change. 483, rebased onto
   main, changed 3 files; a moment earlier, not rebased, the same branch
   counted 31, among them `code/shem-cluster/` files, so it chose every
   tier. Ticket 225's properties run counted 78 files for 30 of its own.
   This over-selects, which is safe but costs whole suites, and it
   contradicts the rule that `--changed origin/main` covers the
   branch's own change.

## Expected

- The choice is made on the tree the tiers run on: after the lock is
  taken. Or the runner records HEAD and the tree's state at the choice
  and, once it holds the lock, refuses (exit 2, saying both) when they
  moved.
- The change is the branch's own: `git diff --name-only
  $(git merge-base <base> HEAD)`, plus the working tree's changes and
  untracked files.

## Done when

- A planted case in `test/unit/changed.test.ts`: a change to
  `test/system/web/walk.ts` alone chooses every web walk that imports
  it, plus `walk-start.test.ts` and `parity.test.ts` (the import-graph
  rule, pinned for a harness file).
- A planted case: a base ahead of the merge base chooses only the
  branch's own files. It fails first with the two-dot diff.
- A planted case: a tree changed between the choice and the lock is
  either rechosen or refused, whichever the fix picks. It fails first
  on today's runner.
- Unit passes, and one `--changed` run on a changed runner runs
  everything (decision 1126: the runner changed).

## Log

- 2027-01-01: filed by the console lead from ticket 483's runs, at the
  coordinator's request to check 437's selector on a test helper.
- 2027-01-01: fixed on branch console-changed-after-lock (decision 1240,
  provisional). `changedSince` in `test/changed.mjs` diffs from
  `git merge-base <base> HEAD`, with the working tree and the untracked
  files of the whole repository. `chooseUnderLock` chooses and says it
  before the wait, then, once the lock is held, compares HEAD and a
  digest of the working tree and untracked files, and chooses again if
  either moved (chosen over refusing: no requeue). Three cases in
  `test/unit/changed.test.ts`, fail-first on today's code extracted
  into the same functions: the merge-base case failed (the two-dot
  diff counted main's newer file), and the lock case failed (the first
  choice kept). The `walk.ts` case passed on today's code, as this
  ticket found the selector right; it failed on a planted twin that
  drops the harness file from vitest's inputs (`expected [] to include
  'test/system/web/actor-detail.walk.ts'`).
- 2027-01-01: the runs, at 69c439b43 (this branch rebased onto main
  b88778db2), each its own step with an exit file: `node test/run.mjs`
  exited 0 (every tier: unit, integration, web, tui, parity,
  acceptance), and `node test/run.mjs --properties` exited 0 (every
  tier: unit (full budgets), web timing, web on Firefox, web on
  WebKit, tui timing, integration (full), golem actor detail, web on
  Cluster). The golem actor detail tier's kept server log is in
  `code/shem-console/evidence/ticket-471/`. Closed, fixed.
- 2027-01-01: decision 1203's rerun on the merged tree, at 1dc085127
  (squashed onto main eaed72a76): `node test/run.mjs --changed
  origin/main`, its own step with an exit file, counted 9 files from
  merge base eaed72a76, chose every tier (the runner changed) and
  exited 0. Properties stands from both sides' runs.
- 2027-01-01: decision 1203's rerun at 082a1abb2 (squashed onto main
  133e17879), which held the test lock once queued: `node test/run.mjs
  --changed origin/main`, its own step with an exit file, exited 0
  (build, then every tier: unit, integration, web, tui, parity,
  acceptance). The console lead had judged it not needed, since main's
  new commits changed only `code/shem-cluster/src`, which none of this
  ticket's files import (decisions 1127 and 1203). It was already far
  along, so the coordinator let it finish, and it stands as evidence
  on that tree. Main moved again before landing, with no change to
  `test/run.mjs`, `test/related.mjs`, `test/changed.mjs` or the lock
  files, so no further run.
- 2027-01-01: decision 1203's CI line, added by the console lead:
  Console run 53157837809 on jdegoes/shem 73a0268, the first green
  run at or after this ticket's sync 16ea86e, all 8 jobs green.
