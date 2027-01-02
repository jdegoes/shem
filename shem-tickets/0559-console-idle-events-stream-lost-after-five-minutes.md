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

This is a product bug, not a test artifact: any user whose application
is quiet for five minutes sees "lost" and "stale".

## Expected

An events stream stays open for as long as the server holds it, however
long nothing happens. When it does end (the server closes it, the
socket fails, a proxy cuts it), the console reconnects by itself, and
calls the stream lost only when it cannot.

## Design

Set by the coordinator before the work starts:

1. No body timeout on the events stream, and only there. The two readers
   pass an undici dispatcher with `bodyTimeout: 0` on the `?events`
   fetch alone. Every other request keeps Node's defaults; nothing is
   set globally.
2. A stream that ends is retried with backoff. `?events` takes no cursor
   (Shem's `Http.ts`: "the wires delivered from now on ... no history"),
   so a resumed stream can't replay what it missed. When it is heard
   again, the console says so in Shem's words: the wires delivered
   between the loss and the reconnect are not shown, naming both times.
3. While it retries, the header reads "reconnecting". "lost" is kept for
   after the retries fail, and it says why the last one failed.
4. The server sends a keep-alive line when idle (ticket 561, Shem's).
   Proxies and load balancers cut idle connections well before 300 s,
   often at 60 s, so the reader's fix alone doesn't make a deployed
   console safe. The readers already skip blank lines (the web feed, the
   core client, and the CLI's and MCP's `events`), so a blank line needs
   no change here.

## Done when

- Fail-first, on main: for both readers (the web feed and the core
  client), a server holds the events stream open and silent past the
  reader's body timeout, and the reader reports the stream lost. The
  timeout is shortened through a small test seam (an undici dispatcher
  the reader takes), not a real 300 s wait. If the seam isn't small,
  say why in the Log, and the case waits the real 300 s in the
  properties tier only.
- The fix makes both readers pass it.
- A server that closes the stream is reconnected with backoff: the
  header reads "reconnecting", then connected, and the gap is named.
  A server that stays down reads "lost" after the retries, with the
  last reason. Each is a case of its own.
- Unit, integration, web, tui and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.
- The Shem guide and the website's console guide say what
  "reconnecting" and "lost" mean, and that wires during a gap are not
  shown.

## Log

- 2027-01-01: filed by the console lead from ticket 549's first red with
  diagnostics (run 53210128615) and the repro above. Whether Shem's other
  Node readers of a long-lived stream (the CLI's tail, the providers)
  hit the same limit is not checked here; a finding there gets its own
  ticket.
- 2027-01-01: the Design section was set by the coordinator before work
  started. The server's keep-alive line is ticket 561, routed to
  main-18 through the coordinator.
- 2027-01-01: Shem's other Node readers, checked at the coordinator's
  request (`evidence/ticket-559/idle-probe.mjs` and `.out`):
  - `shem events --url` exits 3 after 301.6 s: "the connection ... was
    lost: Body Timeout Error".
  - An awaited `fetch` whose answer never starts fails after 301.3 s
    (`UND_ERR_HEADERS_TIMEOUT`), so the limit also ends slow calls, not
    only quiet streams.
  - By reading, every Node request with undici's defaults has both
    limits.
  - Each reader is a ticket of its own: the CLI's `--url` transport (562),
    `Http.provider` (563), `shem dev`'s front relay (564), and the
    console's other requests (565).
  - The providers' sources (Golem, Cluster, Cloudflare) make no `fetch`
    of their own.
  - The console's walks run through `shem dev`, so their stream is safe
    past five minutes only once both 559 and 564 are in.
