---
id: 451
title: "Console: the status line says `events …` (still asking) on screens that open no events stream"
state: closed
kind: bug
area: [console-tui, console-web, console-core]
assignee: agent (branch console-status-events)
created: 2026-12-31
updated: 2026-12-31
decisions: [1190]
resolution: fixed
closed_by: agent
---

## Problem

`capabilitiesOf` in `src/core/frame.ts` writes the events item as
`copy.frame.unknown` (`…`) while `events` is `undefined`, that is until
the events stream has answered. On the terminal's Connect screen no
stream is opened, so the item reads `events …` for as long as the
screen is shown. Its snapshot in `test/system/tui/fit.frames.ts`
records that state, and ticket 450's wait exempts Connect for it.

`…` means "still asking". Here nothing is being asked, so the status
line states something false.

Both front ends draw this line through `statusBarOf` in the same file,
so the web footer can show the same. Unverified: which web screens, if
any, open no events stream. The walk below finds out.

## Expected

Once a screen has settled, no capability on the status line reads `…`.
Where a screen opens no events stream, the line states that steady
fact, for example "events off here", or leaves the events item out.
Which of these is a copy decision, made and logged with the fix.

## Plan

- Tell `capabilitiesOf` apart: pending (a stream asked, no answer yet),
  on, off (Shem has no such route), and not asked on this screen.
- A law over every screen, in both front ends, that no capability reads
  `…` after the screen has settled.

## Done when

- A terminal walk at 80×24 visits every screen, Connect included, and
  asserts the law above. It fails first, on Connect, before the fix.
- The same check runs on the web footer, on every screen.
- Ticket 450's Connect exemption in `fit.frames.ts` is removed, and
  Connect's snapshot is updated to the new line.
- The guide and website pages that show the status line match.

## Log

- 2026-12-31: filed by the console lead, at the coordinator's request,
  from ticket 450's exemption.
- 2026-12-31: taken on branch console-status-events, from main
  385c3439a.
  - **Fail first, terminal.** `test/system/tui/status-settled.frames.ts`
    runs every screen of the router at 80×24 and waits 5 s past drawn
    for no capability reading `…`. On main's code it failed on Connect
    only, with `local · events … · journal not served · writes on`;
    the other five passed (`run.mjs --only status-settled.frames.ts`,
    exit 1).
  - **Fail first, web.** `test/system/web/status-settled.walk.ts` runs
    every screen by its address in the real `shem console --web` and
    checks the footer the same way. It failed on Connect only: 1
    failed, 6 passed, exit 1.
  - **The fix** (decision 1190; first numbered 1170, which ticket 443
    took on main first). The tracked client counts open events
    streams (`ConnectionState.eventsAsked`). The status line shows
    `events …` only while one is open and none has answered, and leaves
    events out where none is asked.
  - **After.** The terminal law passed 7 of 7, `fit.frames.ts` 55 of 55,
    the web law 7 of 7, and
    `test/unit/frame.test.ts` 18 of 18, with a tracked stream counted
    while open and not once closed. tsc is clean.
  - **Connect's snapshots, regenerated.** With main's snapshot file
    restored, `bun test --update-snapshots ./test/system/tui/fit.frames.ts`
    rewrote it (55 pass). Its entries, order aside, differ from main's
    in two lines only, Connect's status line at 80×24 and at 140×40.
    It drops `events … ·`, and the facts sit 11 columns further right.
    Bun wrote the entries in another order, so the file kept is the one
    with main's order. Sorted, it is line for line what bun wrote.
  - **Main merged, 450's exemption removed.** Main at 3a9d60a6f was
    merged (one conflict, DECISIONS.md, both kept). The wait in
    `fit.frames.ts` now holds Connect to `capabilitiesKnown` like every
    screen. It ran 56 of 56 against the snapshot regenerated above,
    which needed no update. `decision-numbers.test.ts` passed 2 of 2,
    and tsc was clean.
- 2026-12-31: the tiers, at 4c11de7c6 on the default lock.
  `node test/run.mjs --changed 3a9d60a6f` selected 14 files: unit (48
  files), integration (31), web (21, `status-settled.walk.ts` among
  them), tui and parity, and skipped acceptance, which no test
  reaches. Every tier passed, exit 0:
  - unit: 495 of 495;
  - integration: 148 passed, 7 skipped and 19 todo;
  - web: 95 passed, 1 skipped and 1 todo;
  - tui: 18 files, `status-settled.frames.ts` and `fit.frames.ts`
    (56) among them;
  - parity: 28 passed, 1 skipped.

  Every Done-when item has run, so the ticket is closed.
- 2026-12-31: properties, on main at cf907b4f9 (451 merged, and 463's
  Cluster fixture fix with it), on the default lock.
  `node test/run.mjs --properties --changed 3a9d60a6f` ran every
  properties tier, and every tier passed, exit 0:
  - build, 34 s; unit (full budgets), 6 s; web timing, 25 s;
  - web on Firefox, 969 s; web on WebKit, 902 s; tui timing, 23 s;
  - integration (full), 315 s; golem actor detail, 54 s;
  - web on Cluster, 34 s.

  The golem actor detail server log is kept in
  `code/shem-console/evidence/ticket-451/golem-actor-detail-server.log.gz`.
  This run stands as 451's properties evidence. CI runs 53044610930
  and 53048424078 do not, since they failed at web on Cluster on the
  443 fixture regression that 463 fixed.
