---
id: 76
title: "shem deploy golem deploys an application as a Golem component"
state: open
kind: feature
area: [core, provider-golem, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

Deploying a Shem application to Golem means hand-writing a component
(golem.yaml and an agent entry calling `host({ actors, functions })`, as
shem-golem's src/main.ts) and running the repository's `npm run deploy`
(scripts/deploy.mjs), which wraps `golem deploy` with what Shem needs: it
holds traffic until each changed component's new revision has loaded, falls
back to switching back and forward, checks the revision, and moves Shem's
actor agents to the new revision (ticket 13). John wants this shipped to
users, symmetric with Cloudflare's (decision 495).

## Expected

`shem deploy golem [-L|-C|-E env] [--plan] [--skip-agent-updates] [--yes]`
generates the component from the module (manifest and agent entry, effect
pinned to the Golem Effect SDK's version), then runs Shem's Golem deploy,
shipped as part of the shem-golem package, and prints the router URL to use
with `--url`.

The two deploys are symmetric in shape (generate the platform's config and
entry from the module, then run the platform's one deploy command), but not in
what follows. Cloudflare runs a Durable Object's newest code the next time the
object starts, so `wrangler deploy` is all there is. Golem keeps each agent on
the revision it was created with until it is updated, and loads a revision's
code lazily on first use (minutes, on Golem 1.6.1 on macOS), so bare `golem
deploy` would leave actors on old code and make the first requests wait past
Golem's 60 s cut-off. Shem's Golem deploy adds the load hold and the agent
moves, so it is a larger command, not a pass-through.

## Plan

- Move scripts/deploy.mjs and its helpers (update-agents, deployment, the REST
  proxy) from repository scripts into the shem-golem package as a library and
  a `shem deploy golem` entry; keep the repository's `npm run deploy` as a
  thin wrapper.
- Component template: golem.yaml (app, components, environments `local` and
  `cloud`), the agent entry, permission cards (`npm run cards`).
- `--plan` maps to `golem deploy --plan`; `-L`/`-C`/`-E` pass through.
- Requires the `golem` CLI; say how to install it if missing.

## Done when

- shem-golem's test.sh deploys a generated test app with `shem deploy golem
  -L` to its throwaway server and calls it with `shem call --url`; a second
  deploy moves its agents.
- Documented in guides/cli.md and the Golem provider page, including why it
  does more than `golem deploy`.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
