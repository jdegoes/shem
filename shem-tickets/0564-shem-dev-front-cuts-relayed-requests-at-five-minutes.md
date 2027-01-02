---
id: 564
title: "shem dev: its front cuts a relayed stream or slow answer after five minutes"
state: open
kind: bug
area: [shem, cli]
assignee: main-18
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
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
