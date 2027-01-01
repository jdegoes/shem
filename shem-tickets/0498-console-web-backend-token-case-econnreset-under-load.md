---
id: 498
title: "Console: the web backend's token case failed once under load with ECONNRESET, a pooled fetch after a blocking shem"
state: open
kind: test
area: [console, tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

In ticket 486's load batch, run 10 of 10 failed one case of
`test/integration/web-backend-first-slice.test.ts`. The batch was the
integration tier at 8 files at a time, throttled with
`taskpolicy -c background` (the E-cores only), on main 46cb9848a. The
case was "no response to the browser carries the token: the page, its
script, the connection, the proxied answers":

```text
TypeError: fetch failed
Caused by: Error: read ECONNRESET
Serialized Error: { errno: -54, code: 'ECONNRESET', syscall: 'read' }
```

The other 9 runs passed, in 183 to 232 s each.

Inference, not verified: the case calls `dev.shem(["actors", "cart",
"--json"])` (line 58), which blocks the event loop while the CLI runs.
It then sends its fetches to the backend on the connections
`globalThis.fetch` pooled. Throttled, the CLI can block past the
server's 5 s keep-alive. The loop then reads no close, and the next
fetch goes out on a socket the server has closed. `test/fixture/shem-dev.ts`
documents this pattern for `shem` and `shemAsync` (tickets 396 and
398).

## Expected

No case blocks its event loop with `shem` while it holds connections
that it will reuse. The case passes at any load.

## Plan

- Make it fail first: a planted block in the case, past the keep-alive,
  between its first load and its fetches. It must show the
  ECONNRESET.
- Use `dev.shemAsync` in the case, and check the integration and web
  files for other uses of `shem` between pooled fetches.
- Decision 1126's scope (test files only): those files and unit, plus
  an integration batch of 10 under the same throttle as the flake
  evidence.

## Done when

- The planted block fails the case before the fix and passes after it.
- An integration batch of 10 at 8 files under
  `taskpolicy -c background` passes the case 10 of 10.

## Log

- 2027-01-01: filed by ticket 486's agent from its throttled load
  batch (run 10 of 10), run log
  `t486-load-old/integration/run-10.log` in that agent's scratchpad.
