---
id: 50
title: "shem run covers only a method call of the HTTP surface"
state: closed
kind: feature
area: [core, http, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: []
resolution: fixed
closed_by: bb6e0806
---

## Problem

Over HTTP an application also creates an actor with a fresh id (`Actor.create`,
`POST /<actor>`), calls asynchronously (`Prefer: respond-async`, answering with
a receipt) and reads receipts. `shem run` does none of these. (Calling a
function is ticket 39.)

## Expected

Flags first, until subcommands are designed: `--new` creates an actor with a
fresh id and prints it; `--async` answers with a receipt; a way to read a
receipt's outcome.

## Plan

Map each to its HTTP request in `Cli.run`; keep output and exit codes consistent
with a plain call.

## Done when

- Tests for each flag.
- The guide documents them.

## Log

- 2026-12-16: closed by the command-line redesign
  (research/shem-cli-design.md): `create`, `trigger` (`--at`), `submit` and
  `attach` cover the rest of the HTTP surface; CLI8 and CLI11.
