---
id: 50
title: "shem run covers only a method call of the HTTP surface"
state: open
kind: feature
area: [core, http, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: []
resolution: null
closed_by: null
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
