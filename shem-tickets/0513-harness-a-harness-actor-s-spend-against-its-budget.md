---
id: 513
title: "Harness: a harness actor's spend against its budget, where a reader can see it"
state: open
kind: feature
area: [harness, http]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: [496, 784]
resolution: null
closed_by: null
---

## Problem

The console's Agent tab (ticket 207, C19, guide §4.15) should show a
harness actor's budget bar (`40 812 of 40 000`, rose when spent), and its
Interrupt dialog should name the running prompt's spend so far. The
spend is kept by the `Budget` service, not in the harness's state, so
`inspect` does not show it, and no route serves it.

So the Agent tab says on screen that the spend is not served (ticket
207's degraded state), and the Interrupt dialog names the spend as not
served.

## Expected

- A harness actor's spend and its limit readable without running a turn:
  in its inspected state, or by an inspection route behind the
  `inspection` verifier (decision 496).

## Plan

- Part of #187 (the umbrella). Serves ticket 207's Agent tab.
- Test files are proposed names: `code/shem/test/harness-spend.test.ts`.

## Done when

- The spend and limit are readable as above, tested; the guide and the
  website document it.
- Ticket 207's Agent tab draws the budget bar, and its Interrupt dialog
  names the spend (its `describe("spend")` lands).
