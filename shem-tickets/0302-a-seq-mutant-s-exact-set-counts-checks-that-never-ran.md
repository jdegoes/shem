---
id: 302
title: "A seq target's exact set counts the checks that never ran as failing"
state: open
kind: test
area: [core, tests]
assignee: unassigned
created: 2026-12-28
updated: 2026-12-28
decisions: [851]
resolution: null
closed_by: null
---

## Problem

`test/mutant-run.mjs` records a mutant's set of failing checks as the
control's `ok` lines less the mutant run's (`failedSet`). A `seq` file
stops at its first failure, so every check after the one a mutant
breaks never runs, and its absence from the run's `ok` lines counts it
as failing. At ticket 300's landing (2026-12-28, run `t300-land1`, its
record in `/Users/john/.tmp/t126-logs/t300-land1/record.log`), the
mutant `gate-opened-first` broke only RESTART2 of `cli-restart.ts`, and
its recorded set held 11 checks: RESTART2 and RESTART3 to RESTART12,
none of which ran. An exact set is meant to name what a mutant breaks;
this one also names what the file never reached.

## Expected

A check a `seq` file never reached, an earlier one having failed, is
reported "not run", apart from a failure. The runner leaves not-run
checks out of the recorded set, so a mutant's exact set names only the
checks it made fail. A set that would then be empty is a failure of
the gate (a mutant caught by nothing it can name), not a pass.

## Plan

- In `test/mutant-run.mjs`, tell a `seq` file's checks past its first
  `not ok` apart (not run) from checks that failed, from the run's own
  output; record the set without them; print the not-run checks on the
  verdict's line.
- Hold an empty set: the runner fails a mutant whose recorded set has
  no check in it.
- Rewrite the exact sets on record that hold not-run checks (300's and
  299's, landed with the sets the runner recorded, the coordinator's
  ruling), each from a real run in the lock.

## Done when

- A `seq` batch's recorded set holds only checks that ran and failed,
  with a check (a toy `seq` file whose mutant breaks its second check
  of five) and mutants of the runner that count not-run checks as
  failing, and that accept an empty set, each failing it in its own
  words.

## Log

- 2026-12-28: filed (the coordinator's ruling, decision 851; found at
  ticket 300's landing run `t300-land1`). Not for 300's or 299's
  landing: they land with the sets as the runner records them today.
