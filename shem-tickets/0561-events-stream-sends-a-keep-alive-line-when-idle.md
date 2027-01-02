---
id: 561
title: "Http: `?events` sends a keep-alive line when it has been idle"
state: closed
kind: bug
area: [shem, http]
assignee: agent-a19f
created: 2027-01-01
updated: 2027-01-01
decisions: [1186]
resolution: fixed
closed_by: agent-a19f
---

## Problem

`GET /?events` (`Http.ts`, `followEvents`) sends one ndjson line per
wire delivered and nothing else. An application with no traffic sends
no byte for as long as it is quiet. Anything between the server and its
reader may then cut the connection as idle:

- Node's `fetch` (undici) ends a body silent for 300 s with `TypeError:
  terminated`, cause `UND_ERR_BODY_TIMEOUT` (repro in
  `code/shem-console/evidence/ticket-559/`). This is how the console
  lost its stream in CI run 53210128615 (tickets 549 and 559).
- Proxies and load balancers cut idle connections much sooner, often at
  60 s.

Ticket 559 removes the console's own 300 s limit and reconnects. Neither
helps a console, or `shem events`, reading a deployed server through a
proxy that drops the stream every minute.

## Expected

While `?events` has sent nothing for a while, it sends a keep-alive line
in a form every ndjson reader of it already skips. The readers skip
blank lines (the console's web feed and core client, and the CLI's and
MCP's `events`), so a blank line (`\n`) is the candidate. The interval
is between 15 and 30 s, fixed and named in the docs.

Whether other long-lived ndjson answers (a receiving call's stream, an
attach) need the same is for this ticket to decide and record. Tickets
562 to 565 are the Node readers that hit the 300 s limits. A keep-alive
covers a quiet body, not an answer whose headers come late.

## Done when

- Fail-first, on main: a case reads `?events` from an idle server past
  the interval (the interval shortened through a seam, not waited out)
  and gets no byte. It fails on main.
- The fix sends the keep-alive, and the case reads it. Every provider
  that serves `?events` is covered.
- The CLI's `shem events`, MCP's `events` and the console skip it: a
  case each, or one shared case naming them, shows no keep-alive as an
  event.
- The Shem guide and the website's HTTP reference say that an idle
  `?events` sends a blank line every N s, and why.

## Log

- 2027-01-01: filed by the console lead at the coordinator's request,
  from ticket 559's design. It is routed to main-18 through the
  coordinator, as Shem's server work is.
- 2027-01-01: closed (agent-a19f). `Http.handler`'s `?events` sends a
  blank line once it has sent nothing for 15 s (`EVENTS_KEEPALIVE` in
  `internal/bounds.ts`; the seam `EventsKeepAlive` in
  `internal/forms.ts`, as `AttachBound` is for attach; decision 1186,
  provisional). Each line sent restarts the clock, and events a scoped
  follow leaves out do not. Memory and SQLite are the providers that
  serve `?events`; Cloudflare, Effect Cluster and Golem answer 501.
  Other long-lived answers need none: a call's answer, a receiving
  call's stream and an attach all end within `ATTACH_BOUND` (50 s).
  The checks are in `test/events-keepalive.ts`, the interval shortened
  to 300 ms:
  - EK1: the bound is 15 s.
  - EK2, EK3: an idle `?events` on memory and on SQLite sends only
    blank lines, the first no sooner than the interval.
  - EK4: a keep-alive comes only once the stream has been silent the
    interval since its last line, and a follow scoped to one actor
    keeps its keep-alives under another actor's traffic.
  - EK5, EK6: `shem events --url` and the MCP server's `events`, over
    `shem serve`'s own listener, answer the events after two
    keep-alives and take no keep-alive for an event.

  The console's readers (`src/core/client.ts`, `src/web/feeds.ts`)
  skip blank lines the same way; a case of its own is the console
  session's. Fail-first: the mutant `no-keepalive`, the route as on
  main, fails EK2 with `an idle ?events on memory, a keep-alive: not
  within 20000 ms (it sent "")`, kept at
  `/Users/john/.tmp/agent-a19-logs/evidence/561-ek2-without-keepalive.txt`.
  `test/events-keepalive-mutants.mjs` catches each of its five mutants
  exactly. The guide and the website's HTTP reference name the
  interval and why.
