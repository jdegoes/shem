---
id: 434
title: "The website's schema check reads ../shem/dist without holding the core's lock"
state: open
kind: test
area: [website, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

The website's `prebuild` runs `scripts/output-schema.mjs`. Where the
core is built beside the site, the script imports
`../shem/dist/src/shem/Cli.js`. It takes no lock. Meanwhile
`code/shem/test/lock.mjs` holds a package's lock while its `build`
deletes and rewrites `dist/`. Cluster's and Cloudflare's reinstalls take
the core's lock with `--copies`, but the website does not.

On 2026-12-31, ticket 432's agent started the website's `npm test` in
the same worktree as the console's `npm test`, whose build step rebuilds
`code/shem/dist`. The website's prebuild failed with
`ERR_MODULE_NOT_FOUND` on `dist/src/shem/internal/function.js`,
with exit code 1. It should have refused loudly, as the lock does
elsewhere. Instead it broke midway, with an error that points at the
module rather than at the race.

## Expected

The website's schema check holds the core's lock while it reads
`../shem/dist`, as the `--copies` reinstalls do. It fails loudly at once
when a build of the core is going.

## Plan

- Run `output-schema.mjs` under `node ../shem/test/lock.mjs hold build
  --copies ../shem`, or the lock's closest form for a reader. Where the
  core is absent, as in Pages' CI, the check stays as it is.

## Done when

- **Test**: a planted case holds the core's build lock, then runs the
  website's prebuild. The prebuild exits non-zero at once and names the
  lock's holder. Without the lock held, it passes.
- `code/shem-website`'s `npm test` passes, and Pages' CI build, which
  runs without the core, is unchanged.

## Log

- 2026-12-31: filed by the console's lead from ticket 432's agent's
  report.
