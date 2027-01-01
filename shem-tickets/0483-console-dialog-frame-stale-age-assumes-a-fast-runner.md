---
id: 483
title: "Console: the dialog frame walk's stale note check wants `3x s ago`, and a slow runner reads 40 s"
state: closed
kind: bug
area: [console-web, tests]
assignee: console lead
created: 2026-12-31
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: console lead
---

## Problem

Console CI run 53058009694 (jdegoes/shem at 0df9515) failed its
properties job on macos-15 at the web on Firefox tier, after 1842 s:

```text
FAIL web test/system/web/dialog-frame.walk.ts > the dialog frame,
keyboard only > production: the type typed confirms; nothing is sent
before it matches; the stale note, and R keeps what was typed
AssertionError: expected '⚠ as of 40 s ago · R refresh' to match
/⚠ as of 3\d s ago/
```

The test moves the page's clock 31 s on. The age the note shows is
those 31 s plus the real time since the list was read, which includes
opening the dialog and an axe pass. On a loaded runner that real time
was 9 s, so the note said 40 s, and the pattern `3\d` allows at most
8 s. The screen was right; the check assumed a fast runner.

## Expected

The age the note shows is exact, not a range. Widening the pattern
(to 30–49 s, say) would break again on the next slower runner and
would no longer tell a right age from a roughly right one. The page's
clock is held with Playwright's clock (`setFixedTime`, which keeps
timers running) from before the page loads, so the view reads at t0.
Moving the clock to t0 + 31 s makes the age 31 s whatever the runner's
speed, and the note reads `⚠ as of 31 s ago`, built from `copy`.

## Done when

- `walk.ts`'s `startWalk` takes `fixedTime`, held on the context's
  clock before the page opens; no other walk passes it.
- `dialog-frame.walk.ts` holds the clock at t0, moves it with
  `page.clock.setFixedTime(t0 + 31_000)` and asserts the note is
  `copy.dialogFrame.stale(copy.dialogFrame.age(31_000))`. The
  `window.__skew` init script is gone.
- The file passes in Chromium and Firefox, and tsc is clean
  (decision 1126: test files only).

## Log

- 2026-12-31: filed by the console lead from CI run 53058009694.
- 2027-01-01: the same check failed CI's macos-15-intel properties job
  in run 53058009694 ("41 s ago") and in run 53064840608 ("48 s
  ago"). The age grows with the runner's load, so a wider pattern
  would only move the failure.
- 2027-01-01: the first fix bounded the age by the test's own elapsed
  time. On the coordinator's review it became exact: Playwright's
  clock, held from before the page loads (`startWalk`'s new
  `fixedTime`), then moved 31 s on. The note must read
  `copy.dialogFrame.stale(copy.dialogFrame.age(31_000))`. tsc exits 0.
  Run directly, the file passes 3 of 3 in Chromium and 3 of 3 in
  Firefox (exit 0 each).
- 2027-01-01: the tiers, at 9983c78e9 (rebased on main), on the default
  lock. `node test/run.mjs --changed origin/main` chose integration
  (`walk-start.test.ts`), web (the 21 walks that import `walk.ts`) and
  parity, and skipped unit, tui and acceptance, which nothing in the
  change reaches. Every tier passed, exit 0: integration 2 of 2; web
  95 passed, 1 skipped and 1 todo; parity 28 passed, 1 skipped. An
  earlier queued run chose before `walk.ts` changed and was stopped
  unrun; that gap is ticket 471. Closed.
- 2027-01-01: renumbered from 467, at the coordinator's request. The
  lead filed it as 467 on a branch, while main-18's
  `0467-golem-latency-part-calls-end-interrupted-on-a-shared-server.md`
  landed first with the same number (decision 917: a number is reserved
  only by its file on main). References in ticket 471, `walk.ts` and
  `dialog-frame.walk.ts` now say 483. Ticket 484 makes
  `scripts/check-landing.sh` fail on such a pair.
