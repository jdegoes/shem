---
id: 348
title: "Console TUI: the State tab, the scrubber and diffs (C13, C15)"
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

The State tab (`research/console-interaction-guide.md`, "4.1 State (C13, C15)")
shows the state after any turn as a tree, table or raw (`v` cycles), with the
scrubber (`[` `]`), pinned paths, diffs and comparing two actors (`d`). The web
builds it in #203. The terminal uses OpenTUI's `code` and `diff` elements.
Charts over turns are step 8 of the map and have their own ticket, #382, as the
web's are #204.

## Expected

- Tree (`h` `l`), table and raw views over #203's Logic, the path pane, "add as
  column", "copy path", "edit here".
- The scrubber with `[` and `]`, pinned paths, a diff of two turns or two
  actors (`d`) with OpenTUI's `diff`.
- On a path (C15): "which turn wrote this" (the latest turn that changed it),
  and the path watched across turns, its value at each turn as a list.
- Large states paged, never drawn whole; an app renderer per #337.
- **Degraded state, marked on screen** (decision 916): without the journal the
  tab shows the current state only, and the scrubber, "which turn wrote this"
  and the watched path say they need the journal; without the state Schema
  (#248) raw JSON, saying why.

## Plan

- After #347 and #337; needs #203 (State's Logic). Step 2 of the map's "Order
  to build" for the tab, step 3 for the scrubber and diffs on `shem dev`
  (`research/console-functionality.md`).
- Gains with (works without, and adds what each brings when it lands): #240
  (a turn journal on `shem dev`: the scrubber, diffs of turns, "which turn wrote
  this", the watched path), #241 (the same on every provider), #248 (serve an
  implementation's state Schema).
- Web counterpart: #203; it owns the Logic, and this ticket is its terminal
  view. Charts: #382.
- Map items: C13, C15 (`research/console-functionality.md`).
- Guide sections: "State tab (§4.1)"; "4.1 State (C13, C15)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  44.
- TUI mock frames (`console/mocks/tui/frames/`): `42-state-tree.txt`,
  `43-state-table.txt`, `44-state-raw.txt`, `46-state-pinned.txt`,
  `13-state-compare-actors.txt`, `47-state-markdown.txt`, `48-state-large.txt`.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/state.play.ts` (`OpenTuiPlay`, FFI-free, on Node):
  `v` cycles the views, `h` `l` fold the tree, `[` `]` move the turn, `d` picks
  two turns and `Esc` cancels; with no journal, `[` and `]` say why and move
  nothing (the degraded state).
- **Integration:** `test/integration/tui/state.test.ts`, the terminal view over
  the real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: o-48213's current state matches `shem inspect`; two actors
  compare; the degraded scrubber with no journal. A `describe("journal")` block
  lands with #240: the scrubber's turn 39 matches the journal, "which turn wrote
  this" names the turn that last changed the path, the watched path lists its
  value at each turn.
- **System:** `test/system/tui/state.frames.ts` (frames of the real TUI on Bun
  at 80×24 and 140 columns, per #333): tree, table and raw, a diff of two
  actors, a large state paged, and the degraded scrubber; its `describe
  ("journal")` block lands with #240. Its scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's State tab, scrubber and diffs, per AGENTS.md.
- All under `npm test` in `code/shem-console`.
