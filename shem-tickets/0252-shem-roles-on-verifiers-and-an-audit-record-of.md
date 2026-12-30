---
id: 252
title: "Shem: roles on verifiers, and an audit record of every write (S11)"
state: blocked
kind: feature
area: [core, http]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Permissions and Audit need verifiers that carry a role (read, operate, admin)
and an audit record of every write route.

## Expected

- **Roles** (S11): verifiers that carry a role (read, operate, admin); each
  route names the least role it needs (inspection read, writes operate,
  deploys and rollback admin), and a verifier below it is refused.
- **Audit:** every write route leaves one audit record: who (the verifier's
  subject), the role, the route, the target, the time and the result, kept by
  the provider and readable by a route, CLI command and MCP tool.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Step 7 of the map's "Order to build" (C36 Audit, with the writes).
- Unblocks (needed by, or a gain for): #224, #233, #274, and on the terminal
  #368, #375.
- Map items: S11 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/roles.ts`): on memory, each route refuses a role
  below its own; every write leaves exactly one record with its fields.
- **Integration:** `code/shem/test/cli-roles.ts`, over HTTP on a real `shem dev`
  SQLite app the test starts with a verifier of each role; per provider,
  `code/shem-cluster/test/roles.ts`, `code/shem-cloudflare/test/roles.mjs` and
  `scripts/roles.mjs` in `code/shem-golem/test.sh`'s `shared` part, each
  starting its own throwaway server.
- **Property** (`code/shem/test/properties/roles.ts`): every (route, role) pair
  is allowed exactly when the role is at least the route's; generated write
  sequences leave audit records one to one, with coverage over routes and
  roles.
- **Stay green:** the inspection gate's tests (`inspection-gate`).
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("roles and audit (#252)")` block in #224's
  `code/shem-console/test/system/web/audit.walk.ts` (Playwright over `shem
  console --web`) and in #368's
  `code/shem-console/test/system/tui/audit.frames.ts` (Bun under a pty), landing
  with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
