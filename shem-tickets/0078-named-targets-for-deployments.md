---
id: 78
title: "Named targets for deployments (--target and shem.json)"
state: open
kind: feature
area: [core, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

Calling a deployment repeats `--url` and `-H` on every command; Golem has
environments and profiles, Wrangler environments
(research/shem-cli-landscape.md, Patterns 11).

## Expected

A `shem.json` (or package.json's `"shem": {"targets"}`) names targets: `{
"prod": { "url": "https://...", "headers": { "Authorization": "Bearer
${PROD_TOKEN}" }, "provider": "cloudflare" } }`; `--target prod` (or
`$SHEM_TARGET`) uses one. Values may name environment variables, never hold
secrets literally (warn when they do).

## Plan

- Precedence: flags over target over environment.
- `deploy` records the URL it deployed to in the target it was given.

## Done when

- test/cli.ts covers lookup, precedence and environment expansion; documented.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
