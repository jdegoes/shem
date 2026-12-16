---
id: 45
title: "shem run's errors blame the wrong thing and list nothing"
state: closed
kind: bug
area: [core, http, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: []
resolution: fixed
closed_by: bb6e0806
---

## Problem

An unknown actor reports `no such actor method`; an unknown method does not name
the actor's methods; a bad argument says only `the argument does not match the
method's Schema`, without saying which field or why.

## Expected

Each error names what was wrong and what exists: `no actor "nosuch"; this
application has: counter`, `counter has no method "nosuch"; it has: next, add`,
and for a bad argument the Schema error's path and message (`by: expected a
number, got "x"`).

## Plan

Improve the messages where `Http.handler` produces them (HTTP callers benefit
too) or in `Cli.run` from the application's definitions; keep the HTTP status
codes.

## Done when

- Tests for each message.
- The guide shows one.

## Log

- 2026-12-16: closed by the command-line redesign
  (research/shem-cli-design.md): Every router names the wrong part (`no
  actor`, `has no method`, `no function`) with Standard Schema `issues`, and
  the CLI adds a hint line; CLI5.
