---
id: 240
title: "Shem: a turn journal on `shem dev` (S1, first step)"
state: open
kind: feature
area: [core, provider-memory, provider-sqlite]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [496, 784]
resolution: null
closed_by: null
---

## Problem

The console's history, scrubber, diffs, retry, rewind, What-if, defects by cause
and export-as-test read a journal of turns Shem does not keep. The map builds it
first on `shem dev` (SQLite, and memory until a reload), on by default, its
format provisional (step 3).

## Expected

- Per turn: the input message (id, kind, sender, handle), the result (`ok` or
  `defect` with its error), the outputs, the snapshot after (whole or an
  invertible diff), the Schema fingerprint and revision, the invocation's key
  and its times.

## Plan

- Part of #187 (the umbrella).
- Map items: S1 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on memory and SQLite: the entry is written in the turn's
  transaction, replay reproduces the snapshot, a defect records its error.
- The Shem guide and the website document it, with its route, CLI and MCP tool.
