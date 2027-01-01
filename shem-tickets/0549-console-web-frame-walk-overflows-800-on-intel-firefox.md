---
id: 549
title: "Console web: frame.walk's 800 px page is 820 px wide on the Intel Firefox runner"
state: open
kind: bug
area: [console, web, tests, ci]
assignee: a2565
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

On jdegoes/shem, run 53169164258 (7c2c76a) failed
`properties (macos-15-intel)` in its web on Firefox tier, twice:

- `frame.walk.ts:128`: at 800 px, after Escape closes the agent panel
  on the Actors list, `scrollWidth` is 820, over the 800 viewport. The
  1024 case passed.
- `dialog-frame.walk.ts:78`, "local: ... Enter sends once", timed out
  at 180 s.

The Firefox tier took 3927 s on that runner, about 13 times this
machine's. Neither failure has been reproduced here.

The walk's assertion gives only the two widths, so the log does not
say which element is too wide.

## Expected

At every width the walk covers, the page is no wider than the viewport
on every runner, and a failure names the widest element.

## Plan

- `overflowOf(page)` in the walk names the element with the furthest
  right edge (tag, classes, right edge), and frame.walk's width
  assertion reports it. A planted 820 px element must be named. Land
  this first, so the next Intel Firefox failure names its element.
- Test each cause locally, one at a time, recording the numbers here:
  classic scrollbars, slow-runner timing, fonts.
- Fix fail-first once the cause is known, and name the ticket whose
  change brought it in.
- Check whether the dialog walk's timeout is the same cause or plain
  slowness.

## Done when

- The widest element is named by the walk, with its planted check.
- The cause is known and fixed fail-first, or ruled out item by item
  here with an Intel Firefox green run cited.
- The web tiers pass through the runner.

## Log

- 2027-01-01: filed by the console lead. Work so far by a2565, on branch
  `console-firefox-intel-overflow`:
  - At ecc5ed55c, frame.walk and dialog-frame.walk pass in Firefox
    headless with `ui.useOverlayScrollbars: 0` (16/16).
  - A probe found that headless Playwright Firefox draws no scrollbar
    with or without that pref (a 3000 px page at 800 gives innerWidth
    and clientWidth 800). Headed Firefox draws a 15 px one
    (clientWidth 785). So the headless runs did not test the scrollbar
    cause.
  - A 100vw box under a 15 px classic scrollbar gives a scrollWidth of
    800, not 820, so the numbers do not fit a scrollbar either.
  - The console has no CSS transitions or animations, so a closing
    panel cannot be the cause.
  - The widths probe on the 800 path read 800 px at every step, 3 rounds
    each, in 4 modes: headless, headed, and both at background
    priority. The console page never scrolls vertically, so no page
    scrollbar is drawn on it.
- 2027-01-01: the scrollbar cause is ruled out on CI. CI runs Firefox
  headless, and headless Playwright Firefox draws no scrollbar, so the
  20 px there cannot be one (the coordinator's ruling). The prime suspect
  is now fonts, or some other difference in the runner's environment.
- 2027-01-01: the lead's reading of the font setup, not verified. The
  console bundles its faces (`src/web/fonts/`, served at `/fonts/`) with
  `font-display: swap`. The mono face falls back to
  `ui-monospace, monospace` until JetBrains Mono loads. The tables and
  the strip are set in mono, and the column fit measures text with the
  mono `.cellprobe`. `src/web` has no re-fit on font load: there is no
  `document.fonts` listener. On a slow runner, a fit measured in the
  fallback and then drawn in JetBrains Mono after the swap could come
  out wider than the room. The runner's installed fonts matter only as
  that fallback. Plan:
  - Delay `/fonts/` responses in the probe with `page.route` and read the
    800 path. This can be reproduced deterministically with no change to
    the runner.
  - Force the fallback faces the macos-15-intel image has: its software
    list, or one CI step with `system_profiler SPFontsDataType`.
  - If the delayed font reproduces it, the fix is in the product (re-fit
    when the faces load), with the delayed-font walk as its fail-first
    test.
