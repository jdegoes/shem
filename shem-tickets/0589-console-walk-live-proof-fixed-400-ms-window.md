---
id: 589
title: "Console walks: the dead-control probe judges a control dead after a fixed 400 ms"
state: closed
kind: bug
area: [console, test, web]
assignee: console agent (console-live-proof-589)
created: 2027-01-02
updated: 2027-01-02
decisions: [1295, 1298]
resolution: fixed
closed_by: console-live-proof-589
---

## Problem

`isLive` in `test/system/web/walk.ts` clicks a control and calls it
live if, within 400 ms, the page's DOM changed, a request was sent, or
the URL changed. If none happened, the control is dead, and a dead
control fails the walk. The 400 ms is fixed, whatever the machine.

Ticket 572 found a click whose effect outlives that window: a
connection switch's late `location` assign, which cut the next probe
load once the probe page was reused (Chromium, wt572). There the
control was already proven live by an earlier change. A control whose
only effect comes after 400 ms would be judged dead, though. On a CI
runner 10 to 20 times slower than a laptop (macos-15-intel), that is an
intermittent false failure. It has not been seen yet: ticket 572's
Chromium count was 1 dead verdict in 2490 probe pages, and that one
was correct.

A longer window alone has its own cost. The longer the window, the
more time an unrelated change (an events stream's row, a timer) has to
make a dead control look live. `quiet` waits for the page's own work
before the probe, but a live page keeps changing.

## Expected

A dead verdict stands only when it is shown, not timed out:

- A control that changes something within 400 ms is live, as now.
- A control that changes nothing in 400 ms is probed again on a fresh
  load, waiting on an event (a DOM change, a request, a navigation
  started) for a longer bound: at most the step's 30 s, and scaled to
  the machine or set by a constant named for it.
- Before that second click, the page is watched for the same length
  with no click. If it changes by itself, the verdict is "not judged"
  (reported in the step-time output), not live and not dead.
- Dead is only: quiet with no click, and quiet after the click.
- Regions that update by themselves (the Events tail, live counts,
  the header's status, timers) are marked. The marking reuses the
  page's own semantics where they match (`aria-live`, `role="log"`,
  `role="status"`). Where they don't, it uses a `data-live-region`
  attribute, so the two can't drift apart.
- The no-click watch ignores live regions' mutations in deciding
  whether the page is quiet, and records which live regions changed.
  In the click window, judged per region:
  - a change outside every live region is live;
  - a change in a live region that the watch saw quiet is live, since
    some controls' only effect is a message there: Copy link, or
    "Copy as command" announcing "copied" in a `role="status"`, with
    no request and no navigation;
  - a change only in live regions that the watch saw change is "not
    judged", unless the click also sent a request or navigated, which
    is live.
- "Not judged" fails the walk unless the case opts in by name, with
  the reason. The count of "not judged" per case is in the step-time
  output. Then a screen that loses the dead check's coverage shows, not
  passes.

As built (decision 1295), with three deviations, each from the
branch's runs (Log):

- The 400 ms look counts no live region. A change only in one leaves
  the control for the second look, which judges it per region. Else a
  region ticking by itself (the status bar's age, which reads "just
  now" for 5 s and then ticks each second) would make a dead control
  live in 400 ms.
- In the click window, a change only in live regions that the watch
  saw change is noise, not "not judged": a live region that changes
  by itself is marked as such, and its changes are no one's effect.
  With nothing else, the control is dead. A timer, a marquee or a
  `data-live-region` (`SELF_CHANGING`) only ever changes by itself,
  so a change in one never proves a click, even where the watch saw it
  quiet. Log, status and alert carry messages, and a change in one
  the watch saw quiet still proves it. A `title` change is skipped:
  a control whose only feedback is its tooltip reads dead, by design.
  "Not judged" is left for a
  change outside every live region, or a request, that the page also
  makes by itself.
- The no-click watch is 2 s (`QUIET_WATCH_MS`), not the click
  window's 10 s (`SECOND_LOOK_MS`). Each element it sees change by
  itself outside every live region fails the walk, named, unless the
  case opts out by name (`selfChanging`): a real page marks it. So
  on the console's pages the overlap rule is a fallback, not the
  usual path.

Live controls cost nothing more. Only the rare unproven-in-400 ms
control pays the longer look. Without the marked regions, every
slow-to-react control on the busiest screens would end "not judged",
and the check would quietly stop covering exactly them.

## Done when

- Fail-first, on main, in `walk.walk.ts`:
  - a planted control whose effect comes 1 s after its click is live;
  - a planted control that changes nothing is still dead;
  - a page that changes on its own during the second look gives "not
    judged", not live, and fails the case unless the case opts in;
  - a page that changes on its own only inside a marked region, where
    a control's effect comes 1 s after its click outside it, is live,
    and a dead control there is still dead;
  - a control whose only effect is a `role="status"` message, with no
    request and no navigation, is live.
  The first fails on main.
- The step-time output counts second looks and "not judged" verdicts,
  so CI shows how often they happen.
- The web tier passes through the runner (`--changed origin/main`),
  plus `--tiers unit` (decision 1208's interim rule until ticket 585).

## Log

- 2027-01-02: filed by the console lead on the coordinator's question
  from ticket 572. The 400 ms rule was read from `walk.ts`'s `isLive`.
  No false dead verdict has been seen yet. `walk.ts` is ticket 572's
  file, so this waits for 572 and 588 to land.
- 2027-01-02: the coordinator's two additions: ignore the mutations of
  regions marked as updating by themselves, and make "not judged" a
  failure unless a case opts in by name, with its count per case.
  Expected and Done when now include both. The lead added reusing
  `aria-live`, `role="log"` and `role="status"` where they match.
- 2027-01-02: corrected on the coordinator's review. Ignoring live
  regions in the click window too would judge a control whose only
  effect is a live-region message (Copy link, "Copy as command") dead.
  Live regions are now ignored only in the no-click watch, and judged
  per region in the click window. A fail-first case for the status
  message was added.
- 2027-01-02: built on console-live-proof-589. `look` in `walk.ts`
  is one MutationObserver watch, with `LIVE_REGIONS` (`aria-live`
  but not off, `role` log, status, alert, timer or marquee, and
  `data-live-region`). The fast look is 400 ms, as before. The second
  look, on a fresh load, watches with no click for `QUIET_WATCH_MS`
  (2 s), then clicks and watches for `SECOND_LOOK_MS` (10 s), ending
  at the first change that counts. Both are named beside `STEP_MS`
  and `WAIT_MS`, for ticket 591. `close()`'s line adds second looks,
  their time and "not judged".
- 2027-01-02: fail-first on main 7d95972b0, with the new
  `walk.walk.ts`: exit 1, 3 failed and 15 passed. The late control,
  the self-changing page and the marked region fail. The status
  message passes on main, as its effect came within 400 ms there.
- 2027-01-02: the first build (the fast look ignoring live regions,
  and "not judged" on any self-change in a 10 s watch) failed 16
  walks on Chromium. Each real one was "not judged" (Copy link, Add a
  state column, Pause, Restart), with 9 second looks. The real pages
  change by themselves outside every live region. So the watch now
  records where the page changes, and the click is judged per place
  (Expected). The lead approved, and asked for the self-changing
  elements to be named and marked, and for the cost to be bounded.
- 2027-01-02: the watch, printing what changed, named one element on
  every page: the status bar's `span.updated` ("updated 3 s ago").
  It caused both the first build's 16 "not judged" and the plants'
  "Retry everything" ones. It is now `role="timer"`, a live region
  that is not announced. Watching every walk's first load for
  unmarked elements, not only where a second look runs, was
  considered and dropped for cost: about 113 × 2 s of web tier, and
  a new self-changing element shows the first time a walk needs a
  second look.
- 2027-01-02: cost, Chromium web tier. With a 10 s watch: 4 second
  looks in 113 walks (fix 2), and 2 in 112 (fix 3, 20.1 and 20.1 s,
  both plants, both "not judged", which run the whole window). The
  first build's 9 second looks at 10 s of watch each would be 90 s
  over the 60 s the lead set, so the watch is 2 s: a second look is
  then about 2 s plus its click's time, and a dead one about 12 s.
- 2027-01-02: the 2 s watch failed 5 plant cases (the three
  "Retry everything" dead plants, the self-changing page and the
  marked region), each judged live by `span.live`, the header's
  `role="status"` word. Its `title` is the age, which reads "just
  now" for 5 s after each answer and then ticks each second. An
  earlier note here had it ticking each second from the start. So the
  2 s watch saw it quiet and the click window saw it change. Fixed
  with `SELF_CHANGING` and by skipping `title` changes (Expected),
  not by a longer watch. Each second look now prints what proved it
  (`[walk] second look: X live, by <element>`).
- 2027-01-02: two plants pin the rule: a `role="timer"` that starts
  ticking 2.5 s after each load, past the watch and inside the click
  window, beside a dead control, which is still dead; and a control
  whose only effect is its own `title`, which is dead. On main the
  first passes (400 ms sees nothing) and the second fails (main
  counts the attribute), inferred from main's `isLive`, not run.
- 2027-01-02: web tier on the branch, Chromium (fix 5): exit 0, 149
  passed. Second looks, all in `walk.walk.ts`'s plants, none in a
  real page's walk: the late-drawn dead control 1 (12.1 s), the late
  control 1 (3.1 s), the self-changing page 1 (12.1 s, not judged),
  the marked region 1 (3.1 s), the status message 2 (4.2 s); 6 in
  all, 34.5 s. The plants that fail on load print no line, as their
  walk never returns. The tier took 196.8 s against 572's 129.5 s,
  with its walks at 590 s against 539 s; the machine was shared with
  other runs then, so the final run's time is the one to judge.
- 2027-01-02: evidence for the ticket, from ticket 609's Log (main
  2311c743e): on 575's branch, without 589, a local WebKit run had
  overview.walk "local" fail in 6.4 s on `dead controls: a "empty"`
  at its first load, and pass on the rerun: the fixed 400 ms probe
  flaking on a real page.
- 2027-01-02: cost, on 224ef437d (Chromium, `--changed` rerun): the
  walks took 623 s in all against 572's 539 s, +84 s. walk.walk.ts
  grew from 31.2 to 80.8 s (+49.6 s): 589's plants and all 6 second
  looks (34.6 s). Next, shop +5.8 s, frame +5.5 s, header-status
  +1.4 s; every other file within 1 s. No real page's walk had a
  second look. The tier took 234 s against 129.5 s with the machine
  shared; the walks grew 16%.
- 2027-01-02: the landing run's one integration failure on
  224ef437d, events.test "a dropped stream resumes from its last
  event" (5 invokes drawn, 7 wanted), is not 589's and not Shem
  561's: the file passed 10 of 10 at 9c39f0d68^ and 10 of 10 at
  9c39f0d68, each under the suite lock, and on the branch's rerun.
  Every run here went through the runner or a loop that takes the
  suite lock as the runner does; none ran beside another batch.
- 2027-01-02: properties on 224ef437d failed once on Firefox:
  events-shop.walk's probe reload was cut by the page's own
  navigation to `?connection=golem` (572's race). events-shop on
  Firefox, 10 times each under the lock: 9 of 10 at 224ef437d (run
  7 cut), 10 of 10 tests at d151a191b (run 2 failed only its
  afterAll server stop at 60 s, ticket 609's). 1 in 10 against 0 in
  10 does not separate 589 from main.
- 2027-01-02: so the probe's load now waits for a navigation the
  last click asked for: TRACK marks the page `leaving` on
  `beforeunload`, and a load whose page is leaving first waits for
  the next document (TRACK there, not leaving, loaded), then quiet,
  bounded by WAIT_MS; the load is still never retried (1294). A page
  that asked for none costs one read, and a fresh probe page
  (about:blank) none. Only Playwright's words for a read cut by a
  navigation count as leaving (`isLeavingError`, with a unit case);
  any other failure fails the step. The first build read any failed
  read as leaving, and on Firefox a blank page's read fails, so it
  waited on about:blank until the step's bound, 5 of 5.
- 2027-01-02: two plants pin it, a page busy until it assigns the
  address and one that assigns it 150 ms after clearing its busy
  mark: 5 of 5 on Firefox and Chromium at the fix, and 5 of 5 at
  224ef437d too. No plant reproduced the events-shop cut, so the
  wait is a guard, not a proven fix. events-shop on Firefox at the
  fix (327344b4b), 20 times under the lock: 20 of 20, no cut.
- 2027-01-02: landing runs on the squashed commit, on 6f58bf036
  (with 575), after the core build and the reinstall, all exit 0.
  `--changed`: build, unit 878, integration 79, web 155 (232 s),
  parity 30. `--properties --changed`: unit (full budgets) 878, web
  timing, web on Firefox 155 (329 s), WebKit 155 (268 s),
  integration (full) 84, golem actor detail 3, web on Cluster 3.
  Chromium walks: 598.5 s in all (623 s before the rebase), 6
  second looks, all in the plants. The navigation step: no step over
  100 ms where the page asked for none, on any browser. Steps that
  waited for a click's navigation: none on Chromium, 37 on Firefox
  and WebKit together, each 124 to 197 ms, all on real pages' links
  (connect, events-shop, actor-tabs, header-status, overview and
  others). Neither leave plant waited on any browser: their
  navigations finished inside the click's own settle, so the plants
  pin that a navigation near a click breaks nothing, not the wait.
- 2027-01-02: follow-up, from CI on 5a42f5f0 (run 53270300205). The
  case "a click that asks for no navigation" failed on both Intel
  jobs with its fixed 100 ms:
  - Intel Firefox (job 164972165869): one no-navigation step took
    115 ms, `expected [ 115.43229800008703 ] to deeply equal []`;
  - Intel WebKit (job 164972165763): 5 over 100 ms, the first at
    152.9 ms.

  A fixed wall-clock bound on a slow runner is the wrong assertion.
  The case means that no wait happened. Each navigation step now
  records its reads of the page and its waits. The case asserts that
  every step the page asked no navigation of made at most one read
  and no wait (decision 1298). Its times are printed, not judged: the
  case's `[walk] navigation steps with none` line, and the slowest in
  each walk's `[walk]` line.
- 2027-01-02: fail-first, under the suite lock, with
  `$SHEM_CONSOLE_PLANT_NONE_WAIT=1`, a 10 ms in-page wait planted in
  the no-navigation path. The case failed: `a step the page asked no
  navigation of waited: expected [ '0 reads, 1 waits', …(15) ]`. A
  first plant waited on quiet, which never ends on about:blank, so it
  failed by the step's bound instead and was replaced. Without the
  plant the case passed 3 of 3 on Chromium and 3 of 3 on Firefox.
