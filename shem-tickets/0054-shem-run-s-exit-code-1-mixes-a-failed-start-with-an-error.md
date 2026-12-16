---
id: 54
title: "shem run's exit code 1 mixes a failed start with an error"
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

Exit code 1 means a method's error, an interruption, or an application that did
not start (its Layer failed). A script cannot tell a broken deployment from a
typed failure.

## Expected

A distinct code for an application that did not start (for example 3), or a
documented reason it shares 1.

## Plan

Decide, then update `Cli.run` and the usage text.

## Done when

- Tests for each code.
- The guide's exit-code list is complete.

## Log

- 2026-12-16: closed by the command-line redesign
  (research/shem-cli-design.md): Exit codes are 0 done, 1 failed, 2 usage, 3
  no application answered (did not start, unreachable, not Shem), 4 not
  authorized; CLI9 and CLI11.
