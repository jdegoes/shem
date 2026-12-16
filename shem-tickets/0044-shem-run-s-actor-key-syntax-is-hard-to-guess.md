---
id: 44
title: "shem run's actor key syntax is hard to guess"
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

An actor is named by its key in the HTTP path's encoding: `arg:{"start":0}`, or
`arg:` for a singleton. Few users will guess it, and leaving out `arg:` gives
`no such actor`, which points at the wrong thing.

## Expected

The key argument takes the constructor argument as plain JSON (`'{"start":0}'`),
and `-` (or a dedicated form) for a singleton; `arg:` stays accepted as an
escape hatch. A malformed key's error shows the expected form.

## Plan

Decide the singleton spelling and whether ids from `Actor.create` (fresh UUIDs)
are passed the same way; map to `keySegment` in `Cli.run`.

## Done when

- Tests for plain JSON, a singleton, `arg:` and a malformed key.
- The guide's examples use the new form.

## Log

- 2026-12-16: closed by the command-line redesign
  (research/shem-cli-design.md): Keys are JSON (the constructor's argument),
  `null`, or `arg:`/`create:` as printed; a bare word is refused with its
  quoted spelling; CLI3.
