---
id: 196
title: "Console web: toasts, undo and notifications"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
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
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #195. Step 2 of the map's "Order to build" for toasts; a job's
  notifications come with #266 (the job service, step 6), and undo with #276
  (session state) and the writes (step 7).
- Part of #187 (the umbrella). Terminal counterpart: #342.
- Depends on: #195 (the frame).
- Gains with (works without, and adds what each brings when it lands): #266
  (the job service, `shem console serve`): a job's notifications; #276 (session
  state, its storage and two tabs), #242 (an operator turn that sets state) and
  #244 (rewind an actor to turn N): undo, `u`. Until then no job notification
  is offered, and `u` shows disabled with its reason.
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

- **Unit:** `test/unit/toasts.test.ts`: Story tests of a toast's 10 s life,
  held while focused or hovered, `F6` and `Esc`; `test/unit/undo.test.ts`: over
  a session's write log as data, `u` undoes the last edit or rewind on this
  connection and answers in gold when a later turn built on it.
- **Integration:** `test/integration/toasts.test.ts`, against #331's throwaway
  `shem dev` SQLite app: a read action's toast (copy a link, save a view) and a
  refresh error's toast reach the core. Degraded: no job service, so no job
  notification, and Settings marks them "not served"; `u` disabled with its
  reason. Gains: `test/integration/notifications.test.ts`, landing with #266
  (a job waiting on the job service notifies, and one on another saved
  connection offers to switch); `test/integration/undo.test.ts`, landing with
  #276, #242 and #244 (`u` undoes a real edit and a real rewind).
- **System:** `test/system/web/toasts.walk.ts`: Playwright, keyboard only,
  makes a toast, focuses it with `F6`, dismisses it with `Esc`, and the polite
  live region announces it; `u` shows disabled with its reason. Its
  `describe("undo")` block lands with #276, #242 and #244, and its
  `describe("notification")` block with #266. Use case 66 is run end to end by
  #269.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
