---
id: 340
title: "Console TUI: keys, focus and Esc"
state: open
kind: feature
area: [console, console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

The guide has one key table for both hosts, with host-only keys marked (C39),
and a focus model: a focused input takes every printable key and `Esc` leaves
it first; `Esc` backs out one step at a time in a fixed order (a watched tool
call or job step, a mode, a dialog, the agent pane, the detail pane, the view);
an open dialog traps focus; keys are global and no view reuses an action key
(`research/console-interaction-guide.md`, "Focus and Esc", "Keys"). Terminals
cannot see some chords, and an editor swallows keys unless `whileTyping` is set
(`research/console-ui-architecture.md`, "What must differ").

## Expected

- The terminal binds the core key table (#190) through
  `OpenTuiSubscription.shortcuts` (global keys that run before the focused
  element) and `OpenTuiKeyboard`; its host-only keys (`q` quit) and the keys
  it cannot see (`F6`) are marked in the table, not in a view.
- The `Esc` order and the focus trap as one core reducer both hosts use; the
  terminal moves focus with `OpenTuiCommand.focus`.
- `whileTyping` only where the guide lets a key act inside an input (`Esc`,
  `Enter`, `Ctrl-K`).
- Write keys show disabled with the reason on the command line when writes are
  off or the provider cannot do it; remapped or turned-off single keys
  (Settings, C39) apply at once (use case 69).

## Plan

- After #336 and #339; needs #190 (the key table in core). The palette and the
  keys overlay are #374's; remapping from Settings is #375's (the remap model is
  #190's, so this ticket tests it with a remap given as data).
- Step 2 of the map's "Order to build".
- Web counterpart: the key and focus parts of #195 and #232.
- Map items: C39 (`research/console-functionality.md`).
- Guide sections: "Focus and Esc"; "Keys"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by
  #380: 67, 69.
- TUI mock frames (`console/mocks/tui/frames/`): `101-keys.txt`,
  `102-writes-off.txt`, `41-actors-marked.txt`, `60-retry.txt`.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:**
  - `test/unit/tui/keys.test.ts` (pure): the terminal's binding table equals the
    core key table with its host-only rows marked (`q`) and the keys a terminal
    cannot see (`F6`) left out, said in the table; `whileTyping` is set only on
    `Esc`, `Enter` and `Ctrl-K`.
  - `test/unit/tui/keys.play.ts` (`OpenTuiPlay`, FFI-free): every row of the key
    table on the view it names; each step of the `Esc` order undoes one thing,
    never two; keys outside an open dialog do nothing; a printable key in an
    input never acts; `OpenTuiCommand.focus` is dispatched on each focus move; a
    remapped key acts and the old one does not; a key turned off does nothing.
- **Integration:** `test/integration/tui/keys.test.ts`, the terminal view over
  the real Shem client against #331's throwaway `shem dev` SQLite app: with
  writes off on the fixture's connection, every write key shows disabled with
  its reason on the command line and opens nothing; with writes on, each opens
  its dialog and no request leaves until the dialog's second step.
- **System:** `test/system/tui/keys.frames.ts` (the real TUI on Bun under a pty,
  per #333): the guide's Flows' key sequences (the mock's `flow-keys.mjs`)
  replayed, each step's frame asserted; no single-letter key writes (the fixture
  sees no write request). Its scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's key table, focus and `Esc` order, per AGENTS.md.
- All under `npm test` in `code/shem-console`.
