---
id: 98
title: "shem deploy cloudflare and shem rollback cloudflare checked on a real account"
state: open
kind: task
area: [provider-cloudflare, tests]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [507]
resolution: null
closed_by: null
---

## Problem

`shem deploy cloudflare` (ticket 75) and `shem deployments cloudflare` and
`shem rollback cloudflare` (ticket 77) are accepted on shem-cloudflare's
stand-in Wrangler (`test/wrangler-stub.mjs`) and Miniflare (decision 507).
The stand-in encodes how Wrangler 4.175.0's source writes its output file,
its `--temporary` claim lines, its deployments JSON and its error texts; only
a run against Cloudflare shows whether Cloudflare accepts the generated
config (SQLite-backed Durable Objects, `exports`, migrations) and prints what
the commands parse.

## Expected

Once John has a Cloudflare account: a deploy, a `--temporary` deploy (no
credentials; Wrangler asks to accept Cloudflare's terms, which John does), a
deployments listing and a rollback, each run once with its command and output
recorded in this ticket's Log; every difference from the stand-in fixed in
`test/wrangler-stub.mjs` (and in the commands, where they misread Cloudflare),
with the stand-in's tests still passing.

## Done when

- The four runs are recorded here.
- The stand-in answers as the real runs did, wherever they differ.

## Log

- 2026-12-17: filed from ticket 75's criterion 12 and ticket 77's real
  rollback (criterion 6), moved here by John's ruling (decision 507).
  Wrangler 4.175.0 has `deploy --temporary`: hidden from `--help`
  (`temporaryArgDefinition`, `hidden: true`, in its `wrangler-dist/cli.js`),
  documented on Cloudflare's Wrangler commands page (4.102.0 or later).
