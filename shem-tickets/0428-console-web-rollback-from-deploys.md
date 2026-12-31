---
id: 428
title: "Console web: rollback from Deploys, its preview and its dialog (C20)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: [1140]
resolution: null
closed_by: null
---

## Problem

Ticket 225 builds the Deploys screen, but rollback is a write and needs
the dialog frame (#208), Retry (#209) and What-if (#214), none of them
built. Decision 1140 split rollback out of 225 so the screen can land
first.

## Expected

Rollback, where the provider has deployments (Cloudflare, code only;
Golem, decision 514), per G-UI §6: it first shows the actors the older
code cannot read, What-if of sample inputs on it, and on Golem a sampled
preview; production asks for the typed version. The preview loads the
older version's module, built from that version's commit, through the
backend (C20), in a child process that holds neither the connection's
token nor the model's key.

## Plan

- After #225, #208, #209 and #214.
- Depends on: #225 (the Deploys screen), #208 (the dialog frame,
  confirmation, refusals, stale guard and copy as command), #209 (the
  Retry dialog), #214 (What-if and the reach).
- Terminal counterpart: #369.
- Part of #187 (the umbrella).
- Map items: C20 (`research/console-functionality.md`).

## Done when

- **Unit** (`test/unit/`): in `deploys.test.ts`, production asks for the
  typed version; a write key opens the dialog, never writes on one
  letter (ticket 340's rule); a read-only connection offers no rollback
  and sends nothing but GETs (decision 985).
- **Integration** (`test/integration/`): `rollback-sandbox.test.ts`: the
  older module's child process (read from the test: its environment and
  argv) holds neither the token nor the model's key. Under `npm run
  properties`, on a throwaway Cloudflare local server (Miniflare,
  shem-cloudflare's harness) with two deployments: the preview loads the
  older module and lists the actors it cannot read, What-if of sample
  inputs runs on it, and a rollback lands; Golem's sampled preview on a
  throwaway Golem server that shem-golem's harness starts.
- **System** (`test/system/web/`): under `npm run properties`, the
  rollback dialog on the Cloudflare local server, keyboard only.
- The Shem guide (`code/shem/src/shem/README.md`) and the website
  document it, per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: split out of ticket 225 by the console's lead (decision
  1140).
