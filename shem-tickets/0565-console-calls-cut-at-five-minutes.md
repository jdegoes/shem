---
id: 565
title: "Console: a call that takes over five minutes to answer fails"
state: open
kind: bug
area: [console, web, tui]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

Besides the events stream (ticket 559), the console sends its other
requests with Node's global `fetch`, with undici's defaults:

- the web server's relay of a browser's request to the connection
  (`src/web/server.ts`, the upstream `fetch`);
- the core client's requests, which the terminal host runs in Node
  (`src/core/client.ts`, `request`).

So, by reading, a call the console makes (an invoke from a dialog)
whose answer takes over five minutes fails (`headersTimeout`, 300 s),
and a relayed answer silent for five minutes is ended (`bodyTimeout`).
The limits are measured under Node v26.0.0: 301.3 s for each
(`code/shem-console/evidence/ticket-559/`). They are not measured
through the console.

## Expected

A console call waits as long as the console's own bounds say. It ends
when the user stops it, the browser goes, or the connection closes. No
limit of Node's ends it. Requests with a bound of their own keep it.

## Plan

- It starts on ticket 559's helper (`src/shared/streams.ts`: an undici
  dispatcher with no limits under Node, `timeout: false` under Bun).
  It doesn't wait for Shem's `longFetch` (ticket 564,
  `shem/internal/fetch`), which has no Bun branch yet. The terminal
  host runs on Bun, so `longFetch` today would still cut its calls at
  300 s. main-18 has been asked to cover Bun.
- Once `longFetch` covers Bun, both this ticket's requests and 559's
  stream move to it, so Shem has one long-fetch policy. Whoever is
  working on the console then does that move as a follow-up, and the
  Log names it.

## Done when

- Fail-first, on main, under Node and under Bun: through the web
  server's relay (Node) and through the core client (Node, and Bun as
  the terminal runs it), a call whose answer starts late outlives the
  runtime's limits. Under Node they're shortened through the same seam
  as 559. Bun has no short seam (559's evidence), so its case waits
  the real 300 s, in a properties tier only. Each fails on main.
- A fast unit case in the ordinary tiers, under Bun and under Node,
  injects or spies on the underlying `fetch`. It asserts the helper
  passes `timeout: false` under Bun and the limitless undici dispatcher
  under Node, for every request this ticket moves. So a regression
  shows on every push, not only in the 300 s properties case. It fails
  on main.
- Both pass after the fix, and a closed connection is still reported.
- Unit, integration, web, tui and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.

## Log

- 2027-01-01: filed by the console lead from ticket 559's check of the
  other Node readers, at the coordinator's request. It shares 559's
  seam, so it's best taken right after 559.
- 2027-01-02: Plan added by the console lead at the coordinator's
  request. Ticket 564 (Shem, main-18) landed `longFetch` at
  f9f4f2af7. It has no Bun branch, so this ticket starts on 559's
  helper, and its fail-first runs under Bun as well as Node.
- 2027-01-02: the fast unit case (a spied `fetch`, under Bun and Node)
  was added to Done-when at the coordinator's request. It is the same
  layer main-18 uses for `longFetch`.
- 2027-01-02: Shem 562 landed at 0a364cc98. The CLI's `--url` requests
  go through `longFetch`, and its LF0 case shows Node's built-in
  `fetch` honours an npm-undici `Agent` as its dispatcher. Ticket 563
  is reshaped: `Http.provider` keeps the runtime's `fetch`, and Node
  programs pass `longFetch` from `shem/node`. So the move this plan
  names probably imports from `shem/node`, not `shem/internal/fetch`;
  check that when 563 lands. The move waits on main-18's Bun longFetch
  ticket, 581, which adds Bun (`timeout: false`) to `longFetch`.
- 2027-01-02: corrected. The entry above first named that ticket 577.
  That number is "cluster background reads off the loop" on main
  (5ccd9165d), and the Bun ticket has no number on main yet.
- 2027-01-02: the Bun longFetch ticket is 578 (main-18, branch
  `agent-a19f/ticket-578` at 18c24acf0, decision 1188). It lands after
  563. It has fast cases BN1 to BN3 (a `bun -e` probe with an injected
  fetch) and a properties case, BP1. Under Bun, a body silent for 310 s
  came through `longFetch` whole at 310.0 s, where plain fetch ended
  with `TimeoutError` at 300.0 s. This ticket's and 559's move to
  `longFetch`, probably from `shem/node`, waits on 578 landing.
- 2027-01-02: corrected again. 578 was that ticket's number only on
  main-18's branch. On main, 578 is "CLI-D4 parsed a component list cut
  at 1 MiB" (79c4cbadf), so the Bun ticket's number on main is pending
  (decision 917). The 578 entries above name the branch's ticket.
- 2027-01-02: the Bun longFetch ticket is 581, filed on main first at
  e87d36a2f. Its fix lands after 563, and this ticket's move waits on
  it.
- 2027-01-02: Shem 563 landed at 24ef3872d (decision 1187). `Http.provider`
  keeps the runtime's `fetch`, and Node programs pass `longFetch` from
  the new entry `shem/node`, so that is the import path for the move.
  The console web feed and the terminal client are Node and Bun
  programs, so they import from `shem/node` too. The move waits on 581.
