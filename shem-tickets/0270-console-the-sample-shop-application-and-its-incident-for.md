---
id: 270
title: "Console: the sample shop application and its incident, for tests and docs"
state: open
kind: test
area: [console, tests, docs, console-tui]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [736, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

The mocks tell one story: a `shop` application (order, payment, inventory,
shipment and a `support` harness actor), an incident (23 defects after v14,
fixed by v15), and the staging, golem-dev and cluster connections with their own
stories and the six scenes. Tests, screenshots and docs need it real, with the
fixture's laws (`console/mocks/invariants.mjs`) holding. The first build steps
cannot wait for Shem's new capabilities: the journal (S1, #240) and each
actor's code revision (S17, #258) are step 3 and blocked on John's semantics,
while the test layers are step 1 (decision 916).

## Expected

- The sample application in `code/shem-console/sample/shop/`, and a
  deterministic seeding script per connection's story.
- **The first seed uses only what Shem serves today** (decision 916): the five
  types, their actors and calls, timers and outbox; the incident as module
  versions on `shem dev` (v14 loaded, its 23 defects made by real calls, then
  v15 loaded by `shem dev`'s reload), each defect visible as today's `shem
  inspect`, `shem calls` and the defect log show it.
- **Gains, each tested where it lands:** with #240 the seed's turns and
  attempts are in the journal (history, `42✗`); with #258 each actor names the
  revision it ran. Until then the screens that read them show their degraded
  state over this seed.
- **Canon data inside `code/`** (decision 916): the story's numbers and the
  fixture's laws the seed must keep are copied into
  `code/shem-console/test/fixture/canon/`, never read from `console/mocks/`.

## Plan

- After #189. Step 1 of the map's "Order to build", with the test layers
  (#330 to #335): it needs no capability ticket. #331's shop seed uses it, and
  so does every integration and system test past the first slice.
- Gains with (works without, adds when each lands): #240 (a turn journal on
  `shem dev`), #258 (serve each actor's code revision).
- The other connections' stories (staging, golem-dev, cluster) are seeds for
  those providers' suites under `npm run properties`, each on its own throwaway
  server started through that provider package's harness.
- Part of #187 (the umbrella).
- Guide sections: "The sample application and its incident"; "The fixture"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/fixture.js` and `console/mocks/invariants.mjs`
  (the story and its laws); behaviour, not pixels (decision 784).

## Done when

- **Unit** (`test/unit/sample-shop.test.ts`): each seeding script is
  deterministic (the same seed gives the same digest), and the copied laws
  (`test/fixture/canon/laws.ts`) hold over its plan;
  `test/unit/canon-copy.test.ts`: the copy in `test/fixture/canon/` matches
  `console/mocks/` where that folder exists, and says it skipped where it does
  not (jdegoes/shem).
- **Integration** (`test/integration/sample-shop.test.ts`): seeded into a
  throwaway `shem dev` SQLite app by #331, the incident reads as the story says
  through the real Shem client and today's routes (23 actors whose last call
  was a defect on v14; v15 loaded; the laws hold over what Shem serves). A
  `describe("journal")` block lands with #240 (the turns and attempts in
  history) and a `describe("revisions")` block with #258.
- **System** (`test/system/web/sample-shop.walk.ts`,
  `test/system/tui/sample-shop.frames.ts`): the seeded shop opens on both hosts
  with the incident's 23 defects on Overview.
- All under `npm test` in `code/shem-console`; the acceptance tests (#269,
  #380) and the docs' screenshots (#271) use it.
