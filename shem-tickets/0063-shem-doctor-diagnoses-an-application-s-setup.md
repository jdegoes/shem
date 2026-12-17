---
id: 63
title: "shem doctor diagnoses an application's setup"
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

Most failures an agent hits running Shem are setup failures: no module found,
a definition not implemented, a Layer that does not build, a store it cannot
open, a `--url` that is not Shem, mismatched versions of shem and effect
(Golem pins effect 4.0.0). Each shows up as a different error on a different
command; `encore check` boots and probes in one
(research/shem-cli-landscape.md).

## Expected

`shem doctor` runs every check and prints one line per check (ok, or what is
wrong and how to fix it), and exits 0 only if all pass; `--json` for agents.

## Plan

- Checks: the module is found (and by which rule) and loads; it exports
  `Cli.app`; each definition is implemented (the Layer builds and
  `Http.handler` finds each); the provider and its store open; with `--url`,
  the deployment answers a probe as Shem (a 404 in Shem's words); Node's
  version; shem, effect and the provider packages' versions agree;
  `$SHEM_APP`/`$SHEM_URL` and package.json's `"shem"` field are well formed.
- Reuse the checks Cli.ts already makes; no new semantics.

## Done when

- test/cli.ts runs doctor against a good app and against each broken app it
  already has (cli-app-broken, cli-app-unimplemented, cli-bad, a missing
  module, a dead `--url`), checking each failure names its cause.
- Documented in guides/cli.md.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
