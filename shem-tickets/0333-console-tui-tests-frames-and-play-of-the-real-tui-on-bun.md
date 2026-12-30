---
id: 333
title: "Console TUI tests: frames and Play of the real TUI on Bun"
state: closed
kind: test
area: [console-tui, tests]
assignee: console-infra
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 915, 916, 928]
resolution: fixed
closed_by: null
---

## Problem

The TUI mock is checked by its frames (`console/mocks/tui/frames/`, each a text
export with a status file), by `console/mocks/tui/flow-keys.mjs` (the terminal
flows' key sequences) and by `console/mocks/tui/fit.mjs` (every frame fits its
size). Decision 915's system tier asks for frame or Play tests of the real TUI
on Bun. `@effect/ui-opentui` gives `OpenTuiTest`, a frame harness that needs
FFI, and the FFI-free `OpenTuiPlay`, which has no layout
(`research/console-ui-effect-ui.md`). A test of the real `shem console`
process also needs a pseudo-terminal.

## Expected

- `test/system/tui/` in `code/shem-console`, run on Bun by `npm test` (decision
  916): `test/system/tui/run.mjs` lists every `*.frames.ts` and passes them to
  `bun test` by path (Bun's runner picks up a file named so only by path), and
  fails clearly when Bun 1.3.14 or later is missing.
- Two helpers:
  - `test/system/tui/frames.ts`: starts #331's fixture, mounts the real TUI
    under `OpenTuiTest` at a given size and colour mode, sends keys, and
    captures each frame as text;
  - `test/system/tui/pty.ts`: spawns the real `shem console` under `Bun.spawn`
    with its `terminal` option (`Bun.Terminal`, checked on Bun 1.3.14: the child
    sees a tty of the asked size), sends keys and resizes, reads the output
    stream, and checks the terminal is restored (alternate screen left, raw
    mode off) when the process ends, by `q`, SIGINT or a crash.
- Each frame asserted on its facts (connection, ids, turns, tallies, the status
  words), never on its pixels; snapshots kept only for the frame's layout at
  80×24 and 140 columns, reviewed when they change.
- The mock's `fit.mjs` rule on every captured frame: nothing past the width,
  the header and breadcrumb shortened as the frame says.
- One frames file per TUI ticket (`<topic>.frames.ts`), owned by it and named
  in its Done when (decision 916).

## Plan

- After #189 (the first frames, `first-slice.frames.ts`). Step 1 of the map's
  "Order to build"; it needs #331 (the fixture). The pty helper drives #189's
  first TUI; #336 (the host) comes after this ticket and uses both helpers, so
  neither waits on the other.
- Folds in the terminal part of #268 (the mock's `flow-keys.mjs` and `fit.mjs`).
- Part of #187 (the umbrella).
- Guide sections: "The frame" ("TUI"); "Keys"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/tui/frames.js`, `console/mocks/tui/fit.mjs`,
  `console/mocks/tui/flow-keys.mjs`.

## Done when

- **Unit** (`test/unit/tui/frame-facts.test.ts`): the fact extractor reads a
  recorded frame's connection, ids, turns and tallies, in colour and under
  `NO_COLOR`.
- **Integration** (`test/integration/tui/frames-start.test.ts`): the frames
  helper starts the fixture and mounts the TUI's client Layer against it, and
  stops it, pass or fail.
- **System:** `test/system/tui/frames.frames.ts` proves the helper on Bun (a
  frame wider than its size fails, a key the frame does not handle is
  reported); `test/system/tui/pty.frames.ts` proves the pty helper (the child
  sees an 80×24 tty, a resize reaches it, a planted crash that leaves raw mode
  on fails the restore check); `test/system/tui/fit.frames.ts`: every screen at
  80×24, 120 and 140 columns, in 256 colours, 16 colours and `NO_COLOR`.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-30: built (decision 928).
  - Unit: `test/unit/tui/frame-facts.test.ts`, over the recorded frames
    in `test/unit/tui/recorded/`, and `test/unit/tui/colour.test.ts`.
  - Integration: `test/integration/tui/frames-start.test.ts` and
    `test/integration/tui/run-bun.test.ts`.
  - System, all three run by `run.mjs` under `npm test`:
    - `test/system/tui/frames.frames.ts`: a frame past its size fails,
      and an unhandled key is reported;
    - `test/system/tui/pty.frames.ts`: the child sees 80×24, a resize
      reaches it, `q` and SIGINT restore the terminal, and a planted
      raw-mode crash fails the check;
    - `test/system/tui/fit.frames.ts`: three screens at three sizes in
      three colour modes, with layout snapshots at 80×24 and 140.

  The TUI gained its colour modes (`src/tui/colour.ts`). Two things found
  along the way:
  - Bun's pty raises no SIGWINCH on a resize. The helper sends it.
  - OpenTUI draws unstyled text in RGB white rather than the terminal's
    default colour, even under NO_COLOR. That is the host's default, and
    it is out of scope here; reported to be filed as its own ticket.
