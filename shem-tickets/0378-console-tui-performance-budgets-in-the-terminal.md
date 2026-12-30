---
id: 378
title: "Console TUI: performance budgets in the terminal"
state: open
kind: test
area: [console-tui, tests]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

The terminal redraws through OpenTUI's native renderer over FFI on Bun, often
over SSH, where every changed cell is bytes on the wire. Effect UI's vendor
benchmark puts it at about 4 times vanilla JavaScript's time
(`research/console-ui-effect-ui.md`), and the architecture note's go rule asks
that a tail of 1 000 events a second stay under 50 ms per frame with
virtualisation (`research/console-ui-architecture.md`). #189 measures the first
slice once; nothing keeps the budgets afterwards. The web's budgets are #237's.

## Expected

- Budgets for the terminal (decision 916). Under `npm test`, count budgets,
  which do not depend on the machine's load: renders per message, rows mounted
  under virtualisation, bytes written per changed row. Under `npm run
  properties`, timing budgets, each the median of five runs, failing when the
  median is passed:
  - frame time under 50 ms with the live tail at the guide's 32 wires/s and at
    1 000 events/s, with virtualisation (`scrollbox` over only the rows shown);
  - the Actors list over 100 000 rows, scrolled by `j`, `k`, `g`, `G`;
  - State at 2 000 nodes and 1 MB;
  - start time on Bun, from `shem console` to the first frame of Overview;
  - bytes written to the terminal per second at the tail's cap, so an SSH
    session keeps up.
- The numbers recorded beside #189's in `research/console-ui-architecture.md`.

## Plan

- After #189 (its measurements are the baseline), #336 (the host on Bun) and
  #339 (the frame); needs #333 (the frames on Bun), #365 (Events), #345 (the
  Actors list) and #348 (the State tab).
- The map's "Order to build" (`research/console-functionality.md`): kept from
  step 2 on, as each measured screen lands.
- Web counterpart: #237 (performance budgets on the web); the two share the
  core's own budgets (a query over a page, a stream's update).
- Part of #187 (the umbrella).
- Map items: C5, C10, C13 (`research/console-functionality.md`).
- Guide sections: "5.3 Events (C10)"; "3 Actors (C5, C6, C7, C11, C45, C46)";
  "The frame" ("TUI") (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `80-events-live.txt`,
  `01-actors-no-phantom-attempt.txt`, `42-state-tree.txt`.

## Done when

- **Unit:** `test/unit/tui/virtual-list.play.ts` (`OpenTuiPlay`, FFI-free): a
  virtualised list over 100 000 generated rows mounts only the rows shown (at
  most the visible count plus a fixed overscan), and `G` then `g` keeps the
  cursor's row; one stream element causes one render of the tail.
- **Integration:** `test/integration/tui/tail-rate.test.ts`: the TUI's tail
  over the real Shem client against #331's throwaway `shem dev` SQLite app, fed
  1 000 events/s by the test, keeps every event in order behind the rate cap,
  and renders at most once per frame interval (a count, not a time).
- **System:** `test/system/tui/performance.frames.ts` on Bun (#333): under `npm
  test`, the count budgets on the real TUI against the throwaway app (rows
  mounted, renders per message, bytes per changed row at 80×24 and 140
  columns); under `npm run properties`, the timing budgets above as medians of
  five runs, printing every measured number and failing when a median passes
  its budget; the numbers recorded in `research/console-ui-architecture.md`.
- All under `npm test` (the count budgets) and `npm run properties` (the timing
  budgets) in `code/shem-console`.
