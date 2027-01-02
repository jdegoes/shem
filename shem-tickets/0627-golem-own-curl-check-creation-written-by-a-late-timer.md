---
id: 627
title: "Golem: own-curl-check's own-creation writes its creation from a 300 ms timer and judges as if it came then; under load it came late"
state: open
kind: bug
area: [provider-golem, tests]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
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
