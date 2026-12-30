---
id: 374
title: "Console TUI: the palette and the keys overlay (C38, C39)"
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

`:` opens the palette in the terminal (`Ctrl-K` too, where the terminal
passes it), with the view aliases `:actors`, `:checks`, `:jobs`, `:runners`;
fuzzy over screens, types, actors by key, saved views, actions on the selection
and `>` prompts for the agent. `?` shows the focused view's keys from the one
key table both hosts share, host-only keys marked (`q` quit is the terminal's,
`F6` the web's). The palette sits on the command line, the bottom row. The model
and key table are the core Logic of tickets 232 and 190.

## Expected

- The palette and the keys overlay per G-UI §9 as terminal views of #232's
  Logic, the overlay listing only keys the terminal can see.
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #232 (the
  palette Logic and the core's key table), #340 (keys, focus and Esc).
- The map's "Order to build" (`research/console-functionality.md`): step 2
  (read-only screens over today's routes).
- Web counterpart: #232. The Logic is #232's, in the core; this ticket is its
  terminal view.
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 5, 48, 67.
- Part of #187 (the umbrella).
- Map items: C38, C39 (`research/console-functionality.md`).
- Guide sections: "Palette and keys (§9)"; "Keys"; "9 Palette (C38)"; "The
  frame" ("TUI") (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `100-palette.txt`,
  `10-palette-undo.txt`, `11-palette-writes-off.txt`,
  `238-palette-connections.txt`, `288-palette-by-cause.txt`, `101-keys.txt`.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/palette.play.ts` (`OpenTuiPlay`, FFI-free): `:`
  aliases resolve (`:actors`, `:checks`, `:jobs`, `:runners`); fuzzy matches
  screens, types, an actor by key prefix, saved views and actions on the
  selection; `>` sends a prompt to the agent pane; a write action shows disabled
  with its reason when writes are off; `?` lists only keys the terminal can see,
  host-only keys marked (`q` the terminal's; `F6` absent), and runs the one
  picked.
- **Integration:** `test/integration/tui/palette.test.ts`, the TUI view over the
  real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: an actor key typed in the palette opens that actor of the
  throwaway app; a saved view opens its query.
- **System:** `test/system/tui/palette.frames.ts` on Bun (#333): the palette and
  keys frames at 80×24 and 140 columns against `100-palette.txt` and
  `101-keys.txt`, the palette on the bottom row; through the pty (decision
  916), `Ctrl-K` sent as its raw byte opens the palette as `:` does; a parity
  scenario for the key table (added to #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
