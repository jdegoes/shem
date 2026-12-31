---
id: 451
title: "Console: the status line says `events …` (still asking) on screens that open no events stream"
state: open
kind: bug
area: [console-tui, console-web, console-core]
assignee: null
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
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
