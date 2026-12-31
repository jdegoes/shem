---
id: 413
title: "shem serve --provider cloudflare-local: the inspection routes answer 403 on loopback"
state: open
kind: bug
area: [cloudflare, serve]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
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
