---
id: 573
title: "Console: absolute times are drawn in UTC and don't say so"
state: open
kind: bug
area: [console, web, tui]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: [1205]
resolution: null
closed_by: null
---

## Problem

The coordinator's browser check of ticket 521 (main 964cb3dfe), on a
machine set to US Eastern time, found the Timers tab's DUE reading
"2099-01-01 00:00". The fixture's due time is
`2099-01-01T00:00:00Z` (`test/integration/actor-tabs.test.ts`,
`--at 2099-01-01T00:00:00Z`), so that is UTC. A user reads it as local
time, five hours off.

The cause is in `src/core/layout.ts`, shared by both hosts:

- `timeOf` draws `toISOString().slice(11, 23)`: UTC time of day. It is
  used by the Events tail (`layout.ts`, `events.ts`) and by `whenOf`.
- `whenOf` (ticket 521) draws `YYYY-MM-DD HH:MM` from `toISOString()`:
  UTC date and minute. It is used by the Timers tab.

Neither says that the time is UTC. Whether Invocations, Receipts,
Deploys and the Overview draw absolute times, and how, is for this
ticket to find. Each place goes in the Log.

## Expected

Decision 1205 (provisional): every absolute time the console draws is
in the viewer's local zone, and says its zone, for example
"2098-12-31 19:00 EST" or "09:50:00.000 EST". The full UTC timestamp
stays in the host's detail (the web's title, the TUI's detail line).
Relative times ("5 min ago", "in 3 s") are unchanged.

## Done when

- Fail-first, on main, under `TZ=America/New_York`:
  - a unit case over the shared formatter: `2099-01-01T00:00:00Z` draws
    as `2098-12-31 19:00` with the zone's name, and a time of day today
    draws with the zone's name too;
  - a web walk over the Timers tab and the Events tail asserts that
    the zone is shown and the local time is drawn;
  - a TUI frame does the same for one screen.

  Each fails on main.
- Every place the console draws an absolute time uses the shared
  formatter. The places are listed in the Log.
- The unit cases that pin today's UTC strings are updated to set their
  zone, so the suite passes under any `TZ`.
- Unit, integration, web, tui and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.
- The gap chip reads "connected · not shown …" as drawn, with a space
  on each side of the "·". Today it reads "connected· not shown …"
  (see the Log). A web walk asserts the chip's `innerText`, not its
  `textContent`, and fails first on main.
- The Shem guide and the website's console guide say that times are
  local, with their zone.

## Log

- 2027-01-02: filed by the console lead from the coordinator's check of
  ticket 521. The fixture's value was checked first: it is `Z`, so the
  bug is UTC drawn without a label, not the reverse. The convention is
  decision 1205, provisional, for John.
- 2027-01-02: two more sites, from ticket 559's agent. `clockOf` in
  `src/core/screens.ts` draws a clock. 559's gap chip ("not shown
  HH:MM:SS–HH:MM:SS UTC") uses `timeOf` and says "UTC" until this
  ticket's formatter exists. Both move to the shared formatter here.
- 2027-01-02: folded in from the coordinator's browser check of ticket
  560 (main c006439c9): the gap chip reads "connected· not shown
  02:52:32–…", with no space before the "·". The cause, read from the
  code and not yet run: `connectionChipWordOf` (`src/core/screens.ts`)
  gives the gap's `why` as " · not shown …", drawn in its own span
  inside `.connection`, a flex row (`src/web/style.ts`). A flex item's
  leading white space is dropped from what is drawn, but `textContent`
  keeps it, so 560's walk, which compares against
  `${C.connected} · …`, passed. The lost chip's ": reason" has no
  leading space and is unaffected. This ticket rewrites the gap's
  times, so the spacing is fixed here, for example with the
  separator's space kept outside a flex item's edge, or with a `gap`
  on `.connection`.
