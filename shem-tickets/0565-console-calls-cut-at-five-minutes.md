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

## Done when

- Fail-first, on main: through the web server's relay and through the
  core client, a call whose answer starts late outlives undici's
  limits, with the limits shortened through the same seam as 559.
  Each fails on main.
- Both pass after the fix, and a closed connection is still reported.
- Unit, integration, web, tui and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.

## Log

- 2027-01-01: filed by the console lead from ticket 559's check of the
  other Node readers, at the coordinator's request. It shares 559's
  seam, so it's best taken right after 559.
