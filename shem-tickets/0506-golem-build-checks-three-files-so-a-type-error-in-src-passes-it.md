---
id: 506
title: "Golem: npm run build type-checks three files, so a type error in src/ passes it and only the setup part's typecheck refuses it"
state: open
kind: bug
area: [provider-golem, tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

`code/shem-golem`'s `npm run build` is `tsc -p tsconfig.build.json`,
whose `include` names three files: `src/wire-bodies.ts`,
`src/deploy-gate.ts` and `src/actor-tag.ts`. The rest of `src/`,
`src/shem-golem.ts` included, is type-checked only by the setup part
of `test.sh` (`tsc -p . --noEmit`, then `tsc -p other --noEmit`), and
the component's own build (rollup) does not check types.

Seen in ticket 489's part 2b (`/Users/john/.tmp/t489d`, 2027-01-01).
`unwrapped` lost a cast on its non-Effect branch. The core build, each
provider's build, the cards, wire-shapes, the mutant checks and every
gate passed. Only the setup part refused it:

```text
src/shem-golem.ts(524,114): error TS2345: Argument of type '() => unknown'
is not assignable to parameter of type 'LazyArg<Effect<unknown, unknown, unknown>>'.
```

So any tree that builds but does not run the setup part ships the type
error: a landing whose rows skip the setup, or a script that only
builds.

## Expected

A type error anywhere in `code/shem-golem/src/` or `other/src/` fails a
row that every landing of a Golem `src/` change runs, not only the
setup part.

## Plan

One of the following, chosen when the ticket is taken:

- `npm run build` type-checks what the typecheck does
  (`tsconfig.json`'s `src/**/*.ts` and `other/src/**/*.ts`), with
  `--noEmit` for the files it does not emit; or
- the typecheck becomes an offline row of its own for any change to
  `code/shem-golem/src/` (AGENTS.md's landing rows), apart from the
  setup part.

In either case, a fail-first check: a type error put in
`src/shem-golem.ts` must fail the row that a `src/` change selects.

## Done when

- The chosen row refuses a type error put in `src/shem-golem.ts`
  (fail-first), and passes on the tree without it.
- AGENTS.md's landing rows, or the Golem README's build section, say
  which row it is.

## Log

- 2027-01-01: filed by the coordinator's ruling, from 2b's setup run
  (`/Users/john/.tmp/t126-logs/t489d/rows/setup.log`).
