---
id: 213
title: "Console web: the Repair dialog (C27)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [770, 784]
resolution: null
closed_by: null
---

## Problem

Repair, the fallback to "Deploy a transform", is the one console write that is
not a turn: it swaps an unreadable actor's snapshot for a node re-encoded with
the current Schemas, byte-exact against the stored one, always behind the typed
key, wherever state persists (decision 770).

## Expected

- The dialog per G-UI §4.10.

## Plan

- Part of #187 (the umbrella).
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #203 (the State tab, the scrubber and diffs), #243 (repair
  an actor whose snapshot does not decode).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  13.
- Map items: C27 (`research/console-functionality.md`).
- Guide sections: "Repair dialog (§4.10)"; "4.10 Repair (C27)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-92-staging-unreadable.png`,
  `web-93-staging-repair.png`, `web-234-refused-expect-digest.png`,
  `web-237-refused-repaired.png`, `web-250-golem-repair.png`,
  `web-253-staging-after-repair.png`, `web-262-golem-job-repaired.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- A walk test over an actor made unreadable by a Schema change.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
