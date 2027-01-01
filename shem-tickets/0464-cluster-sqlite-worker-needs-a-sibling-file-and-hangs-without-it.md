---
id: 464
title: "Cluster: the SQLite worker needs a file beside the code, and without it the store can hang"
state: closed
kind: bug
area: [provider-cluster]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-31
updated: 2026-12-31
decisions: [1054, 1066]
resolution: fixed
closed_by: null
---

## Problem

Ticket 443 (3004e74b7, decision 1054) moved each SQLite file's writing
connection into a worker thread, started as
`new Worker(new URL("./sqlite-worker.js", import.meta.url))`.

- **A bundled app has no such file.** The console bundles Cluster's
  `test/console-runner.ts` into one file in a temporary folder (ticket
  463). Its "web on Cluster" CI tier failed in run 53044610930, on
  ubuntu-24.04 and macos-15-intel: "the Cluster runner exited 13:
  unsettled top-level await". Any user who bundles an app that hosts
  Cluster meets the same.
- **Without it, the store can hang.** The worker is unreferenced from
  the start. When it dies at load, its port closes, and the event loop
  can drain before the worker's `exit` event is heard, so the store's
  open never settles. With the console's bundle, 9 of 30 runs exited 13
  that way, and 21 exited 1 with "Cannot find module".

## Expected

- The worker depends on no file beside Cluster's code, so a bundle just
  works.
- A worker that fails to start, errors, or exits before it is ready
  fails the store's open at once, with an error naming the worker. It
  never hangs.

## Plan

- Start the worker from its own source (`eval`): `sqlite-worker.ts`
  exports one self-contained function, which the store starts as
  `(<source>)()`. Bundlers copy it with the rest of the code.
- Keep the worker referenced until its `open` is answered, and fail the
  open on its `error` or `exit` before then.
- Check every place in `code/` that bundles Cluster's code.
- Say how to bundle Cluster in the guide and on the website.

## Done when

- A test bundles a Cluster host with esbuild and runs it. It fails
  first on main and passes with the fix.
- A worker that cannot start fails the open within its gate. A mutant
  that swallows the worker's error is caught.
- The guide and the website's Cluster page say how to bundle.

## Log

- 2026-12-31: filed from the console's CI run 53044610930 (the
  coordinator), ranked top.
- 2026-12-31: reproduced on main: the console fixture's esbuild bundle
  of `test/console-runner.ts`, alone in a folder, exited 13 in 9 runs
  of 30 and 1 ("Cannot find module .../sqlite-worker.js") in 21.
- 2026-12-31: fixed (decision 1066).
  - `src/sqlite-worker.ts` exports one self-contained function, and the
    store starts it from its source with `eval: true`.
  - The worker stays referenced until its `open` is answered. An error
    or exit before then fails the open with "the SQLite worker of FILE
    failed to start: ..." or "exited before it was ready (code n)".
  - esbuild's `keepNames` wraps names in a `__name` helper defined
    outside the function. The worker failed at once with "__name is not
    defined", so its source defines `__name` as the identity.

  `test/worker-start.ts`:
  - WS-1: a worker that loads a missing module, throws, or exits fails
    the open naming the worker, and the child process ends on its own.
    Each mode runs 10 times; the longest child took 381 ms.
  - WS-2: the host bundled plain, minified, and with `keepNames`, alone
    in its folder, starts and answers its calls.

  Mutants (`test/worker-start-mutants.mjs`), each caught exactly:
  `unref-at-start`, `exit-unheard` and `error-swallowed` by WS-1;
  `worker-from-file` and `names-unshimmed` by WS-2.
- 2026-12-31: every bundler of Cluster's code in `code/` checked. Only
  the console's fixture bundles it (ticket 463); the Cloudflare tests'
  esbuild bundles name Cluster only in comments, and the website builds
  none of it. The guide and the website's Cluster page say how to
  bundle.
