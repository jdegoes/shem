---
id: 46
title: "shem run cannot list an application's actors and methods"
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

Nothing lists an application's actors, their methods or what each method takes
and gives; to call anything, a user reads the source.

## Expected

`shem run <module>` (no actor) lists the actors; `shem run <module> <actor>`
lists its methods with their argument and result Schemas, briefly. (Later
possibly a `list` or `describe` subcommand; this ticket does not decide
subcommands.)

## Plan

Render each definition's methods and Schemas from `Cli.app`'s definitions; keep
the format short and stable enough for agents to read.

## Done when

- Tests for both listings.
- The guide shows them.

## Log

- 2026-12-16: closed by the command-line redesign
  (research/shem-cli-design.md): `shem list [actor] [--json]` lists actors,
  keys, methods and function signatures (JSON Schemas with --json); CLI10.
