---
id: 215
title: "Console web: the Invoke dialog and New actor (C23)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 817, 915, 916]
resolution: null
closed_by: null
---

## Problem

Invoke calls a method from a form drawn from the method's argument and key
Schemas, with a key: call, trigger, submit, or schedule `--at`; it follows a
streamed answer; on a fork it is "live". New actor is get-or-create by key
("o-48213 exists: this calls it, it does not create one", decision 817). A held
actor queues it as a trigger.

## Expected

- The dialog per G-UI §4.12, printing `shem call` and the MCP tools.
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #359.

## Plan

- After #189; needs #208 and #214. Step 7 of the map's "Order to build" (writes:
  C23 first, with C31).
- Degraded state: Until #248 (blocked) lands, what the form would draw from the
  served state Schema shows the marked degraded state the map's "Gains with"
  names; until #254 (blocked) there is no held actor, and the queued-as-trigger
  variant is not offered.
- Terminal counterpart: #359.
- Part of #187 (the umbrella).
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #214 (What-if and the reach).
- Gains with (works without, and adds what each brings when it lands): #248
  (serve an implementation's state Schema), #254 (hold and resume an actor).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  20, 23.
- Map items: C23 (`research/console-functionality.md`).
- Guide sections: "Invoke dialog (§4.12)"; "4.12 Invoke (C23)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-46-dialog-invoke.png`,
  `web-102-fork-resume.png`, `web-151-invoke-while-held.png`,
  `web-152-invoke-held-fork.png`, `web-154-bulk-all-invoke.png`,
  `web-165-invoke-pick-method.png`, `web-166-invoke-queued-held.png`,
  `web-168-resume-queued-result.png`, `web-169-invoke-cancel-result.png`,
  `web-176-chain-held-edit-waiting.png`, and 5 more in the map's trace for C23.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `invoke.test.ts` (Story: the form drawn from the
  method's argument and key Schemas, each kind (call, trigger, submit, `--at`)
  chosen and its printed `shem call` and MCP tool, a streamed answer followed,
  "live" on a fork, the reach shown and the typed key on production for a method
  that reaches a function; without S7 the form says what it could not draw;
  without S13 no queued-as-trigger variant; the printed command shell-quotes a
  key holding a quote, a space, `$(…)` and a newline; `Story.check` over
  generated argument Schemas: a decoded form always encodes back (a short budget
  under `npm test`, the full one under `npm run properties`));
  `new-actor.test.ts` (Play: an existing key reads "o-48213 exists: this calls
  it, it does not create one", decision 817).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `invoke.test.ts`: each kind lands in Shem (`shem calls` shows
  it, a streamed answer is followed to its end), the printed `shem call` run as
  is does the same, the printed MCP call sent to `shem mcp` does the same, and
  New actor on an existing key calls it and creates nothing.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `invoke.walk.ts`: each kind, a streamed answer, the typed key
  for a function's reach on a production-marked connection, and New actor on an
  existing key. Use cases 20 and 23 run end to end in #269; the Invoke dialog is
  a parity scenario in #334.
- Lands with #254: `describe("held actor")` in `invoke.test.ts` (queued as a
  trigger). Lands with #248: `describe("served Schema")`.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: ticket 461 builds Invoke's first slice: a call to a method
  of an existing actor from Shem's served method list (ticket 459), in
  208's frame, on both hosts. This ticket builds the rest on it.
