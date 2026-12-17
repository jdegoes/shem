---
id: 64
title: "shem completion prints shell completions"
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

The redesign turned off effect/cli's built-in completions with its other
built-ins (Cli.ts, `config`).

## Expected

`shem completion bash|zsh|fish` prints a completion script, as effect/cli
generates, ideally completing actor names, methods and `fn/` names from the
module.

## Plan

- Re-enable effect/cli's completions flag or add the subcommand; dynamic
  completion of targets if effect/cli allows it, else static.

## Done when

- A test checks each shell's script is produced; documented in guides/cli.md.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
