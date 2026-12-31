---
id: 411
title: "Console web: the planted dead-control walk found nothing on WebKit, macos-15-intel"
state: closed
kind: bug
area: [console-web, tests]
assignee: agent
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: fixed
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

## Log

- 2026-12-31: it recurred in run 52903219077 (28c1ca4, macos-15-intel,
  web on WebKit, 448 s into the tier), with the same assertion. That
  makes 2 failures in 4 Intel properties runs.
- 2026-12-31: on WebKit it did not reproduce locally. The case ran 40
  times in one run (`SHEM_CONSOLE_BROWSER=webkit nice -n 19 vitest run
  --project web`, one set of servers, as CI shares them). Beside it
  were a loop of `walk.walk.ts` on WebKit, four loops of the
  integration tier and 64 `yes` burners, all at nice 19. It passed
  40 of 40, as did an instrumented copy.
- 2026-12-31: reproduced on Chromium, with CDP CPU throttling at 20x
  (`Emulation.setCPUThrottlingRate`) on the walk's page and on every
  probe page. The case failed 10 of 10 on an instrumented copy and 20
  of 20 on an untouched one. The log shows the cause. The walk's probe
  opens a second page at the walk's address. It waits only a frame and
  120 ms, then clicks each control and watches 400 ms for a change.
  When the probe was read, its page was still loading. Its list's and
  counts' answers landed inside the click's window, as mutations and
  as the next `GET /counter?limit=1000`, so `Retry everything` was
  proven live. Some reads were earlier still, before the plant existed
  or before the counts were drawn, and the control was skipped as one
  the address alone does not reach. The plant also landed late: it
  polled for the console's first draw every 20 ms.
- 2026-12-31: a first fix waited for the network to be idle (fetches
  answered in full, event streams open) and a frame without change. It
  still failed 3 of 3 at 20x. Between one read's answer and the next
  read, the network is idle and the page is not.
- 2026-12-31: fixed by waiting on the page's own word. The web views
  mark a region `aria-busy` while its first read is out: the list
  until it has loaded, the sidebar while the counts are read, and an
  actor's view while it is read. Before it reads or clicks a probe,
  the walk helper now waits for the page to be quiet. Quiet means the
  console drawn, no `aria-busy` region, every fetch answered, every
  event stream open, then a frame and a task with no change. An init
  script in each of the walk's pages does the counting. The planted
  control now lands in the same task as the console's first draw. The
  axe plant lands when the first draw includes `main`. Neither plants
  in a page without the console: on Firefox the script runs in one
  too. A
  new planted case holds every answer 300 ms in the page, after the
  network. The old helper fails it every time with CI's assertion
  (`expected ''`); the fixed one finds the control. At CDP 20x the
  fixed helper passed 20 of 20 against the old one's 0 of 20. On
  WebKit, under the load of the first try, it passed 40 of 40.
