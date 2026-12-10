---
id: 15
title: "Cloudflare's Worker and Golem's router serve no creation, receipts or receiving methods"
state: closed
kind: bug
area: [http, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 401, 402]
resolution: fixed
closed_by: 8df2a7c, 64caecf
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
- 2026-12-10: Golem's router done. Decision 396 had made it read a
  receiving method's NDJSON body, but it answered a method that only
  receives (no `emits`) as JSON, not NDJSON as `Http.handler` does, so
  `c.sum()` through `Http.provider` failed ("a stream that is not
  NDJSON"): it now answers NDJSON for any method that streams or
  receives. It now creates (`POST /<actor>`: an `init` wire to a fresh
  `create:` key, answered `{"key"}`), submits (`.../receipts`: the call's
  inbox agent is made its record, kept, and a `ShemCall` keeper awaits
  the end and hands it to the record; 202 with the receipt) and
  re-attaches (`.../receipts/<handle>`: the record polled for elements
  and end, answered as the call, any number of times; element lines for
  a method that receives; a handle never submitted ends interrupted; a
  re-attached caller that goes away interrupts the invocation).
  `shem-golem/scripts/http-receipts.mjs` runs `test/http-receipts.ts`'s
  checks against the router, by hand and through `Http.provider` (all
  but `/fn/`, which the router does not serve), and the interruption;
  all failed before (404 on creation) and pass. The Worker remains.
- 2026-12-10: Cloudflare fixed. The Worker now sends every request but
  `POST /call` to `Http.handler` itself, run over a provider of the
  Worker's own whose members reach the actors' objects: `start` (an
  `init` to a new `create:` object, or `/exists`), `client` (`/call`
  under a handle the Worker picks, `/feed` for what the caller sends,
  `/interrupt`), `trigger` (`/call`, async), `submit` (`/submit`) and
  `attach` (`/attach`). A submission's record (`rcpt:`, its elements
  under `rel:`) is written with the snapshot that applies it and with
  each snapshot that answers it, so it outlives an eviction.
  `test/ticket15-http.mjs` (Miniflare) runs `http-receipts.ts`'s checks
  against the Worker, fails before and passes after. Every
  router now serves the whole client API.
