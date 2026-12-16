---
id: 39
title: shem run cannot call a function
state: closed
kind: feature
area: [core, http, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: []
resolution: fixed
closed_by: bb6e0806
---

## Problem

`shem run` invokes only an actor's method. `Cli.app(definitions, layer)`
takes actor definitions only, and the command's arguments are always
`<actor> <key> <method> [argument]`. Shem has two primitives, and the
other one, a function, cannot be called from the shell, though
`Http.handler`, which `shem run` builds on, already serves functions at
`POST /fn/<name>`.

## Expected

`Cli.app` accepts function definitions beside actor definitions (as
`Http.handler` does), requiring their implementations in its Layer, and
`shem run` calls a function by name with an optional JSON argument,
printing its result (or its elements, for a streaming function) with the
same exit codes as for a method.

## Plan

- Settle the syntax. Positional arity alone is fragile (an actor may be
  named like a function; tests already define an actor named `fn`), so
  prefer an explicit form, for example `shem run <module> fn:<name>
  [argument]`, or a separate verb if the review of `run` in the same
  task proposes one.
- Extend `Cli.app`'s types (`Fn` definitions, `FnAvailableOf` in its
  Layer) and `Cli.run` (route to `/fn/<name>`).
- Tests: a plain, a failing and a streaming function, a missing
  implementation (does not compile), and an unknown name (exit 2).

## Done when

- `shem run` calls a function on the memory provider, in tests.
- The guide's "The command line" and the website's page document it,
  with an example.

## Log

- 2026-12-16: closed by the command-line redesign
  (research/shem-cli-design.md): `shem call fn/<name>` calls a function
  (plain, failing, streaming), tested in test/cli.ts CLI6.
