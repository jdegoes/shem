---
id: 417
title: "Console tests: no test over a real server asserts a loading or connecting frame"
state: open
kind: bug
area: [console, tests]
assignee: race agent (console-races), after ticket 416
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

Found in ticket 416's sweep of the console's waits. The console
promises loading and connecting frames, but these are checked only
against fake clients in unit plays, never over a real server:

- "◌ connecting" (ticket 410);
- "Loading actors…";
- the TUI gallery's "◌ loading Waiting for the actors.";
- the counts' loading state;
- the web's own loading frames.

The one partial exception is a side check in
`test/integration/settled.test.ts`. Since ticket 396's `settledIo`
waits past the loading frame, every integration test now reads only
the answered frame. A loading frame that never draws, or that never
gives way, passes.

## Expected

Each promised loading or connecting frame has an in-flight integration
case over a real server. The case holds the fetch late, sees the
loading frame, then sees the answered frame after `settledIo`. This
covers both hosts.

## Plan

- Use ticket 416's opt-out: `overIo(make, { first: "in-flight" })`
  and `inFlight(play)` in `test/fixture/settled.ts`, on
  console-races-416 at 1cb99120c until 416 lands.
- One case per frame above, TUI and web: hold the fetch, assert the
  loading frame, release it, `settledIo`, assert the answered frame.
- List each loading frame the guide promises
  (`research/console-interaction-guide.md`) and the case that covers
  it.

## Done when

- Each frame listed has its in-flight case, and each case fails when
  its loading frame is planted away (no loading frame drawn).
- The console's `npm test` and `npm run properties` pass.

## Log

- 2026-12-31: filed from ticket 416's sweep. It depends on 416 and is
  assigned to the race agent after 416.
