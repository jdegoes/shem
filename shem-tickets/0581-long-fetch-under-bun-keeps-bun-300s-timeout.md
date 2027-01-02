---
id: 581
title: "`longFetch` under Bun keeps Bun's 300 s fetch timeout"
state: open
kind: bug
area: [shem, cli, http]
assignee: agent-a19f
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

`longFetch` (`code/shem/src/shem/internal/fetch.ts`, tickets 562 to
564) lifts Node fetch's 300 s limits by giving it an undici dispatcher.
Bun's `fetch` does not read a dispatcher, and it has a 300 s limit of
its own: docs-0e measured Bun 1.3.14's `fetch` ending a silent body at
300.01 s with `TimeoutError`, while `timeout: false` kept it open past
420 s (`bun-idle-stream*.mjs` and `.out` in
`code/shem-console/evidence/ticket-559/`, on branch
`console-events-body-timeout` until 559 lands). So the CLI, `shem dev`
and `shem/node` run under Bun still cut a quiet `?events` and a slow
answer at 300 s.

## Expected

`longFetch` chooses by capability, not by user agent:

- Node: the dispatcher with no header or body limit, as now.
- Bun: `timeout: false` on each request.
- Anything else: plain `fetch`.

## Done when

- A fast unit case under Bun shows `longFetch` passing `timeout:
  false`, by injecting the underlying `fetch`. No short seam exists
  under Bun: neither `BUN_CONFIG_HTTP_IDLE_TIMEOUT` nor a per-request
  `timeout: 1000` cut a 3 s wait (docs-0e).
- One real silent-body case under Bun, past 300 s, in the properties
  tier only.
- The guide and the website say which runtime gets which transport.
- docs-0e is told when it lands: the console's 565 builds on it.

## Log

- 2027-01-01: filed by agent-a19f, from docs-0e's finding relayed by
  the coordinator, to be taken after 563.
- 2027-01-01: filed on main at 581 (decision 917); it was 577, then
  578, on agent-a19f's branch, each taken on main meanwhile.
