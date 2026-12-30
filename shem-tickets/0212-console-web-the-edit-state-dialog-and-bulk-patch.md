---
id: 212
title: "Console web: the Edit state dialog and bulk patch (C26)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Edit writes the root state through a Schema form or a JSON patch, with help on
each value, derived values beside a field (`sum(lines) = 61.00`), "Change a
value first", a refusal over handles, a three-way conflict view with Reapply
when the actor moved, "Edit and retry" on a defect attempt, a gold warning where
a derived request's argument changes, and bulk patch over marked actors as a job
(a path set to its derived value, the command folded, the rows scrolled).

## Expected

- The dialog per G-UI §4.9 and bulk patch per §5.4.
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #208 and #203; needs #242 (S2) and #248 (S7): C26 "rests on S2, S7",
  so the dialog ships only with them. Step 7 of the map's "Order to build".
- Degraded state (marked on screen): on a connection whose Shem does not serve
  S2 (#331's capability stub), Edit shows disabled with the reason.
- Bulk patch lands with #222, as `describe("bulk patch")` in #222's
  `bulk.test.ts` and `bulk.walk.ts`; this ticket does not wait for it.
- Degraded state (marked on screen): until #260 lands derived values are not
  shown beside a field, and bulk patch cannot set a path to its derived value;
  both say so.
- Part of #187 (the umbrella). Terminal counterpart: #356.
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #203 (the State tab, the scrubber and diffs), #242 (an
  operator turn that sets state), #248 (serve an implementation's state
  Schema).
- Gains with (works without, and adds what each brings when it lands): #260 (a
  Schema annotation for derived values).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  9, 14, 71.
- Map items: C26 (`research/console-functionality.md`).
- Guide sections: "Edit state dialog (§4.9)"; "4.9 Edit state (C26)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-39-dialog-edit-form.png`,
  `web-40-dialog-edit-patch.png`, `web-41-dialog-edit-conflict.png`,
  `web-42-dialog-apply-edits.png`, `web-43-edit-toast.png`,
  `web-65-dialog-edit-50117.png`, `web-66-dialog-edit-retry.png`,
  `web-67-edit-50117-toast.png`, `web-105-edit-refused-handles.png`,
  `web-106-apply-edits-then-retry.png`, and 11 more in the map's trace for C26.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/edit-state.test.ts`: Story tests of the form and the
  patch, "Change a value first", the refusal over handles, the three-way
  conflict with Reapply, Edit and retry, the gold warning on a derived request's
  argument; without S2 disabled with its reason; without #260 no derived value
  beside a field, and the dialog says so; `Story.check` that a form's edit and
  the equivalent JSON patch give the same state (a short budget under `npm
  test`, the full one under `npm run properties`).
- **Integration:** `test/integration/edit-state.test.ts`: the real Shem client
  through the core and the web backend, against #331's throwaway `shem dev`
  SQLite app with the sample shop, an edit lands as an operator turn; one made
  after the actor moved returns the conflict; on #331's capability stub
  (`test/fixture/capability-stub.ts`) without S2, Edit is disabled and no route
  is called.
- **System:** `test/system/web/edit-state.walk.ts`: Playwright over the real
  `shem console --web`, keyboard only: form, patch, conflict and Reapply, Edit
  and retry, and the derived values' degraded note. Use cases 9, 14 and 71 are
  run end to end by #269; parity with #356 by #334.
- Lands with #260: `describe("derived values")` in `edit-state.test.ts` (the sum
  of `lines` beside `total`).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
