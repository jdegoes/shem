---
id: 260
title: "Shem: a Schema annotation for derived values (for Edit and bulk patch)"
state: blocked
kind: feature
area: [core]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Edit shows derived values beside a field (`sum(lines) = 61.00`) and bulk patch
can set a path to its derived value; Shem has no annotation that declares one.

## Expected

- **An annotation** on a state Schema field naming its derivation, a function
  of the state (for example `sum(lines)` for a total), served with S7 (#248) and
  evaluated by the console beside the field and for bulk patch's "set to the
  derived value".
- **Checked:** the served derivation evaluates as the annotated function does;
  an annotation naming an unknown path is refused when the definition is built.
- An S-number added to the map.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Step 7 of the map's "Order to build" (Edit and bulk patch); after #248.
- Unblocks (needed by, or a gain for): #212, and on the terminal #356.
- Depends on: #248 (serve an implementation's state Schema).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/derived-annotation.ts`): the served derivation
  evaluates as the annotation says; an unknown path is refused at build.
- **Integration:** `code/shem/test/cli-state-schema.ts` (#248's) gains a
  "derived values" section: a real `shem dev` SQLite app serves the annotation
  with S7; the providers' S7 tests from #248 gain the same section.
- **Property** (`code/shem/test/properties/derived-annotation.ts`): generated
  states: evaluating the served derivation equals the annotated function, with
  coverage over derivation kinds.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("derived values (#260)")` block in #212's
  `code/shem-console/test/system/web/edit-state.walk.ts` (Playwright over `shem
  console --web`) and in #356's
  `code/shem-console/test/system/tui/edit.frames.ts` (Bun under a pty), landing
  with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
