---
id: 383
title: "Core: effect 4.2.3 breaks `shem completion bash` (no `_shem_static`) and the CLI's unknown-flag line"
state: closed
kind: bug
area: [core, tests]
assignee: console-189 (agent)
created: 2026-12-30
updated: 2026-12-30
decisions: [915, 916]
resolution: fixed
closed_by: bc4fdb9e0
---

## Problem

Ticket 189's first step moves `code/shem` to `effect` 4.2.3 and
`@effect/platform-node-shared` 4.2.3 (dev dependency `^4.2.3`; the peer range
stays `^4.0.0`). Shem's `npm test` then fails two files, and only these two. On
a baseline worktree at `647801763` (effect 4.1.2), `node test/run.mjs test cli
cli-completion` passes both. On the bumped worktree the same command fails both,
on two runs. The other failures of the first full run
(`properties/types-requirements:fast`, `properties/options` and
`properties/types-grammar`) came from the worktree not having Cluster's and
Golem's `node_modules` installed. With them installed, all three pass on the
bump (2026-12-30).

1. **`cli-completion`: the bash script calls a function that is not there.**
   With `shem completion bash` sourced, completing `shem ca` writes
   `shem.bash: line 2400: _shem_static: command not found` on stderr.
   `src/shem/cli/completion.ts` (`scriptOf`) asks effect/cli for the static
   script with the descriptor renamed `shem_static`, so that Shem's own `_shem`
   can wrap `_shem_static`. In effect 4.1.2, the bash generator
   (`effect/src/cli/internal/completions/bash.ts`, `generate`) named the root
   function from the descriptor: `generateFunction(descriptor, [], lines,
   helpers)`. In 4.2.3 it names it from the executable name, passing
   `` `_${safeName}` `` where 4.1.2 passed `[]`. The
   static root function is now `_shem`, the name Shem's glue defines for its
   wrapper. The wrapper replaces it, and its `_shem_static "$@"` finds nothing.
   Users' Tab completion in bash is broken, not only the test. zsh and fish were
   not checked separately; the test stops at bash's assertion.
2. **`cli`: the unknown-flag line names the whole word.** `test/cli.ts` ("a word
   that reads as flags: one error") expects `shem: Unrecognized flag: -I in
   command shem call` for the word `-Infinity`. effect/cli 4.2.3 says
   `shem: Unrecognized flag: -Infinity in command shem call`. The new line is
   arguably the better one. The test pins effect/cli's 4.1.2 wording, and the
   guide's text on how a negative number is read should be checked against it.

## Expected

- `shem completion bash`, `zsh` and `fish` work on effect 4.2.3 as on 4.1.2: the
  static completions, then Shem's `@` files and `shem __complete` candidates.
  `test/cli-completion.ts` passes.
- `test/cli.ts` expects what effect 4.2.3 prints, or Shem prints its own line
  for a word that reads as flags, whichever the guide promises.
- Shem's `npm test` and each `npm run properties` suite pass on effect 4.2.3,
  so ticket 189 can land its bump.

## Plan

- Completion: stop relying on the descriptor's name for the root function. One
  way is to generate the static script for the executable `shem_static`, then
  register the completion for `shem` (rewrite the `complete -F _shem_static
  shem_static` line and its zsh and fish counterparts), keeping the
  `###-end-shem-completions-###` markers the glue is inserted before. Check each
  shell's generator in 4.2.3 for the same change.
- CLI line: read what the guide says of a word like `-Infinity` (Shem's guide,
  The command line, Arguments: "a negative number is never a flag") and update
  the test's expectation or Shem's message to match.
- Then rerun ticket 189's step 1 in full: `npm test`, each `npm run properties`
  suite separately, and Cluster's and Cloudflare's `npm test`.

## Done when

- `test/cli-completion.ts` and `test/cli.ts` pass on effect 4.2.3, and Shem's
  full `npm test` and `npm run properties` pass with it.
- Ticket 189's bump commit lands with those results.

## Log

- 2026-12-30: found by ticket 189's step 1, on branch `console-189` (its first
  full `npm test` on the bump). Ticket 189 is stopped at the bump, per its Plan
  ("a bump that breaks Shem stops the ticket with its own bug ticket").
- 2026-12-30: fixed ahead of the bump, on 4.1.2 and 4.2.3 both.
  `completion.ts`'s `staticNamed` finds the static script's root function
  (the shortest it defines) and renames its family to `_shem_static...`
  before the registration, wherever effect/cli named it, and outside
  comments; on a 4.1.2 script it changes nothing. bash and zsh get it; fish's
  glue never called the static functions. `test/cli-completion.ts` adds
  COMP383: in a real bash, `_shem_static` and `_shem` are functions and `shem
  <Tab>` gives the commands; `shem ca` completes in bash, zsh and fish (fish
  skipped, and said, where it is not installed); and the renaming on a
  4.1.2-shaped and a 4.2.3-shaped script. The CLI test's flag line changes
  with the bump itself (189's bump commit), since 4.1.2 prints `-I` and 4.2.3
  the whole word, `-Infinity`, the better line.
- 2026-12-30: the bump's commit moves `test/cli.ts` to 4.2.3's line,
  `Unrecognized flag: -Infinity`, and says in the guide and on the website
  how such a word is read.
