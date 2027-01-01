---
id: 471
title: "Console runner: `--changed` chooses before it waits for the lock, and diffs against the base's tip, not the merge base"
state: open
kind: test
area: [console, tests]
assignee: console lead
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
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
