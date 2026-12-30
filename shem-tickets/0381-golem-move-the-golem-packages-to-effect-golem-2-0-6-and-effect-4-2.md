---
id: 381
title: "Golem: move the Golem packages to effect-golem 2.0.6 and effect 4.2"
state: open
kind: chore
area: [provider-golem]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [915, 916]
resolution: null
closed_by: null
---

## Problem

Ticket 189 moves `code/shem` and `code/shem-console` to `effect` 4.2.3
(decision 915). The Golem packages cannot follow on their own:
`code/shem-golem/package.json` depends on `@golemcloud/effect-golem` 2.0.5,
which pins `effect` 4.0.0 exactly, and overrides `effect` to 4.0.0. The newest
release, `@golemcloud/effect-golem` 2.0.6, pins `effect` 4.2.1 exactly; none
published supports 4.2.3 (npm registry, 2026-12-30). Decision 916 keeps Golem on
its pin meanwhile, so Golem's provider builds against a different `effect` than
core.

## Expected

- `code/shem-golem` on `@golemcloud/effect-golem` 2.0.6 and `effect` 4.2.1 (or
  a later release that matches core's), with its override updated, and its
  generated components rebuilt.
- Core's peer range (`^4.0.0`) still admits the version Golem uses.

## Plan

- Independent of the console: nothing in `code/shem-console` needs Golem's
  packages (decision 916), so no console ticket waits on this one.
- After #189's bump of core, so Golem is moved once, against the rebuilt core.
- Read `@golemcloud/effect-golem` 2.0.6's changes for anything Shem's Golem
  provider uses before moving; a break is its own bug ticket.

## Done when

- **Unit and integration:** `npm test` in `code/shem-golem` passes, every part
  of its `test.sh`, each on its own throwaway Golem server (never an outside
  one), with `SHEM_GOLEM_KEEP_LOG` set and the logs kept with the run.
- **Property:** `npm run test:parallel` in `code/shem-golem` passes, and the
  core suites Golem's run refreshes (`npm test`, each `npm run properties`
  suite in `code/shem`) still pass.
- `code/README.md` and the Golem package's README name the new versions.
- **System:** the console does not use Golem's packages, so a `shem` CLI end to
  end on the new versions: `code/shem-golem/test.sh`'s CLI runs (`shem deploy`,
  a call, `shem inspect`, `shem events --golem`) against the suite's throwaway
  Golem server pass unchanged.
