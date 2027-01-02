---
id: 609
title: "Console: local WebKit walks stop answering, and no trace is kept"
state: open
kind: bug
area: [console, web]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

On ticket 575's branch, a local `--properties --changed` run failed
27 cases in 12 of 34 files in the web tier on WebKit. The tier ran
from 00:44:29 for 513 s. Firefox passed 146 of 146 in the same run,
and a rerun of the whole properties run on the same branch passed,
WebKit included.

25 of the 26 errors vitest printed share one step: the WebKit page
stopped answering.

- 12 are the walk's state read giving up at `walk.ts:176` ("still
  waiting after 60 s ... the page did not answer in 2 s").
- 5 are "browserContext.newPage: Target page, context or browser has
  been closed".
- 4 are afterAll hook timeouts, from servers' `stop()` waiting on
  those pages.
- 3 are planted `walk.walk.ts` cases whose expected message was
  replaced by that timeout.
- 1 is the 572/588 case, which found no trace folder.

The cause is not known, and the run left nothing to find it with:

- Local runs keep no walk traces unless
  `SHEM_CONSOLE_WALK_ARTIFACTS=1` is set (ticket 572), so
  `test-results/walks` was empty.
- There is no WebKit crash report for 00:44 to 00:53.
- The error does not say whether the browser process was still alive
  or whether the page had crashed.

That run held the suite lock for the whole tier, and no other locked
suite overlapped it. Unlocked runs by other sessions cannot be ruled
out. A page kept busy by 575's new code cannot be ruled out either.
Against that, the rerun passed, and CI on main 939f686 shows no such
pattern.

## Expected

When a local browser tier fails, enough is kept to tell a stuck page
from a dead browser, at no cost to passing runs.

## Done when

- When a browser tier fails in a local run, the runner reruns only
  the failed files once, with `SHEM_CONSOLE_WALK_ARTIFACTS=1`, and
  keeps their traces in the run's output. The tier's verdict is the
  first run's; the rerun's result is printed beside it, never in its
  place. A passing tier does not pay for this. A unit case with a
  planted failing tier asserts the rerun, its folder and the
  unchanged verdict.
- The walk's "the page did not answer" error says whether the
  browser is still connected and whether the page sent a `crash`
  event. A planted case closes the browser under a walk and asserts
  the message.
- The Shem console guide's testing section names both.
- Unit and web pass through the runner (`--changed origin/main`).
- When the failure recurs, the kept traces and the error go in the
  Log, and the cause is filed as its own ticket if it is not this
  one's.

## Log

- 2027-01-02: filed by the console lead at the coordinator's request,
  from a2565's record of the failed run on ticket 575's branch, which
  575's Log holds. It does not block 575, whose rerun passed. One more failure
  in that run was unlike the others: overview.walk "local" failed in
  6.4 s on `dead controls: a "empty"` at first load, and passed on the
  rerun. That is the fixed 400 ms dead-control probe that ticket 589
  replaces (575's branch did not have 589), so it goes to 589's Log,
  not here.
- 2027-01-02: a related case on main d151a191b, on Firefox, seen by
  a35b1 on ticket 589. In a loop of `events-shop.walk.ts` under the
  lock, run 2 (started 01:42:27, 157 s) passed all 6 tests, but the
  suite's afterAll hook (`events-shop.walk.ts:24`: `web?.stop()`,
  then `golem?.close()`, then the rest) failed with `HookTimeoutError:
  Hook timed out in 60000ms`. The other 9 runs passed. This is the
  same kind of failure as the WebKit run's 4 afterAll stop timeouts:
  a server's stop that doesn't finish. It shows the stop can hang
  without WebKit. Which stop hung is not known, because the hook
  doesn't name its step. Whoever takes this ticket should also have
  the afterAll stops name the one that times out.
