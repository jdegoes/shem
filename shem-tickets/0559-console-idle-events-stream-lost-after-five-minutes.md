---
id: 559
title: "Console: an events stream with nothing to say is lost after five minutes"
state: closed
kind: bug
area: [console, web, tui]
assignee: console-idle-stream-559
created: 2027-01-01
updated: 2027-01-01
decisions: [1280]
resolution: fixed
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
- 2027-01-01: the terminal runs on Bun, not Node (OpenTUI; decision
  915), and Bun 1.3.14's `fetch` has the same limit: the idle stream
  fails at 300.01 s with `TimeoutError: The operation timed out`
  (`evidence/ticket-559/bun-idle-stream.*`). With `timeout: false`
  (Bun's per-request idle timer, off) it is still open at 420 s
  (`bun-idle-stream-timeout-off.*`). So the events request alone adds
  `{ dispatcher: new Agent({ bodyTimeout: 0 }), timeout: false }`
  (`src/shared/streams.ts`): Node takes the dispatcher and ignores
  `timeout`, Bun the reverse. `undici` 7.30.1, already in the lock,
  becomes a direct dependency for its Agent; Node 26's own `fetch`
  (undici 8.0.2) takes it, and CI's Node 24 bundles undici 7.
- 2027-01-01: the seam is undici's global dispatcher, which every
  `fetch` in a Node process takes unless it is given its own:
  `test/integration/events-stream.test.ts` sets one with a 300 ms body
  timeout, in place of Node's 300 s. No product code changes for it.
  Under Bun no short seam was found (`BUN_CONFIG_HTTP_IDLE_TIMEOUT`, and
  a per-request `timeout: 1000`, did not cut a 3 s wait), so the Bun
  side rests on the 300 s repro above.
- 2027-01-01: fail-first, on main 7d0ec636d's `src` with the new file
  (its page hooks as main's `eventsOpened`), all six cases fail
  (`evidence/ticket-559/fail-first-integration.txt`):
  - the terminal, silent: "the stream ended: {"state":"lost","message":
    "the events stream was lost: terminated", …}";
  - the terminal, ended by Shem: "the stream goes on: expected { …
    _tag: 'Success' } to equal undefined" (it ended, and was not asked
    again);
  - the terminal, Shem down: "expected `'the events stream was lost:
    terminated'` to include `'http://127.0.0.1:…'`" (no try after the
    loss);
  - the web feed, silent: the stream failed with "the events stream was
    lost: TypeError: terminated";
  - the web feed, ended and down: the stream failed at the first end,
    and its error was not the last try's "did not answer".
  With the change all six pass.
- 2027-01-01: the change.
  - Both readers send `?events` with `streamInit()`. Every other request
    keeps the runtime's defaults (ticket 565 is those).
  - A stream that was answered and then ends or is lost, or whose next
    try is not answered, is asked again after 1, 2, 4, 8 and 16 s; an
    answered try starts the waits over. A stream never answered fails at
    once, as before, and an answer other than 200 is Shem's and fails it.
  - The terminal's client tells the connection Atom through hooks
    (`streamHooks`): `reconnecting` with why, then connected with `gap`
    (from the loss to the answer). The web feed sends each reader
    `event: reconnecting` and `event: resumed`, which `src/web/sse.ts`
    passes to the same hooks; a reader that joins while it retries is
    sent `reconnecting` first. After the last wait, `lost`, with the last
    try's reason.
  - An answer to another read while a stream retries leaves the status
    `reconnecting`, and updates when Shem last answered.
  - The status word: `◌ reconnecting` (gold, a new status token), and
    after a gap `● connected · not shown 10:02:01–10:02:09 UTC`, whose web
    title says it in full. The times are UTC and say so, since the shared
    local-time formatter of decision 1205 is ticket 573's, not yet on
    main; `clockOf` in `src/core/screens.ts` is one more site for it.
  - The connection-status generator has two more classes,
    `reconnecting` and `connected-after-gap`, and a unit law over every
    class checks each word.
- 2027-01-01: the Shem guide (the console's frame) and the website's CLI
  guide (the web console's frame) say what `reconnecting` and `lost`
  mean, the waits, and that the wires during a gap are not shown.
- 2027-01-01: decision 1280 (provisional) records the design as built.
  The first runner pass failed the unit tier on its own findings, fixed
  since: a web key (`streamEnded`) now used by the core moved to the
  client's copy, the gap's full sentence moved to the web's, and the
  feed's two events are built so the literal lint reads their words
  (main's decision 1291 row, red there too, was fixed on main). Its
  properties and site steps ran while those fixes were being written,
  so they are not counted; the site also had no `node_modules` here.
  Tickets 574 (a 5xx on `?events` reads connected) and 575 (a stream
  lost before the first reads answer is overwritten by them) are not
  covered by this change: each is its own.
- 2027-01-01: a fast case in the ordinary unit tier, at the
  coordinator's request: `test/unit/stream-init.test.ts` reads what the
  events request is sent with from the `fetch` it is given (the
  terminal's layer's `fetch`, the feed's global one). `?events` carries
  `timeout: false` (Bun's) and an undici Agent with `bodyTimeout: 0`
  (Node's), and the list's read carries neither. Those fields are what
  each runtime reads, so the one check, run under Node, covers both;
  the 300 s wait under Bun stays in the evidence. Fail-first on main's
  `src` (`evidence/ticket-559/fail-first-unit.txt`): "the events
  request: Bun's idle timer off: expected undefined to equal false" and
  "the feed's upstream: Bun's idle timer off: expected undefined to
  equal false".
- 2027-01-01: the runs, on main 8c6c54c16: `--changed origin/main`
  exit 0 (every tier, since `package.json` changed: unit, integration,
  web, tui, parity, acceptance), `--properties --changed origin/main`
  exit 0 (unit full, web timing, Firefox 306 s, WebKit 247 s, tui
  timing, integration full, golem actor detail, web on Cluster), and
  the website's `npm test` exit 0 (build and links).
- 2027-01-01: `shem dev`'s leg, the front relay the walks go through,
  is covered by ticket 564 since main f9f4f2af7 (`longFetch`, decision
  1185).
- 2027-01-01: `src/shared/streams.ts` is the console's own dispatcher
  for now. Its move to Shem's one long-fetch policy, `longFetch`,
  probably imported from `shem/node` as ticket 563 now has Node
  programs do, waits on main-18's Bun longFetch ticket, 581, landing, which
  adds Bun's
  `timeout: false` to it: `longFetch` hands Bun plain `fetch` today,
  which the Bun evidence here shows cut at 300 s.
- 2027-01-01: rebased onto main be925897e (Shem core's CLI transport
  and `longFetch`, which the console's tests reach through `shem dev`
  and the CLI), after core's build and the console's reinstall:
  `--changed origin/main` exit 0 (unit, integration, web, tui, parity,
  acceptance). The properties runs above stand.
- 2027-01-02: corrected by the console lead. The Bun longFetch ticket
  was 578 only on main-18's branch (`agent-a19f/ticket-578`). On main,
  578 is "CLI-D4 parsed a component list cut at 1 MiB" (79c4cbadf). Its
  number on main is pending (decision 917).
- 2027-01-02: the Bun longFetch ticket is 581, filed on main first at
  e87d36a2f. Its fix lands after 563.
- 2027-01-02: Shem 563 landed at 24ef3872d (decision 1187). `Http.provider`
  keeps the runtime's `fetch`, and Node programs pass `longFetch` from
  the new entry `shem/node`, so that is the import path for the move.
  The move waits on 581.
