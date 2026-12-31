---
id: 460
title: "Golem: a live mutant run with SHEM_GOLEM_KEEP_LOG dies at start, its private copy no git checkout"
state: open
kind: test
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: [1034]
resolution: null
closed_by: null
---

## Problem

A Golem server mutant is applied only in a private copy of the package
(ticket 329, `runOnCopy` in `code/shem/test/mutant-run.mjs`), and its
command runs there:
`node scripts/receipt-retention-mutants.mjs <mutant> -- node
scripts/golem-server.mjs --deploy -- <check>`. With
`SHEM_GOLEM_KEEP_LOG` set, as every evidence run sets it,
`golem-server.mjs` judges the value before its server starts (ticket
403, decision 1034). `keep-log.mjs`'s `repoTop` runs
`git -C <scripts> rev-parse --show-toplevel`. The copy is no git
checkout, so the command throws "fatal: not a git repository", and the
run ends before any check prints a line.

Seen in ticket 146's landing rows on 2026-12-31 (`land146-r3.sh`). All
five live mutants (`actor-fn-unwatched`, `worker-beat-dropped`,
`cancel-unawaited`, `cancel-wanted-dropped` and `beat-after-cancel`)
ended so, twice each. Their judges said "HARNESS ERROR, no result line".
The logs are in `/Users/john/.tmp/t127/c146r3/`, for example
`mc-actor-fn-unwatched-2.log`.

## Expected

A live mutant run keeps its server's log, as every evidence run does,
outside both the repository and the copy, and runs its check.

## Plan

- `repoTop` answers for a copy too: the copy's top folder, from
  `runOnCopy` (an environment variable it sets) or the folder holding
  `code/`, with the same refusal of a path inside it.
- A check that runs `golem-server.mjs` with `SHEM_GOLEM_KEEP_LOG` inside
  a copy, offline, before its server would start.

## Done when

- A live mutant run with `SHEM_GOLEM_KEEP_LOG` keeps its log and gives
  its check's verdict, and a value inside the copy is refused.

## Log

- 2026-12-31: filed from ticket 146's landing (the agent). 146's
  mutants ran again without `SHEM_GOLEM_KEEP_LOG`, each judged from its
  own log.
