---
id: 79
title: "Every shem command's JSON output is documented, with a schema"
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

Agents parse `shem`'s output. Most of it is JSON already, but its shapes are
documented only by example; Golem documents each output type's JSON Schema
(`golem output-schema`; research/shem-cli-landscape.md).

## Expected

Every command has a `--json` form (where its default is not JSON already), the
shapes are stable and documented, and `shem output-schema [command]` prints
their JSON Schemas.

## Plan

- Inventory every command's outputs (answers, receipts, list, describe,
  doctor, serve's start line, errors on stderr) and write Schemas for them in
  Cli.ts; test outputs against them.

## Done when

- test/cli.ts validates each command's output against its schema; documented.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
