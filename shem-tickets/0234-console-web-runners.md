---
id: 234
title: "Console web: Runners (C47)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 793, 799, 819, 915, 916]
resolution: null
closed_by: null
---

## Problem

Runners shows the processes serving a connection: each runner's process (host
and pid, or worker name), protocol, running revision and last lease renewal;
memory and SQLite have one, the serving process; on Golem and Cloudflare
"Runners are the provider's". A runner reads `· gone` when the provider judges
it gone, not after a fixed time: on Cluster over one SQLite file a runner holds
its shards for its process's life (decision 819), so it is gone when its
process ends; the guide and the map, which said "older than 10 s" (the caller
lease), now follow decision 819. Cluster is single node (decision
799): its runners are processes on one machine over one file.

The mocks are closed and still say "past 10 s"; where they differ, decision
819 wins over the mocks: a runner counts as gone when its process ends.

## Expected

- The screen per G-UI §11.
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #376.

## Plan

- After #189 and the read-only screens of step 2 of the map's "Order to build";
  needs #195. The map's "Order to build" places no step for C47; it comes after
  step 2 as a read-only screen.
- Degraded state: Until #259 (blocked, a gain) lands, memory and SQLite show
  their one runner (the serving process) and Cluster the unsupported state with
  its reason; on Golem and Cloudflare "Runners are the provider's".
- Terminal counterpart: #376.
- Part of #187 (the umbrella).
- Depends on: #195 (the frame).
- Gains with (works without, and adds what each brings when it lands): #259
  (list the runners serving an application, with their leases), #258 (serve
  each actor's code revision).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  35, 75.
- Map items: C47 (`research/console-functionality.md`).
- Guide sections: "Runners (§11)"; "11 Runners (C47)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-279-runners.png`,
  `web-280-runners-none.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `runners.test.ts` (Story: each runner's process,
  protocol, revision and last renewal; `· gone` exactly when the served
  liveness says so; Cluster's unsupported state before #259 serves
  runners;
  Golem's and Cloudflare's "Runners are the provider's").
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `runners.test.ts`: one runner (the serving process) on SQLite;
  on #331's fixture under `shem dev --memory` the same; on #331's capability
  stub (`test/fixture/capability-stub.ts`) playing Golem, "Runners are the
  provider's".
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `runners.walk.ts`: the screen on SQLite and the provider's
  note on the stub. Use cases 35 and 75 run end to end in #269.
- Lands with #259: `describe("Cluster runners")` in `runners.test.ts` and
  `runners.walk.ts`, under `npm run properties`, on a throwaway Cluster
  application of three runner processes over one SQLite file (shem-cluster's
  harness): a runner killed reads `· gone` once its process has ended.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
