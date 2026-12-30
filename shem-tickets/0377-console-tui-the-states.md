---
id: 377
title: "Console TUI: loading, live, stale, writes-off, unsupported, error and empty states (C40)"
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

Every screen handles loading (saying what it waits on, Cancel after 8 s), live
and stale (gold after the stale time, saying when it last updated, `R`
refreshes), writes off, unsupported (never an empty table), errors per panel
with Retry and Copy details (copied with OSC 52), and empty states that say what
fills them. In the terminal there are no skeleton shapes: a loading panel is a
line that says what it waits on. The states' model is ticket 235's core Logic.

## Expected

- Shared terminal components for every state, used by every screen, so a screen
  ticket draws none of its own; the live indicator's word in the header.
- Copy details copies the error, and any `shem` command in it shell-quotes
  every untrusted value (decision 916).
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #235 (the
  states' shared Logic).
- The map's "Order to build" (`research/console-functionality.md`): step 2
  (read-only screens over today's routes).
- Web counterpart: #235. The Logic is #235's, in the core; this ticket is its
  terminal view.
- Part of #187 (the umbrella).
- Map items: C40 (`research/console-functionality.md`).
- Guide sections: "States every screen handles"; "The frame" ("TUI")
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `12-error.txt`,
  `104-stale-error.txt`, `157-rewind-stale.txt`, `158-edit-stale.txt`,
  `102-writes-off.txt`, `103-unsupported.txt`,
  `272-notify-other-connection.txt`.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/states.play.ts` (`OpenTuiPlay`, FFI-free): each
  state's component on a sample panel; loading says what it waits on and offers
  Cancel after 8 s (a test clock); stale turns gold and names the last update,
  and keeps its word in `NO_COLOR`; `R` clears stale; unsupported never draws an
  empty table; empty says what fills it; the live indicator's word in the
  header for live, paused and stale; Copy details of an error whose request
  names the key `o-1'; rm x` copies a command where the key stays one quoted
  argument. And `test/unit/tui/states-shared.test.ts` (static): no file under
  `src/tui/screens/` defines a loading, stale, error, unsupported or empty view
  of its own; each imports the shared ones.
- **Integration:** `test/integration/tui/states.test.ts`, the TUI view over the
  real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: stopping the throwaway app turns the open view stale and then
  error with Retry; starting it again and Retry recovers; an unsupported route
  (from #331's capability stub) shows its state; a request the stub holds back
  past 8 s shows Cancel, and Cancel ends it.
- **System:** `test/system/tui/states.frames.ts` on Bun (#333): the error,
  stale, writes-off and unsupported frames at 80×24 and 140 columns against
  `12-error.txt`, `104-stale-error.txt`, `102-writes-off.txt` and
  `103-unsupported.txt`; through the pty (decision 916), Copy details writes an
  OSC 52 sequence carrying exactly the copied text; a parity scenario per state
  (added to #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
