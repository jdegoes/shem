---
id: 274
title: "Console: the operator's identity in audit, jobs and answers"
state: open
kind: feature
area: [console, http, console-tui]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

"john", "Already done by john at 10:44:12" and "john, proposed by the agent"
need a name for the operator; S11 gives only a role, and nothing says where the
name comes from.

## Expected

- A decided source of identity (the verifier's subject where S11 gives one,
  otherwise the OS user or a configured name), recorded with every write, job
  and audit entry and shown in the user menu.
- Decided only where the operator's process is: the web backend (#191), the
  terminal's process (#336) or the job service. A name the browser, an agent
  proposal or a request supplies is ignored, so an audit record cannot be
  forged.

## Plan

- Part of #187 (the umbrella).
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue), #191 (`shem console --web`, the local server the browser
  talks to), and #336 (the terminal host, which records the same name).
- After #189; step 7 of the map's "Order to build" (with C36 and the writes).
- Gains with (works without, and adds what each brings when it lands): #252
  (roles on verifiers, and an audit record of every write).
- Map items: C35, C36 (`research/console-functionality.md`).
- Guide sections: "5.5 Audit (C36)"; "The frame"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

All in `code/shem-console`, run by its `npm test`; file names proposed.
`Story.check` and `Story.explore` run a short budget under `npm test` and the
full one under `npm run properties`.

- **Unit** (`test/unit/identity.test.ts`): the name's source in order (the
  verifier's subject where S11 gives one, else the configured name, else the OS
  user), as a pure function over generated inputs (`Story.check`); no input
  field of a command can set it.
- **Integration** (`test/integration/identity.test.ts`, against #331's
  throwaway `shem dev` SQLite app): two users' writes are audited apart; a
  rerun answer ("Already done by john at …") names who made the first; a job
  records its maker. **Forgery:** a request to the backend carrying a forged
  identity (a header, a body field, a job command's `by`, an agent proposal's
  author) is recorded under the backend's own identity, never the supplied one,
  through the backend, the CLI and the MCP tools alike.
- **System:** `test/system/web/identity.walk.ts`: the user menu shows the name,
  and a write made while Playwright's `page.route` adds a forged identity header
  is audited under the real one; `test/system/tui/identity.frames.ts`: the
  header shows the configured name.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
