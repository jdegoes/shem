---
id: 208
title: "Console web: the dialog frame, confirmation, refusals, stale guard and copy as command (C37)"
state: open
kind: feature
area: [console-web, console]
assignee: console-web-dialogs
created: 2026-12-27
updated: 2026-12-31
decisions: [750, 753, 755, 758, 762, 784, 915, 916, 1150]
resolution: null
closed_by: null
---

## Problem

Every write is a dialog with the same parts: what it acts on, the preview, the
reach (the functions it would call), the guard it states (the expected turn,
decision 758), "Reason" ("Reason (audit)" where the method's own argument is
`reason`), the confirmation G-UI's table sets per action and connection (button,
typed key's last five characters, typed count), the command and MCP call it
prints (C37, decisions 750, 753, 755), and on refusal a gold sentence with the
next action (decision 762). A dialog over stale data says "⚠ as of … · R
refresh" and `R` keeps what was typed; a 501 is not a refusal, and disables the
action on that connection. Mock: `dialogFor`, `dlg`, `dlgFields`,
`typedConfirm`, `refuse`.

## Expected

- One dialog frame every write uses, so confirmation, refusals and the stale
  guard cannot differ by dialog.
- A write dialog names the job its target belongs to, and says ⏸ held in its
  title on a held actor.
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #190 and #194; every write dialog (#209 on) needs it. Step 2 of the
  map's "Order to build" (C37).
- Degraded state (marked on screen): until #256 and #267 land, a dialog prints
  the CLI command only and marks the MCP call "not served".
- Part of #187 (the umbrella). Terminal counterpart: #352.
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue), #194 (component library and themes).
- Gains with (works without, and adds what each brings when it lands): #256 (MCP
  tools for history, cancel, timers cancel and rollback), #267 (the `shem
  console` commands and their MCP tools).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  33, 58, 62.
- Map items: C37 (`research/console-functionality.md`).
- Guide sections: "Dialogs"; "Refusals (Dialogs)"; "Confirmation"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-14-actors-copy-link.png`,
  `web-50-copy-command-mcp.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/dialog-frame.test.ts`: Story tests of the frame's parts
  (target, preview, reach, guard, Reason, confirmation, printed command);
  (`Story.check`: a short budget under `npm test`, the full one under `npm run
  properties`) over G-UI's Confirmation table that each action and connection
  gets its confirmation; the stale note keeps typed text through `R`; a 501
  disables the action rather than refusing; `test/unit/printed-command.test.ts`:
  (`Story.check`: a short budget under `npm test`, the full one under `npm run
  properties`) over hostile keys (spaces, quotes, `$(…)`, backticks, newlines, a
  leading `-`), each printed command shell-quotes every value, so `sh -c` gets
  exactly the intended argv. Degraded: the MCP call is marked "not served".
- **Integration:** `test/integration/dialog-frame.test.ts`, against #331's
  throwaway `shem dev` SQLite app, with today's write (an invoke): a write with
  a wrong expected turn comes back as a refusal with its next action (decision
  762); a `describe("dialog frame")` block in #331's
  `test/integration/commands.test.ts` runs the printed command as is, on a key
  with shell metacharacters, and it does the same write. Gains:
  `describe("mcp call")` lands with #256 and #267.
- **System:** `test/system/web/dialog-frame.walk.ts`: Playwright, keyboard
  only: the focus trap, each confirmation kind on local and production, the
  stale refresh, a 501, copy as command. Use cases 33, 58 and 62 are run end to
  end by #269; parity with #352 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: assigned to the console-web-dialogs branch (ticket
  221's agent), which numbers its decisions 1150 to 1159, each citing
  208 (decision 1150). It builds the dialog shell and the
  typed-confirmation field itself, on the tokens of ticket 194's first
  part (decision 924), and logs which of 194's components it took.
- 2026-12-31: the agent takes ticket 432 (221's findings) first, then
  208 (decision 1124).
