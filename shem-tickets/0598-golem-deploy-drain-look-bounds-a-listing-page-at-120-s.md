---
id: 598
title: "Golem: the deploy's drain look (inFlight) bounds each page of its agent listing at 120 s, as 544's move did"
state: open
kind: bug
area: [provider-golem]
assignee: agent-a19f
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

`inFlight` in `code/shem-golem/deploy.mjs` is the drain's look. It runs
in a deploy or rollback across Shem's protocol (decision 674). It lists
a component's agents through `workers/find`, 200 a page, and gives each
page `AbortSignal.timeout(120_000)`. That is the same fixed per-page
bound that ticket 544 removed from the move's listing (decision 1405).
Golem's time for a page is its own and grows under load (G54; ticket
504's live run). So a slow page fails the drain the same way a dead
server would, and the bound does not follow the signal: a SIGINT during
a slow page waits up to 120 s.

Found while fixing 544. It was not observed failing: this is an
inference from the code. Until 544 lands, a rollback's call to it was
bounded at 30 s instead, because rollback's REST helper ignored the
signal.

## Expected

The drain's look is judged by progress, as the move's listing is. A page
is given only the caller's stop signal, the deploy's. A page answered
late is listed, and a signal during an unanswered page ends the deploy
at once with 130.

## Plan

- Give `inFlight`'s page the deploy's (and the rollback's) stop signal
  in place of `AbortSignal.timeout(120_000)`. The rollback has no signal
  of its own, so decide what stops its look.
- Fail-first with no clock wait, as 544's DL15 does: a stand-in page
  held while every clock bound is aborted, then answered, in a deploy
  across the protocol; and a signal during a held drain page.
- A mutant that puts the 120 s bound back.

## Done when

- The drain's look has no fixed page bound, with a check and its
  mutant, failing first on main.

## Log

- 2027-01-01: filed by agent-a19f from ticket 544, at the coordinator's
  direction; to be taken after 561.
