---
id: 411
title: "Console web: the planted dead-control walk found nothing on WebKit, macos-15-intel"
state: open
kind: bug
area: [console-web, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

Console run 52896068388 on jdegoes/shem (commit d55e5fd, ticket 275
on main) failed `npm run properties` on macos-15-intel, in the "web on
WebKit" tier. The other three runners passed, and so did the next run
on macos-15-intel (52897093164, 4598ddc). The failing test was
`test/system/web/walk.walk.ts`, "the walk helper > a planted dead
control fails the walk":

```text
AssertionError: expected '' to match /dead controls: button "Retry everything"/
  assert.match(await failureOf(plant, ["j"]) ?? "", /dead controls: …
```

The walk reported no failure on a page planted with a dead control. So
either the walk ran before the planted control existed, or its check
for a control's effect read the page too early or too late. That is a
race in the walk or the page, and the walk helper that every web walk
relies on can then pass a broken page.

## Expected

The walk helper finds a planted dead control every time, on every
browser, under load.

## Plan

- Reproduce it locally under the load that triggered it: WebKit, CPU
  throttling (CDP where the browser has it, or `nice -n 19` with a
  second run beside it), and the walk repeated in a loop until it
  misses.
- Fix the race in the walk helper or the planted page, waiting on the
  page's real state. Add no retries and lengthen no timeouts.

## Done when

- The miss reproduces locally, recorded in the Log with its command.
  After the fix it does not, over the same number of repeats.
- The console's `npm test` and `npm run properties` pass, and so does
  a Console CI run on all four runners.
