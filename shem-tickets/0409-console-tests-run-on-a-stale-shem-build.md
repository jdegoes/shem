---
id: 409
title: "Console tests: the build tier runs on a stale ../shem build"
state: closed
kind: bug
area: [console, tests]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: []
resolution: fixed
closed_by: null
---

## Problem

The console's `npm test` and `npm run properties` copy `../shem` into
`node_modules` (`npm run reinstall`), and that copy is `../shem`'s built
`dist/`. Nothing rebuilt `dist/`. After a merge that changed
`code/shem/src` (ticket 336's `--token-env` for `shem console`), the TUI
tier failed with "shem: Unrecognized flag: --token-env in command shem
console" on the old build, not on the code. It hit twice on
2026-12-30: the lead's verify tree, and the web frame's worktree after
merging main. It would hit CI and every new worktree too.

## Expected

The build tier rebuilds `../shem` when its `dist/` is missing or older
than any file under its `src/`, and says that it did. A rebuild, not a
refusal: refusing would only teach a manual rebuild.

## Plan

- `code/shem-console/test/shem-build.mjs` checks `dist/`'s oldest file
  against `src/`'s files (shem's build removes `dist/` and writes every
  file anew) and runs `npm run build` in `../shem` when it is stale,
  printing which file was newer.
- `test/tiers.mjs`'s build runs it before `npm run reinstall`.

## Done when

- **Unit:** `test/unit/shem-build.test.ts`, planted on a fake shem
  package in a temporary folder: a missing `dist/` is built; a current
  one is left alone; a `src/` file touched after the build is rebuilt
  and named; and the build tier's command runs the step first.
  `test/unit/test-scripts.test.ts` checks the build command.
- The console's `npm test` passes.

## Log

- 2026-12-30: filed and fixed at the coordinator's direction. Run on the
  lead's verify tree, the step found `src/shem/internal/local.ts` (ticket
  404's fix) and two more newer than `dist/`, and rebuilt it.
