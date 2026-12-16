---
id: 48
title: "shem run needs the module path on every call"
state: open
kind: feature
area: [core, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: []
resolution: null
closed_by: null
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
