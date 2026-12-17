---
id: 75
title: "shem deploy cloudflare deploys an application as a Worker"
state: open
kind: feature
area: [core, provider-cloudflare, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

Deploying a Shem application to Cloudflare means hand-writing a Worker entry
(`host({ actors, functions })`, as shem-cloudflare's src/worker.ts), bundling
it, and writing a Wrangler config with the Durable Object binding. It is easy
to automate: the provider uses one Durable Object class for every actor type
and function (`ShemActor`, bound as `SHEM`), so the config is fixed and adding
or renaming actor types needs no Durable Object migration
(research/shem-cli-landscape.md, Deploy wrapping notes, corrected 2026-12-16).

## Expected

`shem deploy cloudflare [--name n] [--dry-run] [--temporary] [--yes]`
generates the Worker entry from the module, bundles it (esbuild, as
shem-cloudflare's build), writes `wrangler.jsonc` if absent (name, main,
compatibility date and flags `nodejs_compat` and `enable_request_signal`,
binding `SHEM` to class `ShemActor`, one migration creating the class), and
runs `wrangler deploy`, printing the URL to use with `--url`. `--dry-run` runs
`wrangler deploy --dry-run --outdir`. Rollback, versions and auth are
Wrangler's (ticket 77).

## Plan

- The module's implementations must be hostable in a Worker (no Node-only
  Layers): `host`'s own startup check refuses one, and `deploy` reports it
  before uploading.
- With ticket 57's provider-less modules the entry is generated directly;
  until then `deploy cloudflare` takes a `--worker <entry>` the user wrote.
- An existing `wrangler.jsonc` is kept, checked for the binding and class, and
  never rewritten; the migration is added only if the class is new.
- Wrangler is a peer: say how to install it if missing.

## Done when

- shem-cloudflare's tests generate the entry and config for a test app and run
  it on Miniflare (`--dry-run` output), and a manual deploy to a Cloudflare
  account is recorded once.
- Documented in guides/cli.md and the Cloudflare provider page.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
