---
id: 427
title: "A landing check that fails when a merge deletes a ticket or evidence file or drops a decision"
state: closed
kind: chore
area: [process, tests]
assignee: the console's lead
created: 2026-12-31
updated: 2026-12-31
decisions: [1123]
resolution: fixed
closed_by: null
---

## Problem

Ticket 344's squash (52fccff70) had a46745af9 as its parent but the
tree of its earlier merge with ffbc64c54, so landing it (bc94e6174)
deleted ticket 425's file and its README paragraph, ticket 202's
evidence log and three ticket Log lines that had landed in between.
The landing's checks (tests, conflict markers, markdownlint) all
passed: the tests ran on a tree that was right for the branch, and
nothing compared the merge with main for lost work. It was found by
hand and restored at 290f0236e. Main's other session checks its own
DECISIONS entries at push, but not tickets or evidence.

## Expected

A script, run at every landing, that fails when the merge deletes
recorded work, with a planted case on the landing that did.

## Done when

- `scripts/check-landing.sh <base> <merge>` exits 1, naming each loss,
  when `<merge>` against `<base>` deletes a file under
  `code/shem-tickets/`, deletes an evidence file (a path with an
  `evidence/` folder), or drops a `DECISIONS.md` entry (a `## N.`
  heading, counted, so a doubled number losing one heading fails); 0
  otherwise; 2 on bad arguments. A rename is not a deletion.
- `scripts/check-landing.sh --self-test` passes only when the script
  fails on 52fccff70 over a46745af9, fails on a planted commit whose
  `DECISIONS.md` lacks an entry, and passes on a clean landing
  (c4bdf58a3 over its parent).
- README.md names the script, and the landing steps run it.

## Log

- 2026-12-31: filed and built by the console's lead at the
  coordinator's request (decision 1123). `--self-test` exit 0: on
  52fccff70 over a46745af9 it named
  `code/shem-tickets/0425-a-left-or-lost-function-run-is-run-again-before-it-has-ended.md`
  and
  `code/shem-console/evidence/ticket-202/golem-actor-detail-server-72aeda789.log.gz`
  and exited 1; on the planted commit without decision 1122 it named
  that decision and exited 1; on c4bdf58a3 over its parent it exited 0.
  Run by hand, 13d0d32e9 to bc94e6174 (344's landing) exits 1,
  bc94e6174 to 290f0236e (the restore) exits 0, and an unknown commit
  exits 2.
