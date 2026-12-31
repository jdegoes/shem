---
id: 417
title: "Console tests: no test over a real server asserts a loading or connecting frame"
state: closed
kind: bug
area: [console, tests]
assignee: agent
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: fixed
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
- 2026-12-31: the frames. The guide promises loading in general
  ("Loading: skeletons that say what they wait on", States every screen
  handles), so the list is every loading frame the console draws, from
  `src/core/copy.ts`. Each has a case in
  `test/integration/loading.test.ts`, over `shem dev`: the terminal
  over its own client Layer, the web through the backend with a
  session's cookie.

  | Frame | Copy | Terminal | Web |
  | --- | --- | --- | --- |
  | `◌ connecting` | `frame.live.connecting` | yes | yes |
  | `Loading actors…` | `list.loading` | yes | yes |
  | `Loading the actor…` | `detail.loading` | yes | yes |
  | `Waiting for the actors.` | gallery `stateDetail` | yes | none |
  | the counting `…` | `frame.counting` | none | yes |
  | `Counting actors…` | `overview.types.loading` | none | yes |
  | `Reading a page of actors…` | `query.loading` | harness | harness |

  The terminal has no sidebar, and draws Overview's pending line only
  (#344). The gallery is the terminal's own. The query bar is a core
  Logic that no screen mounts yet, so the harness draws it on both
  hosts. The Events tail's "Waiting for the first event" is its empty
  state, not a loading frame. The web Overview's loading card also has
  a walk (`overview.walk.ts`, "loading").
- 2026-12-31: each case holds the fetches it names behind a gate, makes
  its play with `overIo(make, { first: "in-flight" })`, and reads the
  loading frame through `inFlight` after a bare settle. It then opens
  the gate, waits on `settledIo`, and reads the answered frame through
  the guarded play, with the loading frame gone. The gallery is the
  exception: its status page shows every state's sample, so there the
  check is that the gallery is absent while loading and drawn after.
  The 11 cases pass (exit 0).
- 2026-12-31: planted away. With each frame replaced by nothing where
  it is drawn (`screens.ts`, `frame.ts`, `overview.ts`, `gallery.ts`,
  `query-bar.ts`), 9 of the 11 failed. The two `◌ connecting` cases
  still passed, because the header's connection word
  (`connectionWord`) draws the same text beside the live word. With
  that one planted away too, both failed ("nothing matches"). With the
  plant reverted, all 11 pass.
- 2026-12-31: the web's frames in a browser (`loading.walk.ts`), over
  the fixture and the real `shem console --web`. Each case opens the
  console for its session, holds the reads it names at the network
  (`page.route`, so every run holds them, not only a late one), and
  loads its page. It waits for the frame's words and for its region
  `aria-busy`: the list's section, the sidebar, the actor's section.
  It then lets the reads through, waits on `quiet` (ticket 411), and
  sees the answer, with the words gone and no region busy. Five
  cases: `Loading actors…`, `◌ connecting`, the sidebar's counting,
  `Loading the actor…`, and Overview's `Counting actors…`. They pass 5
  of 5 (exit 0). With the words planted away, all 5 failed. With only
  `aria-busy` planted away, words intact, all 5 failed too. With the
  plants reverted, all 5 pass.
- 2026-12-31: merged with ticket 202, the web actor detail
  (ffbc64c54). The web's actor view now draws from
  `src/core/actor-screen.ts`, where `Loading the actor…` is the
  placeholder while the read is out. Its section's `aria-busy` now
  follows that placeholder. `screens.ts`'s line now draws only the
  terminal's. The cases needed no change: on the merge
  `loading.test.ts` passes 11 of 11 and `loading.walk.ts` 5 of 5. To
  check the planted evidence still holds, `actor-screen.ts`'s
  placeholder was planted away. Both web actor cases failed, the
  play's and the walk's, while the terminal's still passed, as it
  draws from `screens.ts`. Reverted.
- 2026-12-31: the combined `npm run properties` for tickets 417 and 344
  on main `bc94e6174` exited 0 on all seven tiers (unit full budgets,
  web timing, Firefox, WebKit, tui timing, integration full, golem
  actor detail). The TUI start median was 338 ms (394, 346, 337, 338,
  338). Its Golem server log is kept in
  `code/shem-console/evidence/ticket-344/golem-actor-detail-server-bc94e6174.log.gz`.
