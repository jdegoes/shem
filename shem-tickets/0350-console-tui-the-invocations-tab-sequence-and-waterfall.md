---
id: 350
title: "Console TUI: the Invocations tab, sequence and waterfall (C8, C17)"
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

The Invocations tab (`research/console-interaction-guide.md`, "4.4 Invocations
(C8, C17, C31)") lists an actor's invocations, their receipts and calls, and
draws one as a sequence and a waterfall (C17). The web builds it in #206. The
terminal draws the waterfall as text bars and the sequence as rows with arrows.

## Expected

- The tab over #206's Logic: the list, `Enter` into an invocation, `v` for
  sequence or waterfall, `x` on an open one (Cancel, #360).
- Bars and arrows in text that keep their times as numbers.

## Plan

- After #347; needs #206 (the tab's Logic). Cancel comes with #216 (step 7),
  and interrupt from outside with #247; until then it is disabled with its
  reason.
- Step 2 (the list) and 6 (sequence and waterfall) of the map's "Order to build"
  (`research/console-functionality.md`).
- Web counterpart: #206; it owns the Logic, and this ticket is its terminal
  view.
- Gains with (works without, and adds what each brings when it lands): #249
  (richer events), #241 (the turn journal on every provider). Until then: the
  waterfall from receipts only, marked as without per-step events.
- Map items: C8, C17 (`research/console-functionality.md`).
- Guide sections: "Invocations tab (§4.4)"; "4.4 Invocations (C8, C17, C31)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  34, 46, 47.
- TUI mock frames (`console/mocks/tui/frames/`): `54-invocations.txt`,
  `55-waterfall.txt`, `290-invocations-sequence-steps.txt`.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/invocations.play.ts` (`OpenTuiPlay`, FFI-free, on
  Node): `Enter`, `v` between sequence and waterfall, `x` on an open invocation
  opening Cancel or, before #216 and #247, showing disabled with its reason;
  `test/unit/tui/waterfall-text.test.ts` (pure): bars and arrows in text keep
  each time as a number.
- **Integration:** `test/integration/tui/invocations.test.ts`, the terminal view
  over the real Shem client against #331's throwaway `shem dev` SQLite app: an
  invocation the test makes on the fixture appears with its receipt and its
  calls in order; before #249 the waterfall is drawn from receipts only and
  carries the "without per-step events" mark (asserted); the per-step events
  land with #249 as `describe("events")`.
- **System:** `test/system/tui/invocations.frames.ts` (the real TUI on Bun under
  a pty, per #333): the list, the waterfall with its mark, and the sequence at
  80×24 and 140 columns. Its scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's Invocations tab, per AGENTS.md.
- All under `npm test` in `code/shem-console`.
