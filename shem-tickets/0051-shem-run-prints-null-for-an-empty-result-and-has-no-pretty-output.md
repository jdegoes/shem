---
id: 51
title: "shem run prints null for an empty result, and has no pretty output"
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

A method with no result prints `null`. Output is always compact JSON: right for
pipes, hard to read in a terminal.

## Expected

An empty result prints nothing (exit 0). `--pretty` indents JSON, and output is
pretty by default when stdout is a terminal (compact when piped).

## Plan

Decide whether the terminal default is wanted; streaming elements stay one per
line in any case.

## Done when

- Tests for an empty result, `--pretty`, and piped output.
- The guide notes it.

## Log

- 2026-12-16: closed by the command-line redesign
  (research/shem-cli-design.md): Per ruling D9, a void result still prints
  `null` (as the wire carries it); JSON is indented on a terminal and compact
  in a pipe; CLI7.
