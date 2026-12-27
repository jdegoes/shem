---
id: 212
title: "Console web: the Edit state dialog and bulk patch (C26)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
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

## Plan

- Part of #187 (the umbrella).
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #203 (the State tab, the scrubber and diffs), #242 (an
  operator turn that sets state), #248 (serve an implementation's state Schema),
  #222 (the bulk dialog and creating a job).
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

- Walk tests: form, patch, conflict and Reapply, Edit and retry, bulk patch of
  23.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
