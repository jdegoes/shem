---
id: 628
title: "Golem: a sweep of every setup and live check for a judgement that assumes a timer fired on time"
state: open
kind: bug
area: [provider-golem, tests]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-02
updated: 2027-01-02
decisions: [1426]
resolution: null
closed_by: null
---

## Problem

Four tickets have hit one flaw under load today: 607, 618's three
checks and 627. In each, a check judged as if a timer had fired when it
was meant to. Under load the timer fired late, and the check failed
although the code kept its rule. 618's sweep looked for feeds written at
fixed intervals. It missed 627's, a record written once from a
`setTimeout`.

## Plan

Sweep once more, wider. Cover every script that the Golem package's
`test.sh` runs in its setup part and its live parts, and the modules
they import. Look at every `setTimeout`, `setInterval` and `sleep`,
and at test.sh's own `sleep`s, for a judgement that assumes the timer
fired on time:

- a record, answer or event written from a timer, judged as if written
  when it was due;
- a deadline or an elapsed time measured from when a timer was meant to
  fire, not from the event's own write;
- an order assumed from two timers.

Each one found either judges from the event's own write, as in
decisions 1416 and 627's fix, or is listed here with why it is safe
(for example: a poll loop that only paces its looks, a guard that only
stops a hang, a bound on the code under test that is its own contract).
A mutant is added for each fix where one is cheap.

## Evidence

- `code/shem-golem/evidence/ticket-628/census.txt`: every timer site
  the sweep found, classed, with its reason. `brief.md.txt` beside it
  is the brief the classifying agents followed.

## Log

- 2027-01-02: filed by agent-aaa7914e7a311b36e at the coordinator's
  word, after ticket 627.
- 2027-01-02 (the census): 325 sites in the 190 files `test.sh`
  runs and their imports. 320 came from a grep of setTimeout,
  setInterval, Effect.sleep and the sleep and wait helpers; 3 are
  mid-call's `after` sites, which the grep missed; 2 more were found
  beside their sites by the agents. `test.sh` has no shell `sleep`.
  Four read-only agents classed the grep's sites and I classed
  mid-call's: 127 PACE, 38 DEF, 30 GUARD, 18 FAKE, 15 CONTRACT, and 97
  SUSPECT, about a third of those marked unsure. All but a handful of
  the suspects are in live checks.
  The coordinator ruled that the setup checks, which stop every take
  before the lock, are fixed now (part a). A live check gets a part
  only if it has a failure seen under load, in today's evidence or a
  ticket, and that part's commit names the failure. Any other suspect
  stays listed in the census with its reason, and becomes its own small
  ticket when it first fails. Wall bounds on Golem's own pace, which
  assume nothing about a timer (494's class), go to a follow-up ticket.
- 2027-01-02 (part a, the setup checks):
  - `own-curl-check` (627's file): `answers` was answered from a
    300 ms timer against a 2 s bound. It is now answered on arrival.
    `cut` had `ms < 3000` from before the node start and is now judged
    by its exit. `own-creation`'s 3 s answer against the `wall`
    mutant's 2 s cut was a race of two timers 1 s apart; it is now
    answered 8 s in, under a creation of 20 s. `others-creation`'s 2 s
    cut raced a 3 s answer; its request is now never answered. The hang
    guard is 60 s, not 10 s from the spawn. Its mutants `wall`,
    `exit-curls` and `no-kill` are caught.
  - `bounded-quiet-check`: `quiet-stalled` asserted `ms < 6000` from
    before two node starts, and it and `total-moving` needed bounded's
    2 s cut to beat the command's own 6 s end. Both now run a command
    that never ends by itself and are judged by the cut's exit and line,
    with a 30 s hang guard. New mutant `quiet-never` (a `--quiet` that
    cuts nothing), caught by `quiet-stalled`; `quiet-total` is caught.
  - `run-agents-check`: `page-progress` ran pages answered from 3 s
    timers under a 6 s deadline for silence. It now runs 13 pages, 12
    of them 3 s apart, under a 30 s deadline, and is judged from the
    fake's own writes: a cut while a real gap between them reached the
    deadline goes on with its next run, with no count. Its four mutants
    are caught.
  - `listing-bound-check`: the `bound-back` mutant's 5 s abort raced
    the fake's 6 s answer. The answer now comes 20 s in.
  - Listed as safe: `creations-check`'s 300 ms sleep in `said`. The
    50 ms poll of `sayOwnCreations` is armed before the 300 ms timer in
    the same process, and Node fires timers in due order, so the poll
    has run by the time the check judges. The setup part's other timer
    sites are PACE, GUARD, DEF, FAKE or CONTRACT in the census.
