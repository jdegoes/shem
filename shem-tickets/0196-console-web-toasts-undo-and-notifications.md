---
id: 196
title: "Console web: toasts, undo and notifications"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

After every write a toast shows what happened, "View", and "Undo u" where an
undo exists, for 10 s, held while focused or hovered, reachable with `F6`,
announced in a polite live region; `u` undoes the last edit or rewind made in
this session on this connection, and answers in gold when a later turn built on
it. A waiting job notifies by toast, and by webhook, the OS (the browser's
Notification API) or the terminal bell (C29); a notification from another
connection offers to switch to it.

## Expected

- Toasts, undo and notifications as specified, the OS permission asked when the
  user turns it on.

## Plan

- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #266 (the job service, `shem console serve`),
  #276 (session state, its storage and two tabs).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  66.
- Map items: C29, C40 (`research/console-functionality.md`).
- Guide sections: "Toasts and notifications (The frame)"; "The frame"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`):
  `web-301-notify-other-connection.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Tests for hold-on-focus, `F6` and `Esc`, undo and the no-undo answer, and a
  cross-connection notification.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
