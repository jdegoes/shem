---
id: 413
title: "shem serve --provider cloudflare-local: the inspection routes answer 403 on loopback"
state: closed
kind: bug
area: [cloudflare, serve]
assignee: cf-413 agent
created: 2026-12-31
updated: 2026-12-31
decisions: [496]
resolution: fixed
closed_by: "Ticket 413: cloudflare-local's Worker gets serve's inspection mode and the module's verifier"
---

## Problem

The 197 agent (the console's Connect, ticket 197) found that
`shem serve --provider cloudflare-local` answers 403 on every
inspection route when bound to loopback, with or without a token.

That contradicts Shem's guide (`code/shem/src/shem/README.md`, the
`serve` bullet): "The inspection routes are open bound to loopback,
off with `--no-inspect` (403), and beyond loopback answer only
through the module's verifier".

The cause is in `code/shem-cloudflare/src/app-host.ts`. `hostApp`
calls `host({ actors, functions })` without `inspection`, so the
Worker never receives `serve`'s open mode or the module's verifier
(`Cli.app(definitions, layer, { inspection })`), and it fails closed.

## Expected

Under `--provider cloudflare-local`, as under memory and SQLite:

- bound to loopback, the inspection routes are open;
- with `--no-inspect`, they answer 403;
- beyond loopback, they answer only through the module's verifier
  (403 without one, 401 for what it refuses).

## Plan

- Reproduce it with the 197 agent's repro, recorded in the Log.
- Pass the inspection through from `hostApp` to `host`: `serve`'s
  mode and the module's verifier.

## Done when

- A test shows the routes open on loopback, 403 under `--no-inspect`,
  and through the verifier beyond loopback (403 without one, 401
  refused, 200 accepted). It fails before the fix.
- `shem-cloudflare`'s `npm test` passes, and `shem`'s if it changed.
- The guide and website are accurate, with any change documented.

## Log

- 2026-12-31: filed from the 197 agent's finding.
- 2026-12-31: reproduced with a new test,
  `code/shem-cloudflare/test/ticket413-serve-inspection.mjs` (in the
  `test` suite). It runs the installed `shem serve --provider
  cloudflare-local` and asks `GET /counter/<key>` and `GET /?calls`.
  Beyond loopback is exercised locally: `--host 0.0.0.0`, reached at
  127.0.0.1, as core's ACT13 does, so no hostApp-level stand-in was
  needed. The module with a verifier is
  `test/cli-app-inspection.ts`, `Cli.app(..., { inspection:
  Http.bearer({ token }) })`. Before the fix (the fix stashed, the
  test alone): exit 1. T413-1 got 403 on both routes bound to
  loopback, and T413-2 got 403, not 401, with the module's verifier.
- 2026-12-31: the fix. `hostApp(application, { inspection: mode })`
  (`src/app-host.ts`) gives `host` a verifier for the mode: `open`
  accepts every request, `module` uses the module's verifier
  (`Cli.app`'s `inspection`, none: 403), and `off` uses none (403).
  Left out, as in `deploy cloudflare`'s entry, nothing changes.
  cloudflare-local's launcher (`src/local.mjs`) takes `inspection`
  in its start options and writes it into the entry. Core passes the
  mode to a launcher (`LocalOptions.inspection`): `serve` gives its
  own (`module` while it is not yet known, which never opens by
  mistake), and a command in process gives `open`, as memory's
  `openInspection` does. Past the gate, `GET /?calls` answers its own
  501 on Miniflare (listing calls needs the account REST API), and the
  test expects that. The guide's `--provider` bullet, the website's CLI
  guide and Cloudflare page, and shem-cloudflare's README describe it.
- 2026-12-31: runs. `node test/run.mjs test
  ticket413-serve-inspection.mjs` exit 0 (2 oks). shem-cloudflare
  `npm test` exit 0 (384 passed, 111 files). shem `npm test` exit 0
  (1379 passed, plus ticket 115's known TODO). Its first run exited 1
  on three type-oracle steps (types-requirements:fast, options,
  types-grammar), which typecheck shem-cluster and shem-golem: those
  packages had no `node_modules` in this fresh worktree. After `npm
  ci` there, the rerun passed. shem-website `npm test` exit 0 (0
  broken links). `markdownlint .` exit 0.
