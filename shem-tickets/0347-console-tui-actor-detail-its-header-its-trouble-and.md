---
id: 347
title: "Console TUI: actor detail, its header, its trouble and its tabs (C12)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [514, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Actor detail (`research/console-interaction-guide.md`, "4 Actor detail (C12)"):
the header (status, id, turn, mode, version, the attempt band and the trouble
line), tabs 1 to 8, the write keys on every tab, the Golem warning before an
inspect that would update. Below 120 columns the terminal's header keeps turn,
mode and version and folds the rest behind `⋯`, and the action keys fold into
More. The web builds it in #202, with the trouble table in core "so the TUI
opens actors the same way".

## Expected

- The detail over #202's Logic: the header, the band, the trouble line, the
  tab strip (`1` to `8`), the write keys shown in the header row.
- The narrow rule at 120 columns, the minimum at 80×24.
- Opened from every link the same way (#336's deep links, a list's `Enter`, a
  check's actor).

## Plan

- After #339, #340 and #189 (whose first slice drew the header and State); needs
  #202 (the detail's Logic). On Golem the revision comes from an inspect until
  #261 (Golem's revision read without an inspect) lands, a gain.
- Step 2 of the map's "Order to build" (`research/console-functionality.md`).
- Web counterpart: #202; it owns the Logic, and this ticket is its terminal
  view.
- Gains with (works without, and adds what each brings when it lands): #250
  (actor status, with the code revision), #258 (serve each actor's code
  revision). Until then: the header shows the version from today's `inspect` and
  marks the revision as unknown.
- Map items: C12 (`research/console-functionality.md`).
- Guide sections: "Actor detail (§4)"; "4 Actor detail (C12)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  1, 50, 68.
- TUI mock frames (`console/mocks/tui/frames/`): `42-state-tree.txt`,
  `57-outbox.txt`, `114-narrow-detail.txt`, `115-minimum.txt`,
  `165-canary-detail.txt`, and the rest of the map's trace for C12.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/detail.play.ts` (`OpenTuiPlay`, FFI-free, on Node):
  `1` to `8` switch tabs, the write keys open their dialogs from every tab (or
  show disabled with the reason the capability map gives), More on the folded
  header; the fold at 120 columns is tested on `src/tui/layout.ts` in
  `test/unit/tui/detail-layout.test.ts` (pure).
- **Integration:** `test/integration/tui/detail.test.ts`, the terminal view over
  the real Shem client against #331's throwaway `shem dev` SQLite app:
  - a seeded order opens with its header (status, turn, mode, version from
    today's `inspect`, the revision marked unknown until #258) from a list's
    `Enter`, a deep link and a check's actor alike;
  - on a Golem connection played by #331's capability stub, the warning shows
    before an inspect (the gain of #261 lands as `describe("golem revision")`);
  - o-48213 at turn 41 with attempt 42✘ and its trouble line lands with #240 and
    #258 as `describe("incident")`.
- **System:** `test/system/tui/detail.frames.ts` (the real TUI on Bun under a
  pty, per #333): the detail at 80×24, 120 (folded) and 140 columns. Its
  scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's actor detail, per AGENTS.md.
- All under `npm test` in `code/shem-console`.
