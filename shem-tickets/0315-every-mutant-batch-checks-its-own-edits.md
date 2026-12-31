---
id: 315
title: "Every mutant batch's --check says whether each edit applies exactly once, by the batch's own code"
state: closed
kind: test
area: [tests]
assignee: agent-aaa7914e7a311b36e
created: 2026-12-28
updated: 2026-12-29
decisions: [957]
resolution: fixed
closed_by: "(#315)"
---

## Problem

Before a landing runs its suite, it checks that every mutant's edits
still apply exactly once to the code it targets. A stale edit would
otherwise surface only after hours, as a harness error. Today that
check (`mutcheck`, landing tooling outside the repository) does not ask
the batch files. It re-parses each `test/*-mutants.mjs` in Python and
guesses where each edit's file is named. It has misread a batch three
times:

- a package whose `dist` was not built printed a count of -1;
- a refused package's glob matched nothing, and the cutter wrote its
  output over a batch file in the tree (`check-seed-mutants.mjs`);
- `shem-cloudflare/test/attach-bound-mutants.mjs` names its one target
  in a module constant (`const FILE = ...`) with `[from, to]` edits,
  which the parse did not know, so every edit read as -1 (t304-land6's
  hold, 2026-12-28).

Each misreading held a landing for a checker fault, not a code fault.
The batches already know their own files and edits; only they should
be asked. Half of them (16 of 32 in `code/`: 13 in `shem-cluster`, 3 in
`shem`) already have a `--check` of their own that counts each
edit. Each is written separately. The other 16 (10 in `shem`, 5 in
`shem-cloudflare`, 1 in `shem-cluster`) have none.

## Plan

- Ticket 143 gives `runBatch` (`code/shem/test/mutant-run.mjs`) a
  `--check` mode that runs only the matcher and expectation checks, and
  copies and runs nothing. Once 143 lands, extend that mode: for each
  mutant, each edit's `from` is found exactly once in its file. Read the
  file as `runBatch` itself resolves it, so the check and the run
  cannot disagree. Say each failure by name: the mutant, the file, and
  "not found" or "found N times".
- Give each batch with its own runner (no `runBatch`; today
  `shem-cloudflare`'s `attach-bound`, `input-bound`, `same-key` and
  `evict-cut` batches) the same `--check`, through a shared helper,
  so they keep no logic of their own. Or move them onto `runBatch`,
  where that fits.
- Make the 16 hand-written `--check` modes use the shared one.
- A test: every `test/*-mutants.mjs` in `code/` answers `--check`; a
  stale edit, a missing file and an edit found twice are each refused
  in their words (fixtures).
- The landing tooling then runs each batch's `--check` and nothing else.
  `mutcheck-own.py` is retired.

## Notes

`runBatch` is agent a823's: the change to its `--check` is made with
it. The decision is 957 (provisional): a mutant's edits are checked by
the batch's own code, never by a re-parse.

## Log

- 2026-12-29: built on main once ticket 143 landed (d4d0d7dd6), whose
  `--check` ran only the matcher and expectation checks. The filing
  lands with the work, as one commit.
  - `code/shem/test/mutant-run.mjs` has one way to apply edits,
    `applied(text, edits)`, which a run's copy uses and so does the
    check. `editFailures(root, mutants, file)` reads each mutant's
    files in the package as the run reads them. `[from, to]` edits are
    in the mutant's `file` or the batch's, and `[file, from, to]` edits
    name their own. The edits are made in order, and it says each
    failure by name: `mutant <name>: <file>: not found: ...`, `found N
    times: ...`, `no such file` (with "is the package built?" for a
    `dist` file), or "its edits name no file". `checkEdits({ title,
    root, mutants, file })` prints them and gives the exit code.
    `runBatch`'s `--check` now runs it after the expectation checks;
    `--check-expect` still runs those alone.
  - The 18 hand-written `--check` blocks (15 in `shem-cluster`, 3 in
    `shem`) are gone: `runBatch` answers for them.
  - The batches with runners of their own are not moved onto
    `runBatch`, since each runs its target its own way (a Worker bundle,
    a source directory by environment variable, or Golem's mutants
    applied in place). Instead each now applies its edits with
    `applied` and answers `--check` through `checkEdits`: Cloudflare's
    `attach-bound`, `evict-cut`, `input-bound` and `same-key`, and
    Golem's `scripts/input-bound-mutants.mjs` and
    `scripts/receipt-retention-mutants.mjs`. For Golem's,
    each file it names relative to the script is made relative to the
    package root, as its run resolves it. Golem's `--check` keeps its
    check that each mutant has a judged entry with an exact set.
  - `test/mutant-check.mjs`, in core's `npm test` after the build:
    - fixtures for each refusal and for edits made in order;
    - a scan of all 36 batch files in `code/` (each answers `--check`
      through `runBatch` or `checkEdits`, and none counts an edit
      itself), with plants the scan must flag;
    - each core batch run with `--check`.

    A823's ticket 313 batch `gates-derive-mutants.mjs` has a
    hand-written `--check`, and the scan refuses it until that block is
    dropped.
  - The landing tooling's `mutcheck4.sh` (outside the repository)
    builds each package and runs every batch's own `--check`, nothing
    re-parsed; `mutcheck-own.py` is retired. On this tree all 36
    batches answered ok.
- 2026-12-29 (a823's review of the runBatch part, both points required
  by the coordinator before it is queued):
  - A run read a `[file, from, to]` edit as `[from, to]`: `runOn` took
    `m.file` and `m.edits` whole, while `--check` named the edit's own
    file. Now the run's files and edits come from `editsByFile`, the
    function `--check` reads them with (the control's files and the
    shared-file guard too).
  - `applied` put `to` in through `text.replace(from, to)`, which reads
    `$&`, `$1` and `$$` in `to` as patterns. This predates 315, but it
    is now the only edit path, so it uses `text.replace(from, () =>
    to)`.

  Each fix has a case in `test/mutant-check.mjs`. One fixture puts
  `$&`, `$1` and `$$` through `applied`. The other is a runBatch batch
  in a scratch package with a `[file, from, to]` mutant over two files
  and a `$&` in a `to`, checked by `--check` and run, each caught by its
  words. With the old `replace`, both cases fail. With the old edit
  path, the run fixture crashes the gate.
- 2026-12-29 (t315-land2 held on mutcheck4): ticket 293 landed a new
  Cloudflare batch, `test/reconnect-bounds-mutants.mjs`, with a
  hand-written `--check` that counted its edits itself. Its block goes;
  runBatch answers `--check`. All 37 batches in `code/` now answer
  through the shared check.
- 2026-12-30 (t315-land4 held after the lock, by its merged-tree
  mutcheck4 once main moved): main had added two batches with
  hand-written `--check` blocks, Cluster's `gates-stall-mutants.mjs`
  (runBatch: its block goes) and Cloudflare's
  `trigger-at-first-mutants.mjs` (its own runner: `--check` by
  `checkEdits`, its edits made by `applied`). All 39 batches in `code/`
  answer through the shared check.
- 2026-12-30: ticket 329 folded into this commit by the coordinator's
  order. Each mutant run's copy is a folder of its own under the system's
  temp folder, `privateCopy`, removed alone. runBatch's end had removed
  the package's whole `.mut/`, which took a copy from a batch running
  beside it. t315-land6 was stopped two minutes into its lock for this.
