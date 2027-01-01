---
id: 484
title: "check-landing: fail a landing whose tree has two ticket files with one number"
state: closed
kind: chore
area: [tooling, tickets]
assignee: console lead
created: 2027-01-01
updated: 2027-01-01
decisions: [1202]
resolution: fixed
closed_by: console lead
---

## Problem

Two ticket files on main share a number for the second time. Ticket 443
did first, and became 444. Then the console lead's
`0467-console-dialog-frame-stale-age-assumes-a-fast-runner.md` landed
in 60bbe392b, after main-18's
`0467-golem-latency-part-calls-end-interrupted-on-a-shared-server.md`
had landed in 9849cd192. Each side took the next free number on its
own branch. Decision 917 says a number is reserved only by its file on
main, but nothing checked it at push time, and the two names differ,
so git merged them without a conflict.

## Expected

`scripts/check-landing.sh <base> <merge>`, which both sessions run
before every push to main, fails (exit 1) when `<merge>`'s
`code/shem-tickets/` holds two files with one `NNNN-` prefix. It names
the number and both files. Its `--self-test` plants such a pair and
fails unless the check catches it. The script's arguments and exit
codes do not change.

## Done when

- The check is in `check-landing.sh`, beside its other checks, with its
  header comment.
- `--self-test` plants a second ticket 425 on c4bdf58a3 and requires
  exit 1 for it. Main's script passes the same planted commit (fail
  first).
- The console's 467 is renumbered (ticket 483), so main passes the
  check.
- README's line on `check-landing.sh` names the new check. Decision
  1202 records it. main-18 is told the commit, since the script's
  interface is shared.

## Log

- 2027-01-01: filed and fixed by the console lead, at the coordinator's
  request, with main-18 agreeing on check-landing as the place
  (AGENTS.md rules out new push-time checkers).
  - **Fail first.** The planted commit 7c42feeb7 (c4bdf58a3 plus
    `0425-a-second-ticket-with-the-same-number.md`) passes main's
    script: "check-landing: ok", exit 0. With the check it fails:
    "two ticket files are numbered 0425: …", exit 1.
  - **Main today.** The new script on main (`origin/main^` to
    `origin/main`) fails, naming the 467 pair, exit 1. On this branch,
    with 467 renamed to 483, it passes.
  - **Self-test.** `bash scripts/check-landing.sh --self-test` exits 0:
    the bad landing, the planted drop and the planted twin fail, and
    the good landing passes.
  - Closed.
