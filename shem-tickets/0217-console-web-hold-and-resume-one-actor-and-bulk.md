---
id: 217
title: "Console web: Hold and Resume, one actor and bulk (C32)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [741, 758, 784]
resolution: null
closed_by: null
---

## Problem

Hold keeps an actor's inputs undelivered until Resume, with each provider's
bound on a caller's first wait; a check may propose a hold after N failures in a
row (decision 741, never automatic); bulk hold and resume run over marked rows
(`web-289`).

## Expected

- The dialog per G-UI §4.14, bulk hold and resume.

## Plan

- Part of #187 (the umbrella).
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #254 (hold and resume an actor), #222 (the bulk dialog and
  creating a job).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  18, 40.
- Map items: C32 (`research/console-functionality.md`).
- Guide sections: "Hold dialog (§4.14)"; "4.14 Hold (C32)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-48-dialog-hold.png`,
  `web-102-fork-resume.png`, `web-117-hold-done.png`,
  `web-150-resume-result.png`, `web-151-invoke-while-held.png`,
  `web-152-invoke-held-fork.png`, `web-156-actors-held-row.png`,
  `web-166-invoke-queued-held.png`, `web-167-resume-queued-dialog.png`,
  `web-168-resume-queued-result.png`, and 8 more in the map's trace for C32.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Walk tests over one actor and an outage's set.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
