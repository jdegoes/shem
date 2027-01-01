---
id: 475
title: "Console: key hints offer keys whose target is absent (empty Deploys), and a real `shem dev` reads as provider not known"
state: closed
kind: bug
area: [console-web, console-tui, console-core]
assignee: agent (branch console-key-hints)
created: 2027-01-01
updated: 2027-01-01
decisions: [1190, 1230, 1231]
resolution: fixed
closed_by: null
---

## Problem

The coordinator drove Deploys (ticket 225) on main 95813577c, over the
shop seed at 1440 and 760 wide. Two findings:

1. **Dead keys in the footer.** With nothing listed, the footer still
   offers `j k move` and `enter open version`
   (`copy.ts`, `keys.deploys`). Neither can happen: there is no row to
   move to or open. The same may hold on any list screen drawn empty.
2. **Provider "not known" on the commonest connection.** Against a
   plain `shem dev` (the fixture's local dev), Deploys says "Whether
   this connection keeps deployments is not known: it does not name its
   provider", and the version detail shows PROVIDER "not given".

   The console lead traced the cause. Shem serves no provider today:
   the route that would name it is ticket 253 (S12), blocked on John
   deciding its semantics. Ticket 406 (the served provider and version)
   was closed as a duplicate of 253 and 258, not as built. `shem
   console --url` passes no `--provider`, since the console process
   does not know which provider `shem dev` was started on. The console
   learns a provider only from `--provider` or a saved connection. The
   copy is honest about this. A localhost URL does not settle it
   either: a local Golem server is also on localhost, and its answer
   is "not served yet", not "no deployments".

## Expected

- **The key-hint law, added to decision 1190's status-line law.** No
  key hint is shown whose action cannot happen on the screen as it is
  now. A key whose target is absent is left out, or says why, in the
  way the status line leaves events out where no stream is asked. On
  an empty Deploys list, the footer offers `R refresh` and `esc back`
  only. The law is checked on every screen the router has, in the
  terminal and in the web footer, on an empty list where the screen
  has one.
- **The provider, once Shem names it.** When ticket 253 serves the
  provider, a real `shem dev` connection names it (memory or SQLite),
  and Deploys says "No deployments" for it. Until then the copy stays
  as it is.

## Plan

- Make each screen's key hints a function of its state, not a constant
  (`copy.ts` `keys.*` become the full set; the screen filters by what
  can happen). Start with Deploys, then every list screen.
- Record the law as a decision in 1230–1239 (this ticket's block),
  registered in `test/unit/decision-numbers.test.ts` before the open
  1200 row.
- For the provider: add an `it.todo` to a walk over a real `shem dev`
  ("names its provider, and Deploys says No deployments (#253)"), and a
  line in ticket 253's Done-when pointing at it.

## Done when

- A unit case per screen: its hints on an empty state offer no key
  whose action cannot happen. It fails first on Deploys today.
- A web walk and a TUI frame on the empty Deploys screen: the footer
  offers `R` and `esc` only.
- The law's check runs over every routed screen, web and terminal, as
  451's does.
- The `shem dev` provider `it.todo` is in place, and 253 names it.
- The tiers decision 1126 names for `src/core`, `src/web` and
  `src/tui`: all of them.

## Log

- 2027-01-01: filed by the console lead from the coordinator's review
  of 225 on main 95813577c. Finding 2's cause traced to ticket 253.
- 2027-01-01: taken (branch console-key-hints, decisions 1230 to 1239).
  The Deploys cases in `test/unit/deploys-web.test.ts` fail first on
  main: the empty list's footer offers `j k`, `enter`, `R` and `esc`.
- 2027-01-01: built. Each list tells the frame what it shows (`Shown`,
  only where the host asks), and both hosts draw `offered` of their key
  tables (decision 1230). Connect, the terminal's Overview and the
  terminal's pointers to the web read the law as decision 1231 says:
  the terminal's Deploys offers `esc back` alone, since it binds
  nothing to refresh. The `shem dev` provider case is an `it.todo` in
  `deploys.walk.ts`, named in 253's Done when; the copy is unchanged.
- 2027-01-01: the departure, accepted by the console lead: in the
  terminal, Connect and Deploys offer `esc back` alone, not `R` and
  `esc`. They point to the web console and bind nothing to refresh, so
  `R` could not happen there (decision 1231).
- 2027-01-01: the tiers, by decision 1126: the change reaches
  `src/core`, `src/web` and `src/tui`, so all run. On main c572c1e9c,
  `node test/run.mjs --changed origin/main` chose unit, integration,
  web, tui and parity (no acceptance test reaches the change) and
  exited 0: unit 547 passed; integration 149 passed, 7 skipped, 19
  todo; web 105 passed, 1 skipped, 3 todo; tui and parity (28 passed,
  1 skipped) passed. `--properties --changed origin/main` chose every
  tier and exited 0: unit (full budgets) 547 passed; web timing;
  Firefox and WebKit 105 passed each; tui timing; integration (full)
  155 passed; golem actor detail; web on Cluster, 3 passed. Closed.
