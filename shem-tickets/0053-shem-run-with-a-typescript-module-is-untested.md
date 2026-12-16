---
id: 53
title: "shem run with a TypeScript module is untested"
state: closed
kind: test
area: [core, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: []
resolution: fixed
closed_by: bb6e0806
---

## Problem

Every example runs a built module (`./dist/app.js`). Node 24 strips TypeScript
types on import, so `shem run ./app.ts` may work, but it is untested and
undocumented.

## Expected

Either `shem run ./app.ts` works and is documented (removing a build step from
every example), or the guide says why a built module is needed.

## Plan

Test a `.ts` application module (with `.js` import specifiers, as Shem's sources
use) under Node 24.

## Done when

- A test runs a `.ts` module, or the guide states the limitation.
- The guide's examples match.

## Log

- 2026-12-16: closed by the command-line redesign
  (research/shem-cli-design.md): A `.ts` module runs under Node's type
  stripping if its relative imports name `.ts` files; tested (CLI13) and the
  limit documented.
