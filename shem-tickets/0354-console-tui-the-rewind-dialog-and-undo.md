---
id: 354
title: "Console TUI: the Rewind dialog and undo (C25)"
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

The Rewind dialog and undo (C25) (`research/console-interaction-guide.md`,
"Rewind dialog (§4.7)"; "4.7 Rewind (C25)") is built for the web (#210) over
core models both hosts draw. The terminal needs its own view of it: the fields,
previews and bands laid out at 80×24 and 140 columns, its keys, and the page
behind it kept drawn. Rewind sets the root state to its state after turn N as a
new turn; `u` opens it as undo.

## Expected

- The dialog over #210's Logic, per the guide, on both connection kinds (local
  and production).
- The dialog sits in #352's terminal dialog frame (focus trapped, `esc close`,
  `Tab` between fields and buttons, `y` copy as command, the stale note and `R`,
  the refusals and the typed confirmation of the guide's "Confirmation" table).
- The bulk rewind of marked rows lists, per actor, the sends that will not be
  recalled, the still-pending timers and any handle-rule refusal.

## Plan

- After #352 and #347; needs #210 (Rewind's Logic), #349 (History) and #342
  (undo `u`).
- Gains with (works without, and adds what each brings when it lands): #244
  (rewind an actor to turn N; until then `b` and `u` show disabled with the
  reason "S3 not served"), #360 (cancel, for what a rewind cannot recall; until
  then the dialog lists those sends without a Cancel action).
- The bulk rewind of marked rows lands with #366 (C29, last in step 7).
- Step 7 of the map's "Order to build" (`research/console-functionality.md`).
- Web counterpart: #210; it owns the Logic, and this ticket is its terminal
  view.
- Map items: C25 (`research/console-functionality.md`).
- Guide sections: "Rewind dialog (§4.7)"; "4.7 Rewind (C25)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  10, 11, 59, 64.
- TUI mock frames (`console/mocks/tui/frames/`): `61-rewind.txt`,
  `25-bulk-rewind-marked.txt`, `29-chain-rewind-undo-48035.txt`,
  `31-chain-edit-undo-paths.txt`, `139-rewind-result.txt`,
  `152-undo-result.txt`, `157-rewind-stale.txt`, and the rest of the map's trace
  for C25.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/rewind.play.ts` (`OpenTuiPlay`, FFI-free, on Node):
  `b` on a turn opens it at that turn, `[` `]` move the target, `u` opens it as
  undo of the session's last edit or rewind; without S3 in the capability map
  `b` and `u` show disabled with their reason.
- **Integration:** `test/integration/tui/rewind.test.ts`, the terminal view over
  the real Shem client against #331's throwaway `shem dev` SQLite app:
  - before #244: `b` on a seeded order's turn is disabled with its reason and no
    request leaves;
  - with #244, as `describe("rewind")` landing with it: rewinding o-48213 to
    turn 39 advances its turn (to 42), keeps its history and lists the sends it
    will not recall; undo restores it;
  - with #366, as `describe("bulk rewind")`: marked rows list per actor what
    will not be recalled.
- **System:** `test/system/tui/rewind.frames.ts` (the real TUI on Bun under a
  pty, per #333): the disabled key, then with #244 Rewind, its result message
  ("Rewound o-48213 to turn 39 (turn 42)") and undo, at 80×24 and 140 columns.
  Its scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's Rewind dialog and undo (C25), per AGENTS.md.
- All under `npm test` in `code/shem-console`.
