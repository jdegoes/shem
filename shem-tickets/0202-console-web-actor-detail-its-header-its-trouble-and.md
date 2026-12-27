---
id: 202
title: "Console web: actor detail, its header, its trouble and opening on Golem (C12)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [514, 784]
resolution: null
closed_by: null
---

## Problem

The actor detail's header shows status, id, turn, mode, version and the actions,
and an attempt only when it came after the last stored turn; a band names the
actor's trouble, and G-UI's "Opens at its trouble" table sets the tab every link
opens at (History at a defect's attempt, Invocations at a stuck receipt, …). On
Golem opening is not read-only: an `inspect` applies a queued update first
(decision 514), so the console reads the revision from Golem's metadata and
warns "Opening applies the queued update to v15" before it inspects (`web-104`,
C11).

## Expected

- The header, bands and trouble table per G-UI §4, used by every link; the Golem
  warning before an inspect that would update.
- The trouble table lives in core, so the TUI opens actors the same way.

## Plan

- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #261 (read an agent's revision and queued update
  without an inspect).
- Gains with (works without, and adds what each brings when it lands): #250
  (actor status, with the code revision), #258 (serve each actor's code
  revision).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  1.
- Map items: C12 (`research/console-functionality.md`).
- Guide sections: "Actor detail (§4)"; "4 Actor detail (C12)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-15-state-tree.png`,
  `web-23-more-menu.png`, `web-30-outbox-empty.png`, `web-81-actor-1024.png`,
  `web-104-golem-queued-update.png`, `web-149-canary-after-job.png`,
  `web-175-golem-opened.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Walk tests open an actor from each list at its trouble; the Golem warning in a
  granted slot.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
