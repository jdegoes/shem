---
id: 357
title: "Console TUI: the Repair dialog (C27)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [770, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

The Repair dialog (C27) (`research/console-interaction-guide.md`, "Repair dialog
(§4.10)"; "4.10 Repair (C27)") is built for the web (#213) over core models both
hosts draw. The terminal needs its own view of it: the fields, previews and
bands laid out at 80×24 and 140 columns, its keys, and the page behind it kept
drawn. Repair is the one console write that is not a turn.

## Expected

- The dialog over #213's Logic, per the guide, on both connection kinds (local
  and production).
- The dialog sits in #352's terminal dialog frame (focus trapped, `esc close`,
  `Tab` between fields and buttons, `y` copy as command, the stale note and `R`,
  the refusals and the typed confirmation of the guide's "Confirmation" table).

## Plan

- After #352 and #347; needs #213 (Repair's Logic) and #348 (State, which shows
  an unreadable snapshot).
- Gains with: #243 (repair an actor whose snapshot does not decode): until it
  lands, an `! unreadable` actor shows Repair disabled with the reason "S2r not
  served", and the raw bytes and their digest stay readable.
- Step 7 of the map's "Order to build" (`research/console-functionality.md`).
- Web counterpart: #213; it owns the Logic, and this ticket is its terminal
  view.
- Map items: C27 (`research/console-functionality.md`).
- Guide sections: "Repair dialog (§4.10)"; "4.10 Repair (C27)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  13.
- TUI mock frames (`console/mocks/tui/frames/`): `106-staging-unreadable.txt`,
  `107-staging-repair.txt`, `225-refused-expect-digest.txt`,
  `228-refused-repaired.txt`, `250-golem-repair.txt`,
  `251-staging-after-repair.txt`, and the rest of the map's trace for C27.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/repair.play.ts` (`OpenTuiPlay`, FFI-free, on Node):
  it opens on an `! unreadable` actor, or shows disabled with its reason without
  S2r; the typed key is required on every connection; the expected-digest
  refusal and "Already repaired".
- **Integration:** `test/integration/tui/repair.test.ts`, the terminal view over
  the real Shem client against #331's throwaway `shem dev` SQLite app (Repair is
  on SQLite, not memory, decision 770):
  - before #243: an actor whose snapshot the test makes undecodable shows `!
    unreadable`, its raw bytes and digest, and Repair disabled with its reason;
  - with #243, as `describe("repair")` landing with it: it is repaired only when
    the stored bytes match the preview's digest and the new node decodes
    strictly.
- **System:** `test/system/tui/repair.frames.ts` (the real TUI on Bun under a
  pty, per #333): the unreadable state with the disabled action; with #243 the
  dialog, a digest refusal and the state after, at 80×24 and 140 columns. Its
  scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's Repair dialog (C27), per AGENTS.md.
- All under `npm test` in `code/shem-console`.
