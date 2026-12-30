---
id: 237
title: "Console web: performance budgets"
state: open
kind: test
area: [console-web, console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

The story has 1 284 actors; production may have far more. Only #189
measures anything.

## Expected

- Budgets, provisional until #189's measurements revise them:
  - counted under `npm test` (deterministic): the Actors list over 100 000 rows
    mounts at most 80 rows; the tail at its cap renders at most one batch per
    animation frame and holds at most 1 000 rows; State at 2 000 nodes mounts
    only the expanded nodes; the bundle is at most 600 kB gzipped; a scan
    makes no more requests than C11's notice names, on Golem and Cloudflare
    played by #331's capability stub;
  - timed under `npm run properties`, as the median of five runs on Chromium:
    first screen within 1 500 ms of navigation, a scroll frame under 16 ms over
    100 000 rows, a tail frame under 50 ms at 1 000 events/s, State of 1 MB
    decoded and drawn within 300 ms.
- Measured on Effect UI's web host (`effect/ui/html`, served by `shem console
  --web`) over the host-free core; the terminal's budgets are #378.

## Plan

- After #189 (the package on Effect UI and the first slice on both hosts), whose
  measurements set the first budgets; held against every screen as it lands.
- Terminal counterpart: #378.
- Part of #187 (the umbrella).
- Depends on: #189 (the package on Effect UI and the first slice on both hosts).
- Map items: C5, C10, C13 (`research/console-functionality.md`).
- Guide sections: "3 Actors (C5, C6, C7, C11, C45, C46)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `performance.test.ts` (pure: the virtualiser mounts
  at most 80 of 100 000 rows; the tail's cap holds over a generated burst and
  batches per frame; State mounts only expanded nodes of 2 000).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `performance.test.ts`: scans on #331's capability stub
  (`test/fixture/capability-stub.ts`) playing Golem and Cloudflare make no more
  requests than the cost notice named (requests counted); the bundle's gzipped
  size is at most 600 kB.
- **System** (`test/system/web/`, Playwright over the real `shem console
  --web`): `performance.walk.ts`: under `npm test` the counted budgets in the
  real page (rows mounted while scrolling 100 000, renders per tail batch);
  `performance-timing.walk.ts`, under `npm run properties` only: the timed
  budgets as medians of five runs with Playwright's tracing, failing when a
  median passes its budget.
- All under `npm test` in `code/shem-console`.
