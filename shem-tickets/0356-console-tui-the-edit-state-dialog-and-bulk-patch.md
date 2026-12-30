---
id: 356
title: "Console TUI: the Edit state dialog and bulk patch (C26)"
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

The Edit state dialog and bulk patch (C26)
(`research/console-interaction-guide.md`, "Edit state dialog (§4.9)"; "4.9 Edit
state (C26)") is built for the web (#212) over core models both hosts draw. The
terminal needs its own view of it: the fields, previews and bands laid out at
80×24 and 140 columns, its keys, and the page behind it kept drawn. In the
terminal the state is edited as JSON (`.jsonc`) in `$EDITOR` (or `vi`, or the
built-in editor if neither, which saves with `Ctrl-S`), errors as `//` comments;
on save the diff and confirm.

## Expected

- The dialog over #212's Logic, per the guide, on both connection kinds (local
  and production).
- The dialog sits in #352's terminal dialog frame (focus trapped, `esc close`,
  `Tab` between fields and buttons, `y` copy as command, the stale note and `R`,
  the refusals and the typed confirmation of the guide's "Confirmation" table).
- `$EDITOR` run with the terminal handed over and restored; the built-in editor
  (`textarea`) when no editor is set.

## Plan

- After #352 and #347; needs #212 (Edit's Logic) and #348 (State, where an edit
  starts).
- Gains with: #242 (an operator turn that sets state; until then `e` shows
  disabled with the reason "S2 not served"), #248 (serve an implementation's
  state Schema; until then the edit is a JSON patch checked by the server, not a
  Schema form).
- Bulk patch lands with #366 (the bulk dialog, C29, last in step 7).
- Step 7 of the map's "Order to build" (`research/console-functionality.md`).
- Web counterpart: #212; it owns the Logic, and this ticket is its terminal
  view.
- Gains with (works without, and adds what each brings when it lands): #260 (a
  Schema annotation for derived values). Until then: derived values are not
  marked, and the dialog says an edit may leave them stale.
- Map items: C26 (`research/console-functionality.md`).
- Guide sections: "Edit state dialog (§4.9)"; "4.9 Edit state (C26)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  9, 14, 71.
- TUI mock frames (`console/mocks/tui/frames/`): `72-edit-editor.txt`,
  `73-edit-confirm.txt`, `19-apply-edits-then-retry.txt`,
  `26-bulk-patch-valid.txt`, `30-bulk-patch-50117.txt`, `158-edit-stale.txt`,
  and the rest of the map's trace for C26.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/edit.play.ts` (`OpenTuiPlay`, FFI-free, on Node): `e`
  opens it, or shows disabled with its reason without S2; the built-in editor
  (`textarea`) when no `$EDITOR` is set; the result becomes a diff to confirm,
  errors reopen it as comments, the Concurrency view after `R`; the JSON-patch
  form without S7.
- **Integration:** `test/integration/tui/edit.test.ts`, the terminal view over
  the real Shem client against #331's throwaway `shem dev` SQLite app:
  - before #242: `e` on a seeded order is disabled with its reason and no
    request leaves;
  - with #242, as `describe("operator turn")` landing with it: an edit of
    o-48213's `total` in the built-in editor writes one operator turn; a turn
    landing first gives the expected-turn refusal;
  - with #248, as `describe("schema form")`: the form drawn from the served
    Schema; with #366, as `describe("bulk patch")`: a bulk patch makes a job.
- **System:** `test/system/tui/edit.frames.ts` (the real TUI on Bun under a pty,
  per #333): with `$EDITOR` set to a script the test controls, the terminal is
  handed to it (the alternate screen left, raw mode off while it runs) and
  restored after, and its output becomes the diff; the diff and confirmation, a
  stale edit, and the bulk patch preview with #366, at 80×24 and 140 columns.
  Its scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's Edit state dialog and bulk patch (C26), per AGENTS.md.
- All under `npm test` in `code/shem-console`.
