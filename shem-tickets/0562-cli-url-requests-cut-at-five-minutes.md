---
id: 562
title: "CLI: a `--url` command loses a quiet stream, or a slow answer, after five minutes"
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
- 2027-01-01: closed (agent-a19f). The CLI sends every `--url` request
  through `longFetch` (`cli/transport.ts`, `sent`), ticket 564's shared
  dispatcher with no header or body limit (decision 1185). `doctor` and
  `deploy`'s answer check keep plain `fetch` and their own bounds. The
  checks are in `test/long-fetch.ts`, with undici's limits shortened
  to 300 ms in the CLI's process by the seam:
  - LF5: `shem call --url` on an answer that starts 2500 ms late
    prints its result.
  - LF6: `shem events --url` against a server that sends its headers
    and is then silent for 2500 ms prints the next event.
  - LF7: a connection the server closes while `shem events` waits is
    still reported lost (exit 3).

  Fail-first, with `sent` on plain `fetch` as on main: the mutant
  `cli-plain-fetch` fails LF5. A one-off run of LF6 fails it with the
  ticket's own words: `shem: the connection to http://127.0.0.1:57659
  was lost: Body Timeout Error`, kept at
  `/Users/john/.tmp/agent-a19-logs/evidence/562-lf6-on-main-transport.txt`.
  The guide and the website's `--url` section say how long a `--url`
  command waits.
- 2027-01-01: LF0 added, at the coordinator's request. `longFetch`
  gives Node's own global `fetch` an `Agent` of the npm package undici
  (core's dependency, 8.14.1 installed), while that `fetch` runs
  Node's bundled copy (8.0.2 in Node 26). LF0 shows the bundled
  `fetch` honours the npm `Agent` both ways. With a limitless global
  dispatcher, a short npm `Agent` given as `dispatcher` cuts a late
  answer (`UND_ERR_HEADERS_TIMEOUT`). With short global limits, a
  limitless one gets the answer. So the fix works with the global
  `fetch` itself, and not only under the seam's npm global dispatcher.
  No mutant is LF0's: it checks Node, not Shem's code.
