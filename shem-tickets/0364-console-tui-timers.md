---
id: 364
title: "Console TUI: Timers (C9)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [742, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

`:timers` lists triggers by due time, as a list or a calendar (`v` switches),
overdue ones marked `◆ overdue`, with cancel; Golem's are partial (decision
742). The terminal's calendar is drawn in characters at 80 columns: a week per
row, the counts in cells. The model is the core Logic of ticket 220.

## Expected

- The screen per G-UI §5.2 as a terminal view of #220's Logic: the list, the
  character calendar, dates in the user's time zone with the connection's
  offset shown.
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #220 (the
  Timers Logic).
- The map's "Order to build" (`research/console-functionality.md`): step 2
  (read-only screens over today's routes).
- Web counterpart: #220. The Logic is #220's, in the core; this ticket is its
  terminal view.
- Gains with (works without, in a marked degraded state, and adds what each
  brings when it lands): #352 (the dialog frame, for cancel): without it the
  screen is read-only. On Golem the list is partial and says so (decision 742).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 17, 61.
- Part of #187 (the umbrella).
- Map items: C9 (`research/console-functionality.md`).
- Guide sections: "Timers (§5.2)"; "5.2 Timers (C9)"; "The frame" ("TUI")
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `56-timers.txt`,
  `78-timers-all.txt`, `79-timers-calendar.txt`, `04-cancel-timer-done.txt`,
  `192-golem-timer-cancel.txt`.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/timers.play.ts` (`OpenTuiPlay`, FFI-free): `v`
  toggles list and calendar without reusing an action key; overdue rows keep `◆`
  and the word without colour; on Golem (#331's capability stub) the list says
  it is partial; before #352 the screen offers no cancel; and
  `test/unit/tui/layout-timers.test.ts` (pure, over `src/tui/layout.ts`): the
  character calendar, a week per row, fits 80 columns; dates are formatted in
  the user's time zone with the connection's offset shown (the test sets `TZ`
  to `America/New_York` against a connection at `+01:00`).
- **Integration:** `test/integration/tui/timers.test.ts`, the TUI view over the
  real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: the list matches `shem timers` on the throwaway app; a timer
  scheduled by the test appears with its due time in the test's time zone. The
  cancel test (a cancel removes the timer) lands with #352 as a `describe`
  block here.
- **System:** `test/system/tui/timers.frames.ts` on Bun (#333): the list,
  all-timers and calendar frames at 80×24 and 140 columns against
  `56-timers.txt`, `78-timers-all.txt` and `79-timers-calendar.txt`; a parity
  scenario for the overdue count (added to #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
