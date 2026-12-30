---
id: 360
title: "Console TUI: Cancel, interrupt and restart (C31)"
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

`x` opens Cancel or interrupt in the terminal, from an actor's detail, Calls,
Timers or a marked list; on `shem serve` and `dev`, Restart (`shem restart`,
`--crash`) shows recovery. The dialogs say the action cannot be undone and what
an interrupt cascades to. Their model and commands are ticket 216's core Logic;
this ticket is their terminal view, with the result in the command line
("Cancelled r-43d0").

## Expected

- The Cancel, interrupt and Restart dialogs per G-UI §4.13 as terminal views of
  #216's Logic, the cascade listed in a `scrollbox` that fits 80×24.
- After a write the dialog closes onto the list it came from, the same row
  focused, with the result in the command line and a toast (#342).
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #352 (the
  dialog frame). Interrupt from outside is a gain (#247, below), not a
  dependency.
- The map's "Order to build" (`research/console-functionality.md`): step 7
  (writes: C31 with C23, first).
- Web counterpart: #216. The Logic is #216's, in the core; this ticket is its
  terminal view.
- Gains with (works without, in a marked degraded state, and adds what each
  brings when it lands): #247: without it, interrupt is shown disabled with its
  reason and only Cancel by receipt is offered.
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 15, 37, 56.
- Part of #187 (the umbrella).
- Map items: C31 (`research/console-functionality.md`).
- Guide sections: "Cancel and interrupt dialog (§4.13)"; "4.13 Cancel and
  interrupt (C31)"; "The frame" ("TUI")
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `69-cancel.txt`,
  `105-restart.txt`, `168-calls-cancel.txt`, `169-calls-interrupt.txt`,
  `182-calls-cancel-result.txt`, `04-cancel-timer-done.txt`, and 4 more in the
  map's trace for C31.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/cancel.play.ts` (`OpenTuiPlay`, FFI-free): `x` opens
  the variant the focused row needs (receipt, timer, invocation); the typed
  confirmation on production; `Esc` closes without writing and refocuses the
  row; before #247, interrupt is shown disabled with its reason and only Cancel
  by receipt is offered; the cascade list scrolls inside the dialog.
- **Integration:** `test/integration/tui/cancel.test.ts`, the TUI view over the
  real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: a cancel from the dialog ends the receipt in the throwaway app
  (`shem calls` reads interrupted); a timer cancel removes the timer; Restart
  with `--crash` brings the app back and the view reconnects; before #247 the
  interrupt route is not called. The gain's test, "interrupt from outside" (the
  invocation ends interrupted and its cascade matches the dialog's list), lands
  with #247 as a `describe` block in this file.
- **System:** `test/system/tui/cancel.frames.ts` on Bun (#333): the cancel,
  interrupt and restart frames at 80×24 and 140 columns against `69-cancel.txt`,
  `169-calls-interrupt.txt` and `105-restart.txt`, and the cascade scrolled at
  80×24; after a write the list it came from with the same row focused and the
  result in the command line; a parity scenario for the cancel result (added to
  #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console` (the unit and integration tiers
  under vitest on Node, the frames under `bun test`, decision 916).
