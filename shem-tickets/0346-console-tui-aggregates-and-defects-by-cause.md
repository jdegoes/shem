---
id: 346
title: "Console TUI: aggregates and defects by cause (C45, C46)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 818, 915, 916]
resolution: null
closed_by: null
---

## Problem

Aggregates (C45: counts by a field over many actors) and defects by cause (C46:
failed actors grouped by their defect's cause, each cause with its fixes) are
built in #201 for the web, with the cause masking in core "for the TUI and the
agent". The terminal draws them as tables under the Actors list and in Checks.

## Expected

- Aggregates and defects by cause as terminal tables over #201's Logic, the
  cost notice when they wake actors, and each cause's fixes as keys (a job when
  a version fixes it; What-if and Edit for a request defect, decision 818).
- Opening a cause opens Actors with its query.
- The aggregates the map's C45 names, as the web's #201 draws them, in text:
  counts by mode, version, status or a literal-union path as bars; the spread of
  a numeric path (`total` across orders) as a text histogram with its buckets'
  bounds and counts as numbers; the time from one mode to the next as a
  distribution (median, p90 and buckets). Each bar opens the query behind it
  (use cases 26 and 72).

## Plan

- After #345; needs #201 (the aggregates' and causes' Logic).
- Step 6 of the map's "Order to build" (`research/console-functionality.md`).
- Web counterpart: #201; it owns the Logic, and this ticket is its terminal
  view.
- Gains with (works without, and adds what each brings when it lands): #240 (a
  turn journal on `shem dev`), #251 (server-side queries over actors and calls).
  Until then: causes come from the defects' last error only, marked as such;
  aggregates run over loaded pages.
- Map items: C45, C46 (`research/console-functionality.md`).
- Guide sections: "3 Actors (C5, C6, C7, C11, C45, C46)"; "7 Checks (C21, C22)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  3, 26, 72.
- TUI mock frames (`console/mocks/tui/frames/`):
  `22-actors-aggregate-total.txt`, `128-actors-aggregate.txt`,
  `280-actors-aggregate-mode-time.txt`, `259-defects-by-cause.txt`,
  `260-query-error.txt`.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:**
  - `test/unit/tui/aggregates.play.ts` (`OpenTuiPlay`, FFI-free, on Node):
    opening a bar or a cause opens Actors with its query; the fix keys; the cost
    notice before an aggregate that wakes actors.
  - `test/unit/tui/aggregates-text.test.ts` (pure): the bars, the histogram and
    the mode-time distribution drawn in text keep every count and bound as a
    number, at 80 and 140 columns, for generated distributions (empty, one
    bucket, skewed, all equal).
- **Integration:** `test/integration/tui/aggregates.test.ts`, the terminal view
  over the real Shem client against #331's throwaway `shem dev` SQLite app:
  counts by mode match `shem actors`; the histogram of the seed's order totals
  matches the totals the client reads; the time from `cart` to
  `awaiting-payment` over the seed's orders matches their turn times; causes
  come from the defects' last error only, marked as such, until #240, whose gain
  (the incident's 23 grouped under one cause) lands as `describe("causes")`.
- **System:** `test/system/tui/aggregates.frames.ts` (the real TUI on Bun under
  a pty, per #333): counts, the histogram, the mode-time distribution and
  defects by cause at 80×24 and 140 columns. Its scenarios join #334's parity
  check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's aggregates and defects by cause, per AGENTS.md.
- All under `npm test` in `code/shem-console`.
