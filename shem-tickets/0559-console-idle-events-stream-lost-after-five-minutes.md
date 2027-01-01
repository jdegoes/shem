---
id: 559
title: "Console: an events stream with nothing to say is lost after five minutes"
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

The console reads Shem's `?events` stream (ndjson) with Node's
`fetch`, in two places:

- the web server's shared feed, `src/web/feeds.ts`, which the browser
  reads through `/console/...`;
- the core client's `events`, `src/core/client.ts`, which the terminal
  host runs in Node.

Node's `fetch` (undici) ends a response body that sends nothing for
300 s, with `TypeError: terminated` (cause `UND_ERR_BODY_TIMEOUT`). An
application with no traffic for five minutes says nothing on its
events stream, so the console shows "lost: the events stream was
lost: TypeError: terminated" and "stale" on a connection that is
fine.

Evidence:

- `code/shem-console/evidence/ticket-559/idle-stream.mjs` is a server
  that sends one line and then holds the response open. Under Node
  v26.0.0 its reader fails at 301.3 s with `TypeError: terminated`,
  cause `UND_ERR_BODY_TIMEOUT` (`idle-stream.out`).
- CI run 53210128615 (Shem 9f88fce), Intel properties-firefox: the
  frame walk's 800 px case failed (ticket 549). Its `failed.png` shows
  the header with "✗ lost: the events stream was lost: TypeError:
  terminated" and "◐ stale", and rows last active "5 min ago". The file
  took 816 s there; a faster runner finishes it before the stream has
  been idle for 300 s.

## Expected

An events stream stays open for as long as the server holds it, however
long nothing happens. It is lost only when the connection is: the
server closes it, the socket fails, or the console stops reading.

## Done when

- Fail-first, on main: a case with a server that holds the events stream
  open and silent past the reader's body timeout, for both readers (the
  web feed and the core client), fails with the stream lost. If the
  timeout can't be shortened for the test without a seam main lacks, the
  case waits the real 300 s and runs in the properties tier only.
- The fix makes both readers pass it, and a server that does close the
  stream is still reported lost, in a case of its own.
- Unit, integration, web, tui and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.
- The Shem guide and the website's console guide say what "lost" means,
  if they describe it.

## Log

- 2027-01-01: filed by the console lead from ticket 549's first red with
  diagnostics (run 53210128615) and the repro above. Whether Shem's other
  Node readers of a long-lived stream (the CLI's tail, the providers)
  hit the same limit is not checked here; a finding there gets its own
  ticket.
