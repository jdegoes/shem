---
id: 344
title: "Console TUI: Overview (C4)"
state: closed
kind: feature
area: [console-tui]
assignee: agent-console-tui-host
created: 2026-12-30
updated: 2026-12-31
decisions: [784, 915, 916, 1110, 1111]
resolution: fixed
closed_by: null
---

## Problem

Overview (`research/console-interaction-guide.md`, "2 Overview (C4)"): a
headline row, a card per firing check (its query line a focus stop of its own:
`j` reaches it in the TUI), counts by type, and the last ten defects, whose
rows take the write keys. The web's Overview (#198) builds it from today's
`actors` counts, gaining status from S9 and cards from the checks; each card
fails alone; an empty or unsupported provider says so.

## Expected

- Overview in the terminal over #198's Logic: the headline row, check cards
  with Explain, by type, recent defects, in one scrolling view at 80×24.
- `j` and `k` reach each card's query line; `Enter` opens the check or the
  query; write keys on a recent defect open their dialogs.
- The loading, empty and unsupported states per card (Golem past 10 000 agents
  answers 501 with `instead`).

## Plan

- After #339 and #340; needs #198 (Overview's Logic).
- Step 2 of the map's "Order to build" (`research/console-functionality.md`).
- Web counterpart: #198; it owns the Logic, and this ticket is its terminal
  view.
- Gains with (works without, and adds what each brings when it lands): #250
  (actor status, with the code revision), #370 (the terminal's Checks, where a
  card opens), #240 (a turn journal on `shem dev`), #249 (richer events), #258
  (serve each actor's code revision), #277 (the checks engine). Until then:
  counts from `actors` only, with status and check cards marked as not available
  on this connection.
- Map items: C4 (`research/console-functionality.md`).
- Guide sections: "Overview (§2)"; "2 Overview (C4)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  2, 48, 57, 68.
- TUI mock frames (`console/mocks/tui/frames/`): `36-overview.txt`,
  `37-loading.txt`, `119-overview-empty.txt`, `134-oncall-overview.txt`,
  `149-overview-cluster.txt`, `150-overview-golem.txt`, and the rest of the
  map's trace for C4.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/overview.play.ts` (`OpenTuiPlay`, FFI-free, on Node):
  the focus order over cards and query lines, `Enter` on each, write keys on a
  recent defect, each card's loading, empty and unsupported state.
- **Integration:** `test/integration/tui/overview.test.ts`, the terminal view
  over the real Shem client against #331's throwaway `shem dev` SQLite app:
  - the degraded form first: the headline counts and the by-type rows match
    `shem actors` on the seed, and the status and check cards say "not available
    on this connection";
  - a card whose source fails shows its error and the others stay;
  - Golem past 10 000 agents (501 with `instead`) and Cluster's form, played by
    #331's capability stub;
  - the gains land as named `describe` blocks in this file with their tickets:
    recent defects and the incident's 23 after v14 with #240 and #258, check
    cards with #277.
- **System:** `test/system/tui/overview.frames.ts` (the real TUI on Bun under a
  pty, per #333): Overview at 80×24 and 140 columns; loading, empty and the
  degraded cards; the Golem and Cluster forms through the stub. Its scenarios
  join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's Overview, per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: Overview joins ticket 339's `test/system/tui/frame.frames.ts` (its
  Done when's deferral).
- 2026-12-31: built (decision 1111). `src/tui/overview.ts` draws #198's core
  screen as one scrolling view in the list's panel. Its focus stops are its
  rows: types, recent defects, Restart. The core gains, additively, the event
  `OverviewEvents.RequestedWrite`, the prop `keymap` and the optional model
  field `stop`; the web's Overview ignores the event. The check cards' query
  lines join the stops with #277. Tests:
  - unit: `test/unit/tui/overview.play.ts` (9): the focus order, `Enter` on
    each stop, the write keys on a defect, each card's loading, empty, failed
    and unsupported state, Golem's form off loopback, the scroll at 80×24;
  - integration: `test/integration/tui/overview.test.ts` (4, and 2 todo
    `describe` blocks for #240 with #258, and #277): the degraded form
    against `shem dev`, a failing listing through a stub table, Golem past
    10 000 and Cluster through the capability stub;
  - system: `test/system/tui/overview.frames.ts` (6), plus Overview in
    `frame.frames.ts` at three sizes and in `fit.frames.ts`;
  - parity: "parity: Overview (#198, #344)".
- 2026-12-31: an Effect UI typing gap, unisolated.
  `OpenTui.component(OverviewLogic, { model })` gives `subscriptions` a target
  type of `readonly (false | null | undefined)[]`, so even
  `[props.active && OpenTuiSubscription.shortcuts(keyTable(overviewKeys,
  tuiKeys))]` fails to typecheck. The same Logic with `{ message }` alone, or
  with no extras, typechecks. `TuiConsole` passes `{ message, model }` over
  `ConsoleLogic` and typechecks. OverviewLogic differs from ConsoleLogic in
  having `events`, a query whose `args` read the model, and a keyed
  `Subscription.make`; which of these triggers it is not known. The smallest
  repro, in a file in `code/shem-console/src/tui/`:

  ```ts
  const S = Schema.Struct({ stop: Schema.Number })
  export const P = OpenTui.component(OverviewLogic, { model: S }).make({
    subscriptions: ({ props }) => [props.active &&
      OpenTuiSubscription.shortcuts(keyTable(overviewKeys, tuiKeys))],
    view: (h) => h.box.children()
  })
  ```

  The workaround: the stop lives in the core model as the optional field
  `stop`, and the terminal passes `{ message }` only.
- Closed.
- 2026-12-31: the combined `npm run properties` for tickets 417 and 344
  on main `bc94e6174` exited 0 on all seven tiers (unit full budgets,
  web timing, Firefox, WebKit, tui timing, integration full, golem
  actor detail). The TUI start median was 338 ms (394, 346, 337, 338,
  338). Its Golem server log is kept in
  `code/shem-console/evidence/ticket-344/golem-actor-detail-server-bc94e6174.log.gz`.
