---
id: 200
title: "Console web: the Actors list, saved views and the cost notice (C5, C7, C11)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [502, 514, 757, 784]
resolution: null
closed_by: null
---

## Problem

The Actors list is paged, sorted by last activity, with columns for status,
type, key, mode, turn, version, activity, open receipts and chosen state paths
("add as column" from State). New rows wait behind "12 new · show" so the cursor
holds (decision 757). Marked rows feed bulk actions: "All N matching" only with
S10, otherwise "load all to act". `d` compares two marked rows; the focused row
takes the write keys; `c` with no row opens New actor. Before a scan that wakes
many actors the cost notice says how many requests it makes (C11).

## Expected

- The list per G-UI §3, saved views in the sidebar and as links, the cost notice
  and limits for every continuous scan (live counts, S9 status, the check
  exporter, the polling fallback, the agent's tools).

## Plan

- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #199 (the query language), #275 (live data,
  refresh after writes, and polling budgets).
- Gains with (works without, and adds what each brings when it lands): #250
  (actor status, with the code revision), #251 (server-side queries over actors
  and calls).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  5, 51, 65.
- Map items: C5, C7, C11 (`research/console-functionality.md`).
- Guide sections: "Actors (§3)"; "3 Actors (C5, C6, C7, C11, C45, C46)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-10-actors-completion.png`,
  `web-12-actors-marked.png`, `web-13-actors-pane.png`,
  `web-14-actors-copy-link.png`, `web-90-staging-cost-notice.png`,
  `web-91-staging-filtered-page.png`, `web-104-golem-queued-update.png`,
  `web-124-bulk-cancel-marked.png`, `web-125-bulk-patch-marked.png`,
  `web-153-bulk-all-cancel.png`, and 10 more in the map's trace for C5, C7, C11.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Walk tests: filter, sort, mark, save and open a view; the cost notice on
  Cloudflare local.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
