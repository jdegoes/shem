---
id: 342
title: "Console TUI: command-line messages, toasts, undo and notifications"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

On the web a write's result is a toast with View, undo comes from it, and
notifications use the OS (#196). The terminal has no toast layer: the guide puts
messages after an action on the command line ("Rewound o-48213 to turn 39 (turn
42)", "Retried o-48213"), `u` undoes your last edit or rewind in this session
(it opens Rewind), and a job that ends on another connection still has to
reach the user (`research/console-interaction-guide.md`, "The frame", "Toasts
and notifications (The frame)").

## Expected

- Results on the command line from the same core toast model as the web, with
  View as a key; a message stays until the next key, errors until `Esc`.
- `u` opens the undo dialog for your last edit or rewind, from the session's
  write log (#276), surviving a restart of the console (use case 64).
- Notifications of a job's end, also from another connection: the command line,
  the terminal bell when the user turns it on, and an OS notification where the
  terminal or the OS offers one.

## Plan

- After #339 and #340; needs #196 (the toast and notification models). A job's
  notifications come with #266 (the job service, step 6), and undo with #276
  (session state) and the writes (step 7).
- Step 2 of the map's "Order to build"; undo is used by the writes of step 7.
- Web counterpart: #196.
- Map items: C25, C40 (`research/console-functionality.md`).
- Guide sections: "Toasts and notifications (The frame)"; "The frame" ("TUI")
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by
  #380: 64, 66.
- TUI mock frames (`console/mocks/tui/frames/`): `10-palette-undo.txt`,
  `139-rewind-result.txt`, `152-undo-result.txt`,
  `272-notify-other-connection.txt`.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/messages.play.ts` (`OpenTuiPlay`, FFI-free, on Node):
  a result message and its View key; a message kept until the next key, an
  error until `Esc`; `u` with no last write says so; the bell only when turned
  on.
- **Integration:** `test/integration/tui/messages.test.ts`, the terminal view
  over the real Shem client against #331's throwaway `shem dev` SQLite app: an
  invoke made through the core (C23, today's route) shows its message with View;
  an error from the fixture shows until `Esc`. Before #276 and #244, `u` says
  there is nothing to undo; their gain lands as the `describe("undo")` block
  here, with #276 (`u` after restarting the console opens Rewind on the
  session's last write). A job ended on a second fixture connection notifying
  the first lands with #266, as `describe("notifications")`.
- **System:** `test/system/tui/messages.frames.ts` (the real TUI on Bun under a
  pty, per #333): the command line after a write, after an error, and the bell
  byte only when turned on; the notification frame joins with #266. Its
  scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's command-line messages, undo and notifications, per AGENTS.md.
- All under `npm test` in `code/shem-console`.
