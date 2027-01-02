---
id: 549
title: "Console web: frame.walk's 800 px page is 820 px wide on the Intel Firefox runner"
state: open
kind: bug
area: [console, web, tests, ci]
assignee: a2565
created: 2027-01-01
updated: 2027-01-02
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
- The cause is known: the lost events stream and the header it
  widened. Its fixes are tickets 559 (the stream) and 560 (the header),
  each fail-first on its own; this ticket closes once both land and the
  800 px case passes on Intel Firefox in CI. The walks run through
  `shem dev`, whose front relay has the same Node timeouts (ticket
  564), so that case may stay at risk until 564 lands as well; that is
  564's to close, not a reason to hold this one.
- The web tiers pass through the runner.
- The first CI run after the state() cost commit lands has Intel
  Firefox's dialog-frame well under its 180 s limit: under 90 s.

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
- 2027-01-01: `overflowOf(page)` in `test/system/web/walk.ts` names the
  element whose right edge runs furthest (the deepest among equals), by
  tag, classes and right edge; `frame.walk.ts`'s width check prints it.
  `$SHEM_CONSOLE_HEADED=1` launches a headed browser. Checked by a
  planted case in `walk.walk.ts`: an 820 px `div.planted-wide` at 800
  makes scrollWidth pass 800 and is the element named (7/7 on Chromium
  and on Firefox). Kept apart from the fix, so CI names the element.
- 2027-01-01: the widths probe's modes set no `firefoxUserPrefs`: only
  `headless` (and `taskpolicy -b` for the background ones). By the
  scrollbar probe (a 3000 px page at 800), headless reads a scrollbar
  of 0 with or without `ui.useOverlayScrollbars: 0`, and headed 15. So
  only the headed modes could have tested the scrollbar cause, and the
  console page draws none anyway (clientWidth 800 there).
- 2027-01-01: the scrollbar's width on a 3000 px page at 800, each mode
  without and with `ui.useOverlayScrollbars: 0`: headless 0 and 0,
  headed 15 and 15, background headless 0 and 0, background headed 15
  and 15. The pref changes nothing.
- 2027-01-01: part 1 lands `overflowOf`, its planted check, the headed
  switch and the scrollbar readings; the cause is not found yet.
  `--changed origin/main` exit 0 (integration, web, parity), then
  `--properties --changed origin/main` exit 0 (web timing, Firefox,
  WebKit, integration full, web on Cluster). The ticket stays open
  until the delayed-font probe reproduces the overflow and its fix
  lands fail-first, or the next Intel Firefox failure names its element
  and that is fixed.
- 2027-01-01: new CI evidence, from the lead. Run 53176609175 (Shem
  938d2ec), `properties (macos-15-intel)`, job 164677588853, failed in
  web on Firefox after 4044 s:
  - `dialog-frame.walk.ts:78`, "local: ... Enter sends once", timed out
    at 180 s, the same test as on 7c2c76a;
  - `reach.walk.ts`, "Actors, then an actor by Enter, back by Escape,
    Events and one type's actors by the palette", timed out at 120 s;
  - there was no 820 px overflow this time: frame.walk passed, in
    1019 s.
  The slowest files were actors-list (1057 s), frame (1019 s), shop
  (866 s) and connect (803 s); each takes tens of seconds here. So the
  whole Firefox tier is roughly 10 to 20 times slower on Intel, and two
  keyboard walks time out in both Intel runs. This is a second symptom
  beside the overflow, recorded here and not fixed in part 1. It is to
  be checked after the font probe: does dialog-frame's local case spend
  its 180 s in one wait, or across every step? Ticket 548's bounded
  waits, once landed, name the step.
- 2027-01-01: the delayed-font probe, on main b2262f346 (scratch patches
  to `walk.ts`, not committed: `/fonts/` held back through
  `context.route`, and each key timed). Late fonts are ruled out for
  the overflow:
  - The 800 path (1280, narrow, agent open and closed, fonts ready,
    and 500 ms after), with fonts held 0, 2, 6 and 12 s, in Firefox and
    in Chromium: scrollWidth 800 at every 800 reading (1280 at 1280),
    before and after the faces loaded.
  - dialog-frame's "local: ... Enter sends once", in Firefox: 32 s with
    fonts not held, 31 s with them held 6 s, and 128 s with them held
    6 s under `taskpolicy -b` (background priority). It passed each
    time.
  - Its 23 keys, in ms (key, settle, the after-key check `state()`,
    axe): not held 81, 2879, 16478, 709; held 6 s 89, 2889, 16076,
    634; at background priority 372, 11159, 77647, 2133. The time is
    spread over every key, about 700 ms each in the after-key check, not
    one wait. At background priority it takes 128 s of the case's 180 s.
  - `overflowOf` named `footer.statusbar` at every reading. The status
    bar clips its own overflow (`overflow: hidden`), so nothing in it
    adds to the page's scrollWidth. That is a flaw: on CI it could name
    a clipped element and miss the one widening the page. Part 2 fixes
    it first.
- 2027-01-01: part 2's first commit. `overflowOf` skips any element
  inside a box that clips it (overflow other than visible, below the
  root), and names only an element whose right edge passes the
  viewport, else "none past the viewport". Fail-first on the old
  helper: "expected 'div.planted-clipped right 900' to match
  /^div\.planted-wide right 820/", and the clean page at 800 not
  reading "none past the viewport". After: `walk.walk.ts` 8/8 on
  Chromium and on Firefox. Unverified: an absolutely positioned
  element escapes a clipping ancestor that is not positioned, and this
  skips it all the same.
- 2027-01-01: `overflowOf` follows each element's containing block. A
  box clips what lies in its flow; an absolutely positioned element
  only where the clipping box is its containing block (the nearest
  positioned ancestor, or one with a transform, filter or contain) or
  holds it; a fixed one only under a transform, filter or contain. It
  matters here: the agent panel's overlay is `position: absolute`.
  Fail-first on the helper before it: "and is named: expected 'none past
  the viewport' to match /^div\.planted-abs right 900/" (a 900 px
  absolute box in an overflow-hidden box that is not positioned, in a
  positioned wrapper). After: `walk.walk.ts` 10/10 on Chromium and on
  Firefox, with its twin (the clipping box positioned) not named.
- 2027-01-01: the long workspace path is skipped: ff347's package path
  is 73 characters, CI's (`/Users/runner/work/shem/shem/shem-console`)
  41. TMPDIR goes the other way (CI's `/var/folders/…/T/` about 49
  characters, here `/Users/john/.tmp`, 16), so that half is tried.
- 2027-01-01: the agent panel is ruled out. On the 800 path (⋯ Enter,
  Esc, `a`), an Escape keydown dispatched in the page, with the widths
  read in the same task, after one frame and after two: the panel is
  still drawn in the same task (`display: block`, right edge 800) and
  gone after one frame; scrollWidth 800 at every reading, and
  `overflowOf` "none past the viewport" after. Three rounds each in
  Firefox and in Chromium with CPU throttling at 1, 10 and 20.
- 2027-01-01: TMPDIR is ruled out: the 800 widths probe in Firefox with
  `TMPDIR` a 51-character folder, 2 rounds: scrollWidth 800 at every
  800 reading, "none past the viewport".
- 2027-01-01: part 2a's runs on main 35f02ad2c: `--changed origin/main`
  exit 0 (integration, web, parity) and `--properties --changed
  origin/main` exit 0 (web timing, Firefox, WebKit, integration full,
  web on Cluster). Rebased onto 2d00ce4e0 with no rerun: its new commits
  (ticket 510) change the runner, its tiers, its tests and the CI
  workflow, and none of the walks or `walk.ts` (the lead's ruling).
- 2027-01-01: new CI evidence, from the lead. Console run 53188815595
  (Shem 84fd0a3, main c4a0a0436) went green on every job, Intel
  properties included: Intel Firefox passed in 2972 s (frame.walk 747 s,
  dialog-frame 275 s, reach 110 s), WebKit in 2686 s. c4a0a0436 holds
  207, 458, 497, 508 and 347, the same code as the two red Intel runs on
  those files. So both Intel Firefox reds, the 820 px overflow and
  dialog-frame's 180 s timeout, are intermittent on unchanged code, not
  a deterministic regression from a landing. dialog-frame's 275 s for
  3 tests fits the slowness reading: its local case came close to its
  limit there.
- 2027-01-01: timezone and locale are ruled out: the 800 widths probe
  under `TZ=UTC` with `en-US` and with `de-DE`, in Firefox and in
  Chromium: scrollWidth 800 at every reading, "none past the viewport".
- 2027-01-01: where dialog-frame's local case spends its time, on
  Firefox: 27 states, `dead()` 19588 ms of it over 70 probes, 55 of them
  the create dialog's unreached controls probed again after every key;
  everything else under 400 ms. Chromium: `dead()` 10612 ms over the
  same 70 probes. The next commit bounds that.
- 2027-01-01: the walks now explain themselves. `overflowOf` names the
  widest element's selector, rect and text (`div.planted right 820 (x 0,
  y 0, width 820, height 1) text "planted wide"`). Under CI (or
  `$SHEM_CONSOLE_WALK_ARTIFACTS=1`) a failed walk leaves `failed.png`
  and `trace.zip` in `test-results/walks/<file>-<case>/`, and the
  console workflow uploads that folder from a failed job as
  `walks-<suite>-<os>` (kept 7 days; unexercised until the first red
  that uses it). Every walk is traced: the Firefox tier took 249 s with
  no trace and 264 s with every walk traced (6%), and Intel Firefox's
  green 2972 s plus 6% is about 53 min against the job's 100 min, so
  tracing all costs less than guessing which walk will be the next to
  go red. `$SHEM_CONSOLE_WALK_TRACE` overrides it: `none`, or a comma
  list of walk files. Planted failures (an `assert.fail`, a case
  timeout, and a step stuck past 548's bound) each left a screenshot
  (about 82 KB) and a trace (about 2.1 MB); a green run leaves nothing
  there. A walk started in `beforeAll` (key-hints, status-settled) has
  no case to name, so it keeps nothing: the first cut left their
  pending traces behind (8.3 MB and 3.3 MB).
- 2027-01-01: the diagnostics' runs on main 70768d47f: `--changed
  origin/main` exit 0 (integration, web, parity), and `CI=1
  --properties --tiers "web on Firefox"` exit 0 in 275 s with every walk
  traced, after which `test-results` held no file.
- 2027-01-01: CI, added by the console lead (decision 1203): the first green
  console run after part 1 is run 53197505276 on Shem 7d2fce6 (main 6579114),
  with all 16 jobs green. The 800 px case and dialog-frame both passed on Intel
  Firefox there (frame.walk 750 s, dialog-frame 179 s). The ticket stays open.
- 2027-01-01: the first red with diagnostics, added by the console lead:
  CI run 53210128615 (Shem 9f88fce), Intel properties-firefox. The
  800 px case failed with `button.avatar right 820.1 (x 790.1, y 8.5,
  width 30, height 30) text "#"`, and its `failed.png` shows why: the
  header carries "✗ lost: the events stream was lost: TypeError:
  terminated" and "◐ stale", with rows last active "5 min ago". The
  file took 816 s there. Node's `fetch` ends a body that is silent for
  300 s (`UND_ERR_BODY_TIMEOUT`; repro in
  `code/shem-console/evidence/ticket-559/`), so on a slow runner the
  events stream is lost partway through the file, and the long status
  widens the header. That is two bugs, filed as tickets 559 (the lost
  stream) and 560 (the header). This ticket closes when both land and
  the 800 px case passes on Intel Firefox in CI. The same run's
  reach.walk timeout (120 s, on the Connections screen) is the per-key
  cost this ticket's pending commit bounds.
- 2027-01-01: console run 53197505276 (Shem 7d2fce6) passed
  dialog-frame on Intel Firefox in 179 s, against the 180 s a test may
  take: a near miss, not a fix. It is the state() cost after every key
  that the next commit cuts.
- 2027-01-01: the upload step runs on `failure() || cancelled()`: a job
  past its `timeout-minutes` is cancelled, not failed, as Intel was
  before ticket 510. Unverified: that a step runs at all after a
  job-level timeout, until a timed-out job shows it.
- 2027-01-01: the state() cost. `dead()` remembers a control a fresh load
  of the address does not draw (a dialog's) with a key of what that load
  depends on: the address, the writes sent from any page of the walk,
  localStorage and the cookie (a probe page shares them; not
  sessionStorage, which it does not). Until the key changes, the control
  is not probed again after every key. Fail-first, on Chromium and on
  Firefox: "probe pages loaded over 14 Tabs: at most one for each of the
  dialog's controls: expected 42 to be at most 3". Its guard, a dead
  control a load draws only after a stored flag is set, passed before;
  with the cache keyed on the control alone it failed on both
  ("expected '' to match /dead controls: button \"Retry everything\"/"),
  and with the key it passes. dialog-frame on Firefox, locally: 75 s
  without the cache, 48 s with it (local 25.7 s to 12.0 s, the 14 Tabs
  22.0 s to 11.4 s, production 12.6 s to 10.5 s). Known limit: a server
  that changes with no write from the walk (a timer, an event, another
  caller) leaves a remembered control unprobed until the key next
  changes; a dead control there is caught at the next write, address or
  storage change, or by a walk that opens it from its address.
- 2027-01-01: the cost commit's runs on main 7e0055404: `--changed
  origin/main` exit 0 (integration, web, parity), and `CI=1
  --properties --tiers "web on Firefox,web on WebKit"` exit 0, Firefox
  in 257 s (275 s before, with one test fewer) and WebKit in 245 s;
  `test-results` held no file after.
- 2027-01-01: rerun on main a1cfbc215 (console and Shem core changes
  since), after core's build and the console's reinstall: `--changed`
  exit 0, and Firefox (287 s) and WebKit (263 s) exit 0 with
  `test-results` empty. Rebased onto 79c55dbd2 (ticket 550's console
  changes, which the walks reach): `--changed origin/main` exit 0
  (integration, web, parity).
- 2027-01-02: the first full CI run with this ticket's cache
  (cdcbc0e88): run 53228409723, jdegoes/shem fe980b9, properties-firefox
  on macos-15-intel (job 164846093064), red. The closing condition is
  not met: dialog-frame.walk.ts passed, 4 tests in 240 s, against the
  90 s it must be under. The file times in that job: frame.walk 884 s
  (13 tests, passed), dialog-frame 240 s (passed), dialog-reason 267 s
  (its one case timed out at 240 s), reach 139 s (its "Actors, then an
  actor by Enter" case timed out at 120 s). The same walks on 3fc11ec,
  before the cache: frame 617 s, dialog-frame 218 s. That is one run
  each, so it does not show whether the cache changed Intel Firefox's
  times. The per-key probe cost these walks pay is ticket 572's, and
  the timeouts' ENOENT errors are ticket 588's.
