---
id: 208
title: "Console web: the dialog frame, confirmation, refusals, stale guard and copy as command (C37)"
state: open
kind: feature
area: [console-web, console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [750, 753, 755, 758, 762, 784]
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

## Plan

- Part of #187 (the umbrella).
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

- Tests for each confirmation row of G-UI's table on local and production; the
  stale refresh; a 501.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
