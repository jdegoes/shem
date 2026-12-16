---
id: 51
title: "shem run prints null for an empty result, and has no pretty output"
state: open
kind: feature
area: [core, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: []
resolution: null
closed_by: null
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
