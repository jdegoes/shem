---
id: 15
title: "Cloudflare's Worker and Golem's router serve no creation, receipts or receiving methods"
state: open
kind: bug
area: [http, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391]
resolution: null
closed_by: null
---

## Problem

Ticket 5 gave `Http.handler` (and so every Effect Cluster runner) the
routes for the rest of the client API, and `Http.provider` uses them:
`POST /<actor>` creates, `POST /<actor>/<key>/<method>/receipts` submits,
`.../receipts/<handle>` re-attaches, and a method that receives takes its
body as NDJSON lines (the argument's, then one per element) while the
answer streams back. The Cloudflare Worker (`shem-cloudflare.ts`, its
router refuses a method that receives with 400 and knows only three-part
paths) and the Golem app's router (`shem-golem.ts`, the same) serve none
of them, so `Actor.create`, `.submit`, `Invocation.attach` and calls that
receive fail through `Http.provider` behind them.

## Expected

The same routes, answered the same way, behind every provider's HTTP
surface.

## Plan

Serve the three routes and the NDJSON body in the Worker (creation and
receipts through the Durable Objects, as `Http.handler` uses the
provider's `start`, `submit` and `attach`) and in the Golem router; run
`code/shem/test/http-receipts.ts`'s checks against each.

## Done when

Each provider's HTTP tests run creation, submission and re-attachment and
a method that receives through `Http.provider`; the line in the website's
"What differs between providers" is removed.

## Log

- 2026-12-10: opened with ticket 5. The Golem session made Golem's
  router accept methods that receive, on the same wire (`{"argument": ...}`
  first, then `{"element": ...}` lines; merged in 4417ea6); creation and
  receipts remain there, and all three in the Worker.
