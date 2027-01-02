---
id: 581
title: "`longFetch` under Bun keeps Bun's 300 s fetch timeout"
state: closed
kind: bug
area: [shem, cli, http]
assignee: agent-a19f
created: 2027-01-01
updated: 2027-01-01
decisions: [1188]
resolution: fixed
closed_by: agent-a19f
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
- 2027-01-01: closed (agent-a19f). `internal/fetch.ts` now tells the
  runtime by `process.versions` (`runtime`). Bun gets `timeout: false`
  on each request, Node the dispatcher, anything else its plain
  `fetch`. `longFetchOver(send, runtime)` is the transport seam
  (decision 1188, provisional).
  - Fast checks, `test/long-fetch-bun.ts`, inject the `fetch` under
    `longFetch`:
    - BN1: under Bun (a `bun -e` probe), `longFetch` tells it is Bun
      and sends `timeout: false` with no dispatcher.
    - BN2: under Node it gives the dispatcher.
    - BN3: any other runtime gets the caller's init as given.
  - `test/long-fetch-bun-mutants.mjs` catches its three mutants
    exactly (`bun-taken-for-node`, `bun-timeout-kept`,
    `other-given-dispatcher`). Fail-first: `bun-timeout-kept`, as on
    main, fails BN1.
  - The real case, in the properties tier only,
    `test/properties/long-fetch-bun.ts`, BP1: under Bun one process
    reads a body silent 310 s through `longFetch` and through plain
    `fetch` at once. `longFetch` got the whole body at 310.0 s, and
    Bun ended plain `fetch` with `TimeoutError` at 300.0 s. Kept at
    `/Users/john/.tmp/agent-a19-logs/evidence/581-bp1-bun.txt`.
  - The guide and the website's HTTP and command-line pages say what
    Bun gets.
