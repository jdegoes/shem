---
id: 563
title: "Http.provider: a call that takes over five minutes to answer fails in Node"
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

`Http.provider(url)` sends with `options.fetch ?? fetch` (`Http.ts`).
In Node the global `fetch` is undici's, whose defaults end an answer
whose headers take 300 s (`headersTimeout`), and a body silent for
300 s (`bodyTimeout`).

So, by reading, in a Node client of a Shem server:

- an awaited call whose method takes over five minutes (a long agent
  turn, a slow tool) fails;
- a receiving call's stream, or an attach, that is silent for five
  minutes is ended.

The limit itself is measured: an awaited `fetch` whose answer never
starts failed after 301.3 s with `UND_ERR_HEADERS_TIMEOUT`, and a
silent ndjson body after 301.3 s with `UND_ERR_BODY_TIMEOUT`, under Node
v26.0.0 (`code/shem-console/evidence/ticket-559/`). It is not measured
through `Http.provider` itself.

## Expected

An `Http.provider` call waits as long as its caller's own bounds say (an
Effect timeout, interruption). The default `fetch` has no limit of its
own on the answer's headers or between a stream's lines. A `fetch`
given in `options` is used as given.

## Done when

- Fail-first, on main: through `Http.provider`, an awaited call whose
  answer starts late, and a receiving call whose stream is silent,
  outlive undici's limits. The limits are shortened through a seam, or
  the cases wait the real 300 s in the properties tier only. Each fails
  on main.
- Both pass after the fix. A caller's timeout and interruption still end
  the call, and a closed connection is still `Unavailable`.
- The Shem guide and the website's HTTP page say how long a call waits.

## Log

- 2027-01-01: filed by the console lead from ticket 559's check of Shem's
  other Node readers, at the coordinator's request. It is routed to
  main-18 through the coordinator.
