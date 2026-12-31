---
id: 340
title: "Console TUI: keys, focus and Esc"
state: closed
kind: feature
area: [console, console-tui]
assignee: agent-console-tui-host
created: 2026-12-30
updated: 2026-12-31
decisions: [784, 915, 916, 965, 966, 967]
resolution: fixed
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

## Log

- 2026-12-31: built (decisions 965 and 966). The core's key table is
  `src/core/keys.ts`'s `consoleKeys`. Its host-only rows carry `host`
  (`q` and `Tab` the terminal's, `F6` the web's), and `keyTable` binds
  each host's own rows under a `KeyMap` remap. The write keys send
  `PressedWrite`. The core's `writeOf` opens the dialog (`dialogFor`) or
  writes the reason on the command line. `ConfirmedDialog` is the
  second step, and `ConsoleLogic` runs `LiveWrite` then. While a dialog
  is open the reducer ignores the frame's key messages. The `Esc` order
  is palette, dialog, menu, note, agent's pane, screen. The terminal
  binds `tuiBindings`, draws the dialog over the frame with the shell
  from #338 and a confirmation field, and gives the focus with
  `OpenTuiCommand.focus` after each move. At the coordinator's request,
  the bottom row now carries the web status bar's facts (decision 966).
- What opens today: `c` on a list of one type opens New actor, with `{}`
  as its argument until #359's argument field. The fixture's cart
  refuses `{}`, and the command line shows Shem's message. `c` on an
  actor waits for a method list (#248, #359). `x` waits for a picked call
  (#350, #363). Retry, rewind, edit, fork, hold and undo say that Shem
  serves no such write, and gain with their tickets: #353 retry, #354
  rewind and undo, #355 fork, #356 edit and #361 hold. The dialog frame
  itself grows with #352.
- Tests:
  - unit `test/unit/tui/keys.test.ts`: the terminal's table is the
    core's with `q` and `F6` marked, `whileTyping` only on `Esc`,
    `Enter` and `Ctrl-K`, no view reusing a global key, the remap,
    `writeOf` for each action with writes on and off, the second step,
    the `Esc` order one layer at a time, and the trap;
  - unit `test/unit/tui/keys.play.ts`: every frame, chrome and write row
    acts as the reducer says, and every list and tail row acts on its
    view; `Esc` one step at a time; the trap and the one write at the
    second step; production's typed word; a printable key in a field
    never acting; `OpenTuiCommand.focus` on each move and none when the
    focus stays; the remap; the writes-off reasons;
  - integration `test/integration/tui/keys.test.ts`: with writes off, no
    request; with writes on, nothing leaves until the second step, then
    one `POST /cart`;
  - system `test/system/tui/keys.frames.ts`: the key grammar replayed
    with each frame asserted, and no single-letter key writing, with
    writes on and off (the fixture's requests counted and its actors
    unchanged). Every key in the mock's flows is the terminal's, typed
    text, or named with the ticket that brings its view. Their
    step-by-step replay is a todo for #380. The frames helper now fails
    any frame whose last row is blank;
  - the parity scenario "the command line's facts (#340)".
- Closed.
- 2026-12-31: merged with ticket 200 (decision 967). On a list the
  write keys are the list's own, for its marked or focused rows, and
  the frame decides them with `writeOf`; `c` with no row is New actor,
  on a row a method. The tests' New actor runs on an empty list.
