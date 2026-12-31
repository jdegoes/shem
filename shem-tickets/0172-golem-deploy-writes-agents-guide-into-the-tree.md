---
id: 172
title: "Golem's part shared fails tree-unwritten on a fresh tree: the prebuilt deploy runs golem in the tree, which writes its agent guide there"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: aaa7914e7a311b36e (after ticket 118's F1)
created: 2026-12-26
updated: 2026-12-31
decisions: [873]
resolution: "Fixed by ticket 318"
closed_by: "5dca518 (#318)"
---

## Problem

Every Golem server part except `old` runs under
`node scripts/golem-server.mjs --prebuilt` (`scripts/per-part.mjs`).
`--prebuilt` deploys the app as it was built, from the package
directory itself, the tree under test. On its first run in a tree,
Golem 1.6.5's deploy plans "missing or incompatible dependencies or
configurations" and writes its agent guide into the package:

- `shem-golem/AGENTS.md`, a Golem-managed section;
- `shem-golem/.agents/skills/golem-*/SKILL.md`, 78 skills;
- a `shem-golem/.claude -> .agents` link.

All of these are gitignored (`code/shem-golem/.gitignore`). But
`scripts/tree-copy-check.mjs` snapshots code/ before each part and
compares it after, ignored files included. So on a fresh tree, the
first server part fails `tree-unwritten` (ticket 32's R10), naming
those files, whatever its checks said. A tree that ever ran a deploy
already holds them, so its later parts pass.

Seen at ticket 118's last-stage landing (2026-12-26). `t118k`'s part
shared failed with `not ok - tree-unwritten: part shared wrote nothing
to code/ ... shem-golem/.agents/skills/golem-add-agent-effect/SKILL.md,
...`. The files were dated 18:44:58, just after the part's server was
ready. Its log shows the deploy's planned changes as `update
.../shem-golem/AGENTS.md` and 78 `update .../.agents/skills/...`. The
tree A3 landed from (`t118i`) has held the same files, identical, since
2026-12-25 16:43, so its parts never saw them appear.

## Workaround until fixed

Each landing warms its tree first, so its Golem parts start in the
state every earlier landing's tree was in:

- copy the three items, which are identical across trees for Golem
  1.6.5, from a tree that ran a deploy;
- or run one deploy there before the verdict.

John's machine keeps a script that does the first:
`/Users/john/.tmp/t141-tools/warm-golem.sh <tree>`. The coordinator's
ruling of 2026-12-26 reran 118's part shared on its warmed tree.

## Expected

On a fresh tree, a server part leaves code/ as it found it, and
`tree-unwritten` holds.

## Plan

Choose one, by what the code allows:

- deploy `--prebuilt` from a copy of the package, as `old`'s builds and
  the guard part's patches already do (`treeCopy()`);
- or keep Golem from writing its guide (a setting of the CLI's, if 1.6.5
  has one);
- or have setup, which is not snapshotted, make the guide before the
  first server part.

Do not make the snapshot skip ignored files: a part that writes an
ignored file in the tree is still writing the tree.

## Done when

- A server part run on a fresh tree, with no `.agents`, `.claude` or
  `AGENTS.md`, passes `tree-unwritten`.
- A mutant that deploys in the tree again fails `tree-unwritten`, naming
  the guide's files.
- The workaround is no longer needed, and landings stop warming.

## Log

- 2026-12-31: closed as fixed by ticket 318 (5dca518, decision 873),
  which met the same failure at ticket 303's landing and took this
  ticket's first plan. `scripts/golem-server.mjs` sets
  `SHEM_GOLEM_SCRATCH_APP`, and `scripts/deploy.mjs` deploys from a copy
  outside `code/` (`scripts/scratch-app.mjs`), so Golem's check writes
  its guide there. `scripts/tree-copy-check.mjs --snap` deletes
  `AGENTS.md`, `.agents` and `.claude` first, so every run is the
  fresh-tree case. `scripts/deploy-place-gate.mjs` refuses a script that
  runs the check in the package, and the live mutant `deploy-in-package`
  is caught by `tree-unwritten`. f318c passed tree-unwritten for the
  shared and deploy parts on a fresh tree. Each Done-when item is met
  there, and no landing warms its tree any more.
