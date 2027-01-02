---
id: 564
title: "shem dev: its front cuts a relayed stream or slow answer after five minutes"
state: closed
kind: bug
area: [shem, cli]
assignee: agent-a19f
created: 2027-01-01
updated: 2027-01-01
decisions: [1185]
resolution: fixed
closed_by: agent-a19f
---

## Problem

`shem dev`'s front relays every request to the running version with
Node's global `fetch` (`cli/versions.ts`, the forward loop), with
undici's defaults. So, by reading, every client of `shem dev`, a
browser included, has the 300 s limits of Node's `fetch` between the
front and the version:

- `?events`, or a receiving call's stream, silent for five minutes is
  ended (`bodyTimeout`);
- a call whose answer takes over five minutes fails (`headersTimeout`).

The limits are measured under Node v26.0.0: 301.3 s for each
(`code/shem-console/evidence/ticket-559/`). They are not measured
through the front.

## Expected

The front adds no limit of its own to what it relays. A relayed request
ends when the client goes, the version closes it, or a swap stops it (as
today).

## Done when

- Fail-first, on main: through `shem dev`'s front, `?events` on a quiet
  application and a call whose answer starts late each outlive
  undici's limits. The limits are shortened through a seam, or the
  cases wait the real 300 s in the properties tier only. Each fails on
  main.
- Both pass after the fix, and the front's swap and restart cases still
  pass.
- The Shem guide's `shem dev` section says the front adds no time limit.

## Log

- 2027-01-01: filed by the console lead from ticket 559's check of Shem's
  other Node readers, at the coordinator's request. It is routed to
  main-18 through the coordinator. The console's walks run through
  `shem dev`, so ticket 559's fix alone doesn't keep their stream past
  five minutes until this lands.
- 2027-01-01: closed (agent-a19f). The front relays through
  `longFetch` (`internal/fetch.ts`, decision 1185), one undici `Agent`
  with no header or body limit, shared with tickets 562 and 563. The
  checks are in `test/long-fetch.ts`. Its seam,
  `test/short-fetch-limits.mjs`, shortens undici's global limits to
  300 ms in `shem dev`'s process (`NODE_OPTIONS=--import`):
  - LF3: a call answered 1200 ms late through the front is answered.
  - LF4: `?events` on a quiet application outlives 1200 ms of quiet,
    and the next call's delivery arrives on it.

  Fail-first, with the relay on plain `fetch` as on main: the mutant
  `front-plain-fetch` fails LF3 ("through the front, was cut"). A
  one-off run of LF4 alone fails it too: "?events through the front
  ended after a quiet 1200 ms: UND_ERR_SOCKET", kept at
  `/Users/john/.tmp/agent-a19-logs/evidence/564-lf4-on-main-relay.txt`.
  The front's swap and restart cases (cli-dev, cli-restart) pass. The
  guide's and the website's `shem dev` sections say the front adds no
  time limit.
