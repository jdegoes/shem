---
id: 368
title: "Console TUI: Audit (C36)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 915]
resolution: null
closed_by: null
---

## Problem

`:audit` lists every write, the agent's too ("john, proposed by the agent"),
with its command and outcome, filterable with `/`, exportable with `E`, and with
Undo on an edit or rewind in any later session, guarded by its expected turn.
The model is the core Logic of ticket 224; the terminal shows the command in
full on `Enter` rather than in a tooltip.

## Expected

- The screen per G-UI §5.5 as a terminal view of #224's Logic, Undo through
  #354's Rewind dialog.
- Built with `@effect/ui-opentui` on Bun over the shared core (decision 915);
  no copy or logic of its own: what it shows comes from the core's catalogue.

## Plan

- After #189, #336 (the host on Bun) and #339 (the frame); needs #224 (the Audit
  Logic), #266 (the job service), #354 (Rewind and undo).
- The map's "Order to build" (`research/console-functionality.md`): step 7
  (writes: C36 with C24 to C32).
- Web counterpart: #224. The Logic is #224's, in the core; this ticket is its
  terminal view.
- Gains with (works without, in a marked degraded state, and adds what each
  brings when it lands): #252 (roles on verifiers, and an audit record of every
  write): until it lands the list is the job service's copy and says so.
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end in the
  terminal by #380: 30, 52, 64.
- Part of #187 (the umbrella).
- Map items: C36 (`research/console-functionality.md`).
- Guide sections: "Audit (§5.5)"; "5.5 Audit (C36)"; "The frame" ("TUI")
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `89-audit.txt`,
  `242-audit-staging-session.txt`, `287-audit-undo.txt`.
- Mock reference: `console/mocks/tui/frames.js` over `console/mocks/fixture.js`;
  it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/audit.play.ts` (`OpenTuiPlay`, FFI-free): a row's who
  reads "proposed by the agent" for the agent's writes; `Enter` shows the full
  command; Undo opens Rewind with the expected turn.
- **Integration:** `test/integration/tui/audit.test.ts`, the TUI view over the
  real Shem client against #331's throwaway `shem dev` SQLite app with the
  sample shop: a write made through the console against the throwaway app
  appears with its command; Undo of an edit from an earlier session rewinds it,
  refused once the actor moved past the expected turn.
- **System:** `test/system/tui/audit.frames.ts` on Bun (#333): the audit and
  undo frames at 80×24 and 140 columns against `89-audit.txt` and
  `287-audit-undo.txt`; a parity scenario for a row (added to #334).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's keys and view, per AGENTS.md.
- All under `npm test` in `code/shem-console`.
