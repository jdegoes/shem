---
id: 627
title: "Golem: own-curl-check's own-creation writes its creation from a 300 ms timer and judges as if it came then; under load it came late"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-02
updated: 2027-01-02
decisions: [1416]
resolution: "fixed: own-curl-check's creation record is written on the request's arrival, and own-creation is judged by when it was written; creations-check's said waits with no count"
closed_by: agent-aaa7914e7a311b36e
---

## Problem

Tickets 578 and 579's take6 held in its setup part, before the suite
lock, with one failure:

> not ok - own-curl-check: own-creation: exit 28 after 2418 ms, ""

`own-curl-check` checks `scripts/own-curl.mjs`, which cuts a curl once
its bound has passed net of its request's own creations. Its case
`own-creation` asks for an answer 3 s in with a 2 s bound. It writes a
router creation record for the request's own path (300 ms to 2,300 ms)
from a `setTimeout` of 300 ms, then expects the answer to be taken, the
creation having extended the bound. The case assumes the record was
written at 300 ms. Under load it was not (the one-minute load average
was 181 a few minutes later): `own-curl` saw no creation of its own by
its 2 s bound and cut the curl at 2,418 ms, as its rule says. The code
kept its rule, and it is the check that fails.

This is ticket 618's flaw, a feed assumed to write on time, in a form
618's grep missed: a feed written by a `setTimeout`, not a
`setInterval`.

A grep of the setup part's scripts for a `setTimeout` that writes a
record found one more of the same class: `creations-check`'s `said`
case waits for `sayOwnCreations`'s line for at most 100 looks of 100 ms.
That is a fixed wall bound on a wait, which under load can fail
although the code is right. The other hits (`router-post-check`'s cut
stream, `deploy-lib`'s log reset) feed nothing a verdict is judged
from.

The code is the same on main.

## Plan

In the shape of ticket 618 (decision 1416): each case is judged by its
feed's progress, with no retry and no count.

- `own-curl-check`'s `own-creation` and `others-creation`: note when
  the creation record was written. A cut fails `own-creation` only if
  the record was written early enough that `own-curl` had to have read
  it before its bound. A later write was the feed's stall: the case goes
  on with its next run, said, and a feed that never writes is stopped as
  hung by the silence guard.
- `creations-check`'s `said`: wait for the line with no count. A
  `sayOwnCreations` that never says it is stopped as hung.
- A mutant for each fixed block that the judgement must still catch.

## Evidence

- `code/shem-golem/evidence/ticket-627/t578-take6-setup.out.gz`: the
  setup part's output from take6.

## Log

- 2027-01-02: filed by agent-aaa7914e7a311b36e, from tickets 578 and
  579's take6, which held in setup (no take run, no sets).
- 2027-01-02: fixed in decision 1416's shape, with no retry and no
  count.
  - `own-curl-check`: the creation record is fed by the request's own
    progress. The test server writes it when the curl's request
    arrives, as a creation from then until 10 s on, past the answer, so
    a late answer timer stays covered. own-curl follows the log before
    its curl can send, so the record always comes after its watch
    began. A cut fails `own-creation` only if the record was written
    within the bound from the run's start, so own-curl had read it
    before its bound could pass. A later write was the feed's stall:
    the case goes on with its next run, said, with no count.
    `others-creation` asks on a path of its own, so each run's feed is
    its own.
  - `creations-check`'s `said` waits for its line with no count, and
    says what it waits for, so a line that never comes is stopped as
    hung and named.
  - Mutants: `own-curl-check`'s `wall` (a plain timer, the fixed
    block's own) caught on own-creation, with its creation written 75
    ms in; `exit-curls` and `no-kill` caught. `creations-check`'s 14,
    `say-any` among them, caught. A mutant that never says would only
    hang, which the silence guard judges, so none was added for
    `said`.
  - Rows: both checks with `--mutants`, core's exit-output and
    conflict gates with `--mutants`, Golem's gen-try gate, markdownlint
    and check-landing.
