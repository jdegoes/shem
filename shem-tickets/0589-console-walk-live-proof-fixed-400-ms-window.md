---
id: 589
title: "Console walks: the dead-control probe judges a control dead after a fixed 400 ms"
state: open
kind: bug
area: [console, test, web]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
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
