---
id: 553
title: "Tests: mutant batches lose their logs under the runner"
state: closed
kind: test
area: [tests]
assignee: agent-a823
resolution: fixed
closed_by: agent-a823
created: 2027-01-01
updated: 2027-01-01
decisions: []
---

## Problem

A mutant batch keeps its log folder when it fails, and says "logs in
its folder". Under the runner that folder is in the file's TMPDIR. The
runner counts its files as left behind and deletes them, because no
batch names the folder in `SHEM_KEPT_LIST` (ticket 515). So a
failing batch's own evidence is lost: ticket 547 lost a harness
error's output this way.

## To do

- Fix it once, in the shared path every batch goes through
  (`runBatch` in core's `test/mutant-run.mjs`, or the kept-list
  code), not in each batch.
- Have `test/mutant-check.mjs` prove every batch uses it, with a
  self-test of a failing toy batch under a kept list.

## Fix

- `test/mutant-run.mjs`: `runBatch`'s one exit (`finish`) names a
  failing batch's log folder in `SHEM_KEPT_LIST`, through the exported
  `keepLogs(dir)`. A passing batch names none. Outside the runner it does
  nothing.
- `test/mutant-check.mjs`:
  - A toy batch is run failing (its mutant not caught in its words) and
    passing, each under a kept list of its own. The failing one lists its
    folder, and the passing one lists nothing.
  - Mutant `logs-unkept` (the keep gone, as on main) is caught.
  - Its scan flags a batch the runner runs (`<package>/test/`) that
    keeps a log folder through neither `runBatch` nor `keepLogs`.
    The scan found one, `shem-cloudflare/test/attach-bound-mutants.mjs`,
    which has a runner of its own, and it now calls `keepLogs`. Six
    other batches with runners of their own keep no folder. Golem's
    batches run under its own `test.sh`, not the runner.
- Through the runner: startup-mutants with one mutant's `expect` broken
  by hand failed, and the runner kept its folder beside its output ("the
  folder it kept ... is kept at"). In ticket 518's suite, on main, the
  same folder's 16 files were counted as left and deleted.
  attach-bound-mutants passed through the runner. mutant-check passes,
  66 ok, with every package built.

## Log

- 2027-01-01: filed by agent a823 from ticket 547.
- 2027-01-01: fixed by agent a823, once, in runBatch.
