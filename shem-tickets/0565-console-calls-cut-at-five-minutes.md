---
id: 565
title: "Console: a call that takes over five minutes to answer fails"
state: open
kind: bug
area: [console, web, tui]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-02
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

Shem 581 landed at 810ec8e7b (decision 1188, provisional). `longFetch`
now covers Bun by sending `timeout: false` on each request. Node keeps
the limitless undici dispatcher, and other runtimes get plain `fetch`.
The seam is `longFetchOver(send, runtime)` in
`shem/internal/fetch`, with `runtime` read from `process.versions`.
So this ticket starts on `longFetch` directly, not on 559's helper:

- The web server's relay (`src/web/server.ts`) and the events feed
  (`src/web/feeds.ts`, ticket 559's stream) send with `longFetch`
  from `shem/node`.
- The terminal's client (`src/tui/client.ts`) sends with `longFetch`
  too, including 559's events request.
- `src/core` also runs in the browser host, so it doesn't import
  `shem/node`. `src/core/client.ts` takes the `fetch` its host gives
  it, and each host passes its own: the terminal passes `longFetch`,
  and the browser passes the page's `fetch`.
- Ticket 559's helper, `streamInit` in `src/shared/streams.ts`, is
  removed with its imports, so Shem has one long-fetch policy.
  `package-boundary.test.ts` still holds.

## Done when

- Fail-first, on main, under Node and under Bun: through the web
  server's relay (Node) and through the core client (Node, and Bun as
  the terminal runs it), a call whose answer starts late outlives the
  runtime's limits. Under Node they're shortened through the same seam
  as 559. Bun has no short seam (559's evidence), so its case waits
  the real 300 s, in a properties tier only. Each fails on main.
- A fast unit case in the ordinary tiers goes through the
  `longFetchOver` seam (`shem/internal/fetch`) with an injected `send`,
  for `bun` and `node`. It asserts that every request this ticket
  moves (the relay, the events feed, the terminal's client and its
  events request) is sent through `longFetch`, getting
  `timeout: false` under Bun and the limitless dispatcher under Node.
  It also asserts that `src/shared/streams.ts` is gone. So a regression
  shows on every push, not only in the 300 s properties case. It fails
  on main.
- The browser never gets Node's fetch, enforced by tests, not by
  convention:
  - `package-boundary.test.ts` already lets `src/core` import only
    `effect` and its own files, so `shem/node`, `shem/internal/fetch`
    and `undici` are rejected there today. Its case names those three
    in its message, and a planted violation (a core-like file that
    imports `shem/node`) fails it.
  - A unit case builds the page's bundle with `src/web/server.ts`'s
    `bundle()`, which is exactly what the browser loads, and asserts
    that it doesn't contain `undici`, as `shem-cloudflare`'s
    `no-undici.mjs` does for Workers. Its control bundles a planted
    entry that imports `shem/node` and finds `undici`, so the search
    isn't vacuous.
  - `src/shared` is the hosts' Node processes' (`literals.test.ts`), not
    the browser's, so it may import `shem/node`. The bundle check
    covers any `src/web` file the page reaches.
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
- 2027-01-02: Plan rewritten by the console lead on the coordinator's
  word that Shem 581 landed (810ec8e7b, decision 1188). It starts on
  `longFetch` from `shem/node`, moves 559's stream in the same ticket,
  and removes `src/shared/streams.ts`. The fast unit case now goes
  through the `longFetchOver` seam. `src/core` takes its `fetch`
  from its host, since the browser runs it too.
- 2027-01-02: the coordinator asked for the host-injected `fetch` to be
  a rule a test enforces. Done when now has the boundary case with a
  planted violation, and a bundle check for `undici` with a control.
  The lead narrowed "src/core and src/shared" to what the browser
  reaches: `src/shared` is Node-only, and the browser's part of
  `src/web` is covered through the bundle.
