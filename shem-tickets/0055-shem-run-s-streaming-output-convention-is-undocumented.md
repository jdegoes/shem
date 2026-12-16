---
id: 55
title: "shem run's streaming output convention is undocumented"
state: closed
kind: docs
area: [docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: []
resolution: fixed
closed_by: bb6e0806
---

## Problem

A streaming method prints its elements as NDJSON, one per line as they arrive,
and ends with a line holding `result` or an error; a reader that stops early (`|
head`) is not an error. The guide mentions only "elements line by line, then the
end", and the usage text says nothing.

## Expected

`--help` and the guide state the convention: element lines, the final line's
shape, and how to tell success from failure in a pipe (with ticket 42, errors on
stderr).

## Plan

Document it with a `jq` example.

## Done when

- The usage text and the guide state it.

## Log

- 2026-12-16: closed by the command-line redesign
  (research/shem-cli-design.md): The streaming convention (elements and result
  on stdout, other ends on stderr, exit 1) is documented in the guide and
  website, with a jq example.
