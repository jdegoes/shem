---
id: 352
title: "Console TUI: the dialog frame, confirmation, refusals, stale guard and copy as command (C37)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [750, 753, 755, 758, 762, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Every write dialog shares one frame (`research/console-interaction-guide.md`,
"Dialogs", "Refusals (Dialogs)", "Confirmation"): a title naming the actor, what
will happen, what cannot be undone, an optional Reason, "Copy as command", Close
(TUI "esc close") and the action; the typed key (the key's last five characters)
or count on production; the stale note "⚠ as of 10:43:34 · R refresh"; each
refusal with what changed and Preview again; a 501 shown with the provider's
`instead`. The web builds the frame in #208, so that confirmation, refusals and
the stale guard cannot differ by dialog. The terminal draws it as a box over the
view behind it, which stays drawn (the page and header behind a dialog are part
of parity).

## Expected

- One terminal dialog frame over #208's dialog models (dialogs as data,
  decision 749): title, body rows (scrolling when long, with the scrolled rows
  in parity), Reason, the copy-as-command block, buttons, `esc close`.
- Focus trapped (#340); `Tab` and `Enter` reach fields and buttons; only the
  focused button is filled; the destructive one is rose.
- The typed confirmation field, the stale note and `R` keeping what was typed,
  every refusal of the guide and the 501 answer, from the core's models.
- `y` copies the command through OSC 52 (#337) and shows it on the command line;
  every untrusted value in a printed command (a key, an id, a reason) is
  shell-quoted, so pasting it runs exactly that command (decision 916).

## Plan

- After #339 and #340; needs #208 (the dialog frame's models) and #338 (the
  dialog shell and typed field).
- Step 2 (copy as command, C37) and 7 (the writes that use the frame) of the
  map's "Order to build" (`research/console-functionality.md`).
- Web counterpart: #208; it owns the Logic, and this ticket is its terminal
  view.
- Gains with (works without, and adds what each brings when it lands): #256 (MCP
  tools for history, cancel, timers cancel and rollback), #267 (the `shem
  console` commands). Until then: copy as command prints the HTTP or CLI form
  today's Shem has, saying which.
- Map items: C37 (`research/console-functionality.md`).
- Guide sections: "Dialogs"; "Refusals (Dialogs)"; "Confirmation"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  33, 57, 58, 62.
- TUI mock frames (`console/mocks/tui/frames/`): `03-copy-command-mcp.txt`,
  `52-export-test.txt`, `60-retry.txt`, `102-writes-off.txt`,
  `104-stale-error.txt`, `123-retry-refused.txt`,
  `225-refused-expect-digest.txt`.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/dialog-frame.play.ts` (`OpenTuiPlay`, FFI-free, on
  Node): focus stays in the dialog, `esc close` closes without writing, the
  typed field accepts only the key's last five characters or the count, `R`
  keeps the typed text, each refusal's next action, a long body scrolls.
- **Integration:**
  - `test/integration/tui/dialog-frame.test.ts`, the terminal view over the
    real Shem client against #331's throwaway `shem dev` SQLite app: an Invoke
    dialog (C23, today's route) opened on the fixture, then a turn made by the
    test before confirming, shows the stale note and `R` refreshes it keeping
    what was typed; a 501 from a route the fixture lacks, played by #331's
    capability stub, shows its refusal. The server's expected-turn refusal
    lands with #242 as `describe("expected turn")`.
  - The `describe("terminal copy as command")` block in #331's
    `test/integration/commands.test.ts` (owned there): each command the
    terminal copies runs against the fixture and does what its dialog said; a
    seeded actor whose key holds `'`, `$(…)`, a space and a newline gives a
    command that, run through `sh -c`, names that key exactly and runs nothing
    else.
- **System:** `test/system/tui/dialog-frame.frames.ts` (the real TUI on Bun
  under a pty, per #333): a dialog over Actors and over detail at 80×24 and 140
  columns, a scrolled long dialog, a refusal, the stale note; `y` writes one OSC
  52 sequence holding the printed command. Its scenarios join #334's parity
  check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's dialogs, confirmation and copy as command, per AGENTS.md.
- All under `npm test` in `code/shem-console`.
