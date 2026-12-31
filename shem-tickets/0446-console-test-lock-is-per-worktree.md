---
id: 446
title: "Console: the test lock is per worktree, so batches never queue against runs elsewhere"
state: open
kind: test
area: [console, tests]
assignee: console lead
created: 2026-12-31
updated: 2026-12-31
decisions: [1169]
resolution: null
closed_by: null
---

## Problem

`test/run.mjs` took its lock in the package's own folder
(`$SHEM_CONSOLE_LOCK_DIR`, default the package). Each worktree of the
repository has its own copy of the package, and so its own lock.

The train of 441, 444 and #197 ran `npm run properties` in one worktree
while ticket 438's repeat batches ran 8 files at a time in another. The
train's "web on Firefox" took 1339 s, against about 600, and
`connect.walk.ts` lost a `page.goto` to its 30 s timeout. The standing
rule that repeat batches take the suite lock was silently void across
worktrees. A shared folder set by hand in every agent's environment
would fail the same way the first time one is forgotten.

## Expected

One test lock for the whole machine, whatever worktree a runner starts
from, with `SHEM_CONSOLE_LOCK_DIR` kept as the override for a test's
own nested runs.

## Plan

- `test/lock-dir.mjs`: the lock folder is `shem-console-test-lock`
  under `os.tmpdir()`, made if absent, unless `SHEM_CONSOLE_LOCK_DIR`
  names another. `test/run.mjs` takes it (decision 1169).

## Done when

- **Unit** (`test/unit/lock-dir.test.ts`): two runners from different
  worktree paths contend for the same lock. A planted twin that locks
  each worktree's own folder lets both hold one at once and fails the
  law. The override is kept, and an empty one means the default.
- Under decision 1126 (a runner change): every tier, once, on the
  merged tree.

## Log

- 2026-12-31: filed by the console's lead at the coordinator's request,
  from the train's Firefox failure. Until this lands, every console
  agent sets `SHEM_CONSOLE_LOCK_DIR` to one shared folder by hand.
- 2026-12-31: the unit file passes, 3 of 3.
