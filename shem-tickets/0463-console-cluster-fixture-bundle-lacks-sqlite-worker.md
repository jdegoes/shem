---
id: 463
title: "Console: the web on Cluster tier's bundled runner exits 13, since its bundle lacks Cluster's SQLite worker"
state: closed
kind: bug
area: [console, tests]
assignee: console lead
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: fixed
closed_by: null
---

## Problem

Console CI run 53044610930 (jdegoes/shem at e9bcd67) failed its
properties jobs on ubuntu-24.04 and macos-15-intel at the "web on
Cluster" tier, 4 s in:

```text
Error: the Cluster runner exited 13: Warning: Detected unsettled
top-level await at file:///tmp/shem-console-cluster-X3GxQv/console-runner.mjs
```

Ticket 443 (3004e74b7, decision 1054) moved Cluster's SQLite commits into
a worker: `shem-cluster.ts` starts
`new Worker(new URL("./sqlite-worker.js", import.meta.url))`. The
console's fixture (`test/fixture/cluster.ts`) bundles Cluster's
`test/console-runner.ts` with esbuild into one file in a temporary
folder. Nothing puts `sqlite-worker.js` beside it, so the worker cannot
start, the runner's top-level await never settles and Node exits 13.

## Expected

The fixture's bundle runs Cluster as Cluster's own tests do: the worker
is bundled beside the runner, as `sqlite-worker.js`.

## Done when

- `test/fixture/cluster.ts` bundles `src/sqlite-worker.ts` to
  `sqlite-worker.js` in the runner's folder.
- The web on Cluster tier fails first on main (exit 13) and passes with
  the fix.
- Unit and the web on Cluster tier pass (decision 1126: a test file
  only, plus the tier that runs it).

## Log

- 2026-12-31: filed by the console lead from CI run 53044610930.
- 2026-12-31: fixed in `test/fixture/cluster.ts`, which now bundles
  `src/sqlite-worker.ts` to `sqlite-worker.js` beside the runner. Before
  the fix, on main 11607af7c,
  `SHEM_CONSOLE_CLUSTER=1 vitest run --project web events.walk` failed
  (exit 1, "Cannot find module '.../sqlite-worker.js'"). With it the
  file passes 3 of 3 (exit 0). `tsc --noEmit` exits 0 and unit passes
  675 of 675 (exit 0). main-18 is making the worker need no sibling
  file. When that lands, this fixture returns to a plain single-file
  bundle, with a check that one starts. Closed.
