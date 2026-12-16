---
id: 42
title: "shem run writes errors to stdout"
state: closed
kind: bug
area: [core, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: []
resolution: fixed
closed_by: bb6e0806
---

## Problem

A method's error, and the errors for an unknown actor, method or undecodable
argument, are printed to stdout (`{"error":"nope"}` still shows with
`2>/dev/null`). A script that pipes the result cannot separate a result from an
error without checking the exit code first.

## Expected

Results (and a streaming method's elements) go to stdout; every error goes to
stderr. Exit codes are unchanged. A streaming method's final error line goes to
stderr too.

## Plan

Route `write` by outcome in `Cli.run` (a second writer for errors); update
`bin/shem.mjs`.

## Done when

- Tests check stdout and stderr separately for a result, a typed error, each
  usage mistake and a streaming method ending in an error.
- The guide says where each goes.

## Log

- 2026-12-16: closed by the command-line redesign
  (research/shem-cli-design.md): Results go to stdout; errors, interruptions,
  defects and `shem:` messages to stderr; CLI2.
