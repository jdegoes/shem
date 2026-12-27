---
id: 211
title: "Console web: the Fork dialog and fork band (C30)"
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

Fork makes a new actor of the same type under a fresh `create:` key from turn
N's state, held and with no mode; the band marks it everywhere; resuming or
invoking on it is "live" and reaches real actors and functions; "Apply my edits
to source" opens Edit on the source. A fork cannot be removed until S14, so
production asks for the typed key.

## Expected

- The dialog, band and apply-to-source per G-UI §4.8; bulk fork from marked
  rows.
- Forks are tagged `forked:yes` and left out of checks and counts (C21, C30).

## Plan

- Part of #187 (the umbrella).
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #205 (History, turn detail, links to a turn, export and
  import), #246 (fork an actor from turn N), #254 (hold and resume an actor),
  #212 (the Edit state dialog and bulk patch), #214 (What-if and the reach),
  #222 (the bulk dialog and creating a job), #215 (the Invoke dialog and New
  actor).
- Gains with (works without, and adds what each brings when it lands): #255
  (remove an actor).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  12.
- Map items: C30 (`research/console-functionality.md`).
- Guide sections: "Fork dialog and fork band (§4.8)"; "4.8 Fork (C30)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-36-dialog-fork.png`,
  `web-37-fork-result.png`, `web-38-dialog-whatif-fork.png`,
  `web-42-dialog-apply-edits.png`, `web-101-fork-whatif-on-source.png`,
  `web-102-fork-resume.png`, `web-129-fork-prod-typed.png`,
  `web-136-fork-whatif-no-mode.png`, `web-152-invoke-held-fork.png`,
  `web-155-fork-fresh-history.png`, and 2 more in the map's trace for C30.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Use case 12's flow as a walk test.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
