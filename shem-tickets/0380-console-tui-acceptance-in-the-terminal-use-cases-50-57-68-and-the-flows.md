---
id: 380
title: "Console TUI: acceptance in the terminal, use cases 50, 57 and 68 and the Flows"
state: open
kind: test
area: [console-tui, console, tests]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

`research/shem-ui-use-cases.md` holds 75 use cases and G-UI's five Flows. Use
cases 50, 57 and 68 need the terminal: 50 sends a teammate who works over SSH a
link to the failing turn, 57 reconnects after the link dropped as the retry job
was made, and 68 works an incident in an 80×24 terminal from Explain to a job.
Ticket 269 runs the web's use cases; this ticket runs them in the terminal: 50,
57 and 68, which need it, and every use case a terminal ticket names, with the
Flows driven by keys in the real TUI.

## Expected

- Use cases 50, 57 and 68 and each of the guide's Flows as tests of the real
  TUI on Bun, driven only by keys, against the sample shop and its incident,
  each step's "Satisfied" clause asserted on the frame's facts.
- Each other use case a terminal ticket (#336 to #379) names in its "Use cases
  it serves" run in the terminal too, exactly these: 1, 2, 3, 4, 5, 6, 7, 8, 9,
  10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28,
  29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 44, 45, 46, 47, 48,
  49, 51, 52, 53, 55, 56, 58, 59, 61, 62, 63, 64, 65, 66, 67, 69, 70, 71, 72,
  73, 74 and 75.
- Use case 50's "one link for both hosts" both ways: a link copied in the real
  web UI opens in the real TUI at the same turn, and a link copied in the TUI
  opens in the web UI at the same turn.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #331 (the
  integration fixture with the sample shop, #270), #333 (the frames on Bun),
  #332 (the web walk helper, for use case 50's cross-host link) and the screens
  each use case touches:
  - use case 50: #349 (History and links to a turn), #343 (Connect), #348 (the
    State tab);
  - use case 57: #343 (Connect), #344 (Overview), #370 (Checks), #367 (Jobs);
  - use case 68: #344 (Overview), #371 (the agent pane), #373 (agent
    proposals), #366 (the bulk dialog), #367 (Jobs), #341 (the terminal's
    limits).
- The map's "Order to build" (`research/console-functionality.md`): last, as
  the steps' screens land; each use case's test is added when the last screen
  it needs closes, and that screen's ticket names it.
- It reuses, and does not repeat, #340's key frames and #333's fit frames: a use
  case asserts its "Satisfied" facts, not the frame's fit or the key table.
- Web counterpart: #269 (acceptance on the web); together they cover all 75.
- Part of #187 (the umbrella).
- Guide sections: "Flows"; "The frame" ("TUI")
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): the frames each step's screen
  names in the use cases' proofs (checked by `console/mocks/usecases.mjs`).

## Done when

- **Unit:** `test/unit/tui/acceptance-links.play.ts` (`OpenTuiPlay`,
  FFI-free): a link the core's router encodes for the web (o-48213, attempt
  42✘, History) opens the TUI's `RouterStack` at the same route, and the TUI's
  copied link decodes to the web's route; every route of the union round-trips
  through both hosts' link forms.
- **Integration:** `test/integration/tui/acceptance-links.test.ts`: against
  #331's throwaway `shem dev` SQLite app with the sample shop, a web link to an
  actor's turn, opened by the TUI's view over the real Shem client, loads that
  turn of that actor on the link's connection, named by name.
- **System:** on Bun (#333), against #331's throwaway `shem dev` SQLite app
  with the sample shop and its incident, in `test/system/tui/usecases/`:
  - `uc-50.frames.ts`: a link copied in one TUI session opens o-48213 at
    attempt 42✘ in another, then its state there; and across hosts, through
    #332's walk helper run under Node as a child process (Playwright runs on
    Node): the link copied in the real `shem console --web` opens the real TUI
    at the same turn, and the TUI's copied link (read from its OSC 52 output in
    the pty) opens the web UI at the same turn;
  - `uc-57.frames.ts`: a connection dropped during Create job; on reconnecting
    the check's fix reads Open j-0043 and opens the one job;
  - `uc-68.frames.ts`: at 80×24, the header and breadcrumb shortened, Explain
    asked from the card, the proposal read whole with `o`, the job made with
    the typed count `23`;
  - `flows.frames.ts`: the five Flows, by keys;
  - one file per other use case above, `uc-NN.frames.ts` for NN in each of
    `uc-01`, `uc-02`, `uc-03`, `uc-04`, `uc-05`, `uc-06`, `uc-07`, `uc-08`,
    `uc-09`, `uc-10`, `uc-11`, `uc-12`, `uc-13`, `uc-14`, `uc-15`, `uc-16`,
    `uc-17`, `uc-18`, `uc-19`, `uc-20`, `uc-21`, `uc-22`, `uc-23`, `uc-24`,
    `uc-25`, `uc-26`, `uc-27`, `uc-28`, `uc-29`, `uc-30`, `uc-31`, `uc-32`,
    `uc-33`, `uc-34`, `uc-35`, `uc-36`, `uc-37`, `uc-38`, `uc-39`, `uc-40`,
    `uc-41`, `uc-42`, `uc-44`, `uc-45`, `uc-46`, `uc-47`, `uc-48`, `uc-49`,
    `uc-51`, `uc-52`, `uc-53`, `uc-55`, `uc-56`, `uc-58`, `uc-59`, `uc-61`,
    `uc-62`, `uc-63`, `uc-64`, `uc-65`, `uc-66`, `uc-67`, `uc-69`, `uc-70`,
    `uc-71`, `uc-72`, `uc-73`, `uc-74`, `uc-75`, each asserting its use case's
    "Satisfied" clause on the frames' facts.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
