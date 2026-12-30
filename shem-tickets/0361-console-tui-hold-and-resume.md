---
id: 361
title: "Console TUI: Hold and Resume (C32)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [741, 758, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

`H` holds an actor, or resumes a held one, in the terminal: its inputs wait
undelivered until Resume, with each provider's bound on a caller's first wait; a
check may propose a hold after N failures in a row (decision 741, never
automatic); bulk hold and resume run over marked rows. The terminal draws `⏸
held` as `‖ held`, since common monospace fonts lack `⏸`. The model is ticket
217's core Logic; this ticket is its terminal view.

## Expected

- The Hold and Resume dialogs per G-UI §4.14 as terminal views of #217's Logic,
  the queued inputs listed on Resume, the held actor's row and header marked
  `‖ held` in gold (glyph and word without colour, #341).
- Bulk hold and resume from marked rows through #366, once it lands.
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #352 (the
  dialog frame). Hold itself is a gain of #254, and bulk hold and resume land
  with #366 (the bulk dialog, C29, last of step 7).
- The map's "Order to build" (`research/console-functionality.md`): step 7
  (writes: C24 to C27, C30, C32).
- Web counterpart: #217. The Logic is #217's, in the core; this ticket is its
  terminal view.
- Gains with (works without, in a marked degraded state, and adds what each
  brings when it lands): #254: without it Hold is shown disabled with "this
  provider cannot hold an actor" and a proposed hold from a check is not
  offered.
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 18, 40.
- Part of #187 (the umbrella).
- Map items: C32 (`research/console-functionality.md`).
- Guide sections: "Hold dialog (§4.14)"; "4.14 Hold (C32)"; "Status and glyphs
  (both hosts, C41)"; "The frame" ("TUI")
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `70-hold.txt`, `71-held.txt`,
  `14-hold-over-list.txt`, `15-resume-queued-dialog.txt`,
  `164-resume-result.txt`, `222-bulk-hold-marked.txt`, and 3 more in the map's
  trace for C32.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/hold.play.ts` (`OpenTuiPlay`, FFI-free): before #254
  (#331's capability stub without hold), `H` shows Hold disabled with "this
  provider cannot hold an actor" and no check proposes a hold; with hold served,
  `H` on a held actor opens Resume and on any other Hold, the queued inputs list
  in order; the renderer maps `⏸` to `‖` and the copy keeps `⏸`.
- **Integration:** `test/integration/tui/hold.test.ts`, the TUI view over the
  real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: today, `H` sends nothing to the app and the reason matches its
  capability map. The gain's tests land with their tickets as `describe`
  blocks here: "hold and resume" with #254 (a hold keeps a sent input
  undelivered; Resume delivers the held inputs in order, `shem inspect`), and
  "bulk hold" with #366 (a hold over two marked rows holds both).
- **System:** `test/system/tui/hold.frames.ts` on Bun (#333): the disabled Hold
  frame today; with #254, the hold, held and resume frames at 80×24 and 140
  columns against `70-hold.txt`, `71-held.txt` and
  `15-resume-queued-dialog.txt`, and in `NO_COLOR`; a parity scenario for the
  held header (added to #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
