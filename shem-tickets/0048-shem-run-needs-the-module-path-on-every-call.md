---
id: 48
title: "shem run needs the module path on every call"
state: closed
kind: feature
area: [core, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: []
resolution: fixed
closed_by: bb6e0806
---

## Problem

Every call repeats the application module's path: five positional arguments, the
first the same each time.

## Expected

The module defaults from `SHEM_APP`, or a `shem` field in `package.json`; `--app
<module>` overrides both, so a call is `shem run counter '{"start":0}' next`.

## Plan

Decide the lookup order and how a positional module stays accepted (or not)
during the change; update `Cli.main` and its usage text.

## Done when

- Tests for each source and the override.
- The guide documents the lookup.

## Log

- 2026-12-16: closed by the command-line redesign
  (research/shem-cli-design.md): The module comes from `--app`, `$SHEM_APP` or
  the nearest package.json's `"shem": {"app"}`; CLI9.
