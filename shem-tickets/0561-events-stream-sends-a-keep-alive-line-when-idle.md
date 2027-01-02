---
id: 561
title: "Http: `?events` sends a keep-alive line when it has been idle"
state: open
kind: bug
area: [shem, http]
assignee: main-18
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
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
