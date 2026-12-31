---
id: 400
title: "Core: `shem console` with $SHEM_CONSOLE naming a missing folder does not say which folder"
state: closed
kind: bug
area: [core]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-30
updated: 2026-12-31
decisions: []
resolution: fixed
closed_by: null
---

## Problem

`shem console` finds the shem-console package at `$SHEM_CONSOLE` first
(`code/shem/src/shem/cli/console.ts`, `consolePackage`). Given a folder
that does not exist, it takes no other place: `consolePackage` answers
undefined, and the command fails with "shem-console is not installed:
npm install shem-console (or give its folder in $SHEM_CONSOLE)". That
was checked on 2026-12-30 against core's build at ticket 327's verdict:
with `SHEM_CONSOLE=/Users/john/.tmp/verdict-guard/no-shem-console` it
answers undefined; without it, the checkout's `code/shem-console`.

So it fails loudly, with no fallback. But the words do not name the
folder it was given, so a user (or a verdict's guard, which sets
`SHEM_CONSOLE` to a folder that does not exist so that a console spawned
during a verdict fails) cannot tell a wrong `$SHEM_CONSOLE` from a
missing install.

## Expected

With `$SHEM_CONSOLE` set and its folder holding no `package.json`, the
command fails naming it: "$SHEM_CONSOLE names `<folder>`, which holds no
shem-console package".

## Plan

1. `consolePackage` tells "given, missing" from "not found", and the
   command's mistake names the folder for the first.
2. A core CLI test for both words.

## Done when

- Core's CLI test passes for both cases, and the guide's `shem console`
  text says what `$SHEM_CONSOLE` set to a missing folder does.
- Landed with its own full run (a core `src` change).

## Log

- 2026-12-30: filed with ticket 327's landing, from the check of the
  verdict guard (the coordinator): no fallback, so the guard holds; only
  the words lack the folder. Ranked after tickets 384 and 390.
- 2026-12-31: fixed on branch t400 (agent ae3e45; moved from a823's
  chain by the coordinator). `consoleMissing` in `cli/console.ts` gives
  the command's mistake: with `$SHEM_CONSOLE` set, `$SHEM_CONSOLE names
  "<folder>", which holds no shem-console package (no
  "<folder>/package.json")`, the folder resolved; unset or empty, the
  install words as before. `consolePackage` is unchanged: no fallback.
  `test/cli-console.ts` runs `bin/shem.mjs console` with a missing and
  an empty folder (exit 2, those words, no install words) and checks
  the unset and empty cases directly (in a checkout the sibling
  `code/shem-console` is found, so the command would start it). It
  fails on the old words. Through the runner: 2 ok. The guide and the
  website's CLI page say what a folder with no package does. Closed by
  its landing, with core's npm test and its full run.
