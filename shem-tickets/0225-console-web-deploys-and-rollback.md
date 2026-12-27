---
id: 225
title: "Console web: Deploys and rollback (C20)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [514, 784]
resolution: null
closed_by: null
---

## Problem

Deploys lists versions newest first with their revision and the handlers that
changed (S17), and reaches it from State's "Deploy a transform". Rollback, where
the provider has deployments (Cloudflare, code only; Golem, decision 514), first
shows the actors the older code cannot read, What-if of sample inputs on it, and
on Golem a sampled preview; production asks for the typed version. SQLite and
memory have no deployments (inherent).

## Expected

- The screen, a version's detail and the rollback dialog per G-UI §6, the
  rollback note from the capability map.
- The rollback preview loads the older version's module, built from that
  version's commit, through the backend (C20).

## Plan

- Part of #187 (the umbrella).
- Depends on: #195 (the frame).
- Gains with (works without, and adds what each brings when it lands): #208 (the
  dialog frame, confirmation, refusals, stale guard and copy as command), #209
  (the Retry dialog), #240 (a turn journal on `shem dev`), #250 (actor status,
  with the code revision), #258 (serve each actor's code revision), #214
  (What-if and the reach).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  4, 19, 36.
- Map items: C20 (`research/console-functionality.md`).
- Guide sections: "Deploys (§6)"; "6 Deploys (C20)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-69-deploys.png`,
  `web-70-deploy-v14.png`, `web-95-staging-rollback.png`,
  `web-247-deploys-golem.png`, `web-248-deploys-cluster.png`,
  `web-249-deploys-local.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Walk tests on Cloudflare local; Golem in a granted slot.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
