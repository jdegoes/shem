---
id: 273
title: "Console: packaging, the Effect version, and release"
state: open
kind: chore
area: [console, console-web, console-tui]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [381, 784, 915, 916, 923]
resolution: null
closed_by: null
---

## Problem

The console ships with Shem (`shem console`). It is built on Effect UI
(decision 915), which needs `effect` 4.2+: #189 bumps `code/shem` and
`code/shem-console` to `effect` 4.2.3 (Shem's dev dependency from `^4.1.2`, its
peer range `^4.0.0` kept, and `@effect/platform-node-shared` from 4.1.2) and
keeps Shem's suites green. The Golem packages stay on their pinned `effect`
until #381 (decision 916); the console needs none of them, since it reaches
Golem over HTTP. The terminal host runs on Bun (OpenTUI's FFI needs Bun
1.3.14+ or Node 26.4+; Node here is 26.0.0), and its packaging is #379's. The
web bundle, fonts and their licences included, must work offline.

## Expected

- The package's dependencies and versions (`effect` 4.2.3 and its Effect UI
  modules, Playwright as a dev dependency) pinned and documented; the bundle
  built into it; `code/README.md` and the publish script cover it.

## Plan

- Part of #187 (the umbrella).
- After #189 (which does the bump); #379 packages the terminal host on Bun.
- Depends on: #189 (the package on Effect UI and the first slice on both hosts).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

File names proposed, in `code/shem-console`, under `npm test`.

- **Unit** (`test/unit/bundle.test.ts`): the built web bundle references no
  network URL; every font ships with its licence file; the package depends on
  no `code/shem-golem` package and on nothing outside `code/`.
- **Integration** (`test/integration/clean-install.test.ts`): `npm pack` makes
  the package's tarball; a temporary npm cache is primed with its locked
  dependencies (`npm cache add` of each tarball the lockfile names); `npm
  install --offline --cache <that cache>` of the tarball into a temporary folder
  succeeds with no request to the registry (the test fails on one, through a
  registry URL set to a closed port); and the installed `shem console --web`
  starts against #331's throwaway `shem dev` app.
- **System** (`test/system/web/offline.walk.ts`): Playwright with every
  non-loopback request blocked walks the first slice in that offline install.
- `code/README.md` and `scripts/push-shem.sh` cover the package.
- **Platforms** (open from #189, decision 923): the terminal host runs and
  meets #189's timing budgets on Linux (Bun) and on Node 26.4+ (macOS and
  Linux), measured in CI or on a machine that has them, with the numbers
  added to `research/console-ui-architecture.md`.
