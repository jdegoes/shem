---
id: 415
title: "Console web: the Actors list draws 12 rows and leaves the rest of the viewport blank"
state: open
kind: bug
area: [console-web]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

Over the shop seed (87 actors) at 1440×900, ticket 200's Actors list
says "showing 12 of 87 actors" and draws 12 rows, then empty space
with room for about 18 more. Nothing says how to see the rest: no
scroll, no paging, no "more" row. Found by the coordinator driving
main 580345bbc in Chromium.

## Expected

Either the list's window is sized from the viewport, so its rows fill
the space there is, or the list says how to see the rest (scroll, a
page, or a "more" row), or both. What the guide
(`research/console-interaction-guide.md`) says about the list's window
and paging decides which. Record the choice as a decision if the guide
leaves it open.

## Plan

- Read the guide's Actors list and how ticket 200's model picks its
  window.
- Fix the window or add the cue, in both hosts where the model is
  shared.

## Done when

- A web walk asserts that, with more rows to show than fit, the rows
  fill the viewport (and any cue is present) at 760, 1120, 1440 px.
  The walk fails before the fix.
- The console's `npm test` and `npm run properties` pass, and the
  guide and website match.

## Log

- 2026-12-31: filed from the coordinator's browser drive of ticket 200.
