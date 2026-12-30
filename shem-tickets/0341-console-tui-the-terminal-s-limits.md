---
id: 341
title: "Console TUI: the terminal's limits (80×24, narrow widths, 16 colours, NO_COLOR, glyphs, C41)"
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

The terminal host must work in 80×24 at least; below it, one line asks for a
bigger window. When narrow, the header's keys drop first, then the breadcrumb
keeps its last two parts. Colour is palette indices; in 16 colours focus is
reverse video; with `NO_COLOR` or `--no-color`, glyphs and words carry every
status. The terminal draws `✗` as `✘`, `⑂` as `↪` and `⏸` as `‖`, since common
monospace fonts lack them, while the copy keeps the web's glyphs
(`research/console-interaction-guide.md`, "The frame", "TUI"; "Status and
glyphs (both hosts, C41)"). The web's accessibility (#236) and its locale and
time zones (#238) have terminal counterparts: no colour-only status, a screen
reader reading the command line, times in the user's zone with the
connection's shown.

## Expected

- The size rule, the narrowing order and the minimum, on resize as well as on
  start.
- Colour depth detected (truecolor, 256, 16) and overridable; `NO_COLOR` and
  `--no-color` honoured; 16-colour focus as reverse video.
- The glyph map in the TUI's renderer only, from the core's status model, so
  the copy and the web keep `✗`, `⑂` and `⏸`.
- Accessible in the terminal (C41): every status as glyph and word; messages
  and errors also written to the command line where a screen reader reads them
  (use case 55's path read as a list); no blinking, no motion without a key.
- Times in the user's zone with the connection's shown, as #238 decides for the
  web; the same locale decision.

## Plan

- After #338 and #339. The accessibility rules (#236) and the locale and
  time-zone decisions (#238) are the web's counterparts: they are read as the
  shared rules, and this ticket's tests are the terminal's own.
- Step 2 of the map's "Order to build".
- Web counterpart: #236, #238.
- Map items: C41 (`research/console-functionality.md`).
- Guide sections: "The frame" ("TUI"); "Status and glyphs (both hosts, C41)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by
  #380: 55, 68.
- TUI mock frames (`console/mocks/tui/frames/`): `113-narrow-actors.txt`,
  `114-narrow-detail.txt`, `115-minimum.txt`, `116-below-minimum.txt`,
  `117-xterm-16.txt`, `118-no-color.txt`.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/limits.test.ts` (pure, over `src/tui/layout.ts` and
  the host's environment reader): the narrowing at each width from 64 to 200
  columns (keys drop first, then the breadcrumb keeps its last two parts) and
  the minimum below 80×24; the glyph map for every status (`✘`, `↪`, `‖`), with
  the core's copy still `✗`, `⑂`, `⏸`; the colour-depth choice under each
  environment (`COLORTERM`, `TERM`, `NO_COLOR`, `--no-color`); 16-colour focus
  as reverse video; a time drawn in the user's zone with the connection's.
- **Integration:** `test/integration/tui/limits.test.ts`, the terminal view over
  the real Shem client against #331's throwaway `shem dev` SQLite app: a fixture
  actor in each status (ok and unreadable from the seed; defect, held, fork and
  a paused job through #331's capability stub until #240, #254, #246 and #266
  land) drawn in
  `NO_COLOR` keeps a distinct glyph and word; every message and error is also on
  the command line.
- **System:** `test/system/tui/limits.frames.ts` (the real TUI on Bun under a
  pty, per #333): 64×18 shows only "Shem Console needs 80×24; this window is
  64×18. q quits"; 80×24, 120 and 140 columns in truecolor, 16 colours and
  `NO_COLOR` (no colour sequence in the pty's bytes under `NO_COLOR`); a resize
  below the minimum and back restores the view; nothing blinks (no SGR 5 in the
  bytes) and nothing moves without a key while live updates are paused. Its
  scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's size, colour and glyph rules, per AGENTS.md.
- All under `npm test` in `code/shem-console`.
