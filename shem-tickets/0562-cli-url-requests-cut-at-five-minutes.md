---
id: 562
title: "CLI: a `--url` command loses a quiet stream, or a slow answer, after five minutes"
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

The CLI sends every `--url` request with Node's global `fetch`
(`cli/transport.ts`, `sent`), with undici's defaults: a body that is
silent for 300 s is ended (`bodyTimeout`), and so is an answer whose
headers take 300 s (`headersTimeout`).

Measured under Node v26.0.0 (`code/shem-console/evidence/ticket-559/`,
`idle-probe.mjs` and `idle-probe.out`):

- `shem events --url` against a server that holds `?events` open and
  silent exited 3 after 301.6 s: `shem: the connection to http://...
  was lost: Body Timeout Error`.
- An awaited `fetch` whose answer never starts failed after 301.3 s
  with `fetch failed`, cause `UND_ERR_HEADERS_TIMEOUT`. By reading, the
  same limit applies to any `--url` call whose method takes over five
  minutes to answer (a long agent turn), and to a receiving call's
  stream that is silent for five minutes. Neither is measured through
  the CLI itself.

## Expected

A `--url` command waits as long as its own bounds say (`--for`, a
call's own timeout, Ctrl-C). No limit of Node's ends it. Only the
streaming and awaited requests change; a probe with a bound of its own
(`doctor`, `deploy`'s answer check) keeps it.

## Done when

- Fail-first, on main: `shem events --url` against a silent server, and
  an awaited `--url` call whose answer starts late, each outlive
  undici's limits. The limits are shortened through a seam, or the
  cases wait the real 300 s in the properties tier only. Each fails on
  main.
- Both pass after the fix, and a server that closes the connection is
  still reported lost.
- The Shem guide says how long a `--url` command waits.

## Log

- 2027-01-01: filed by the console lead from ticket 559's check of Shem's
  other Node readers, at the coordinator's request. It is routed to
  main-18 through the coordinator. Ticket 561 (a keep-alive on idle
  `?events`) covers the quiet stream through a proxy, but not an answer
  whose headers come late.
