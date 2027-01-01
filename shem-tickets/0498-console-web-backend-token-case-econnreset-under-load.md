---
id: 498
title: "Console: the web backend's token case failed once under load with ECONNRESET, a pooled fetch after a blocking shem"
state: closed
kind: test
area: [console, tests]
assignee: console-token-keepalive
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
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
  `t486-load-old/integration/run-10.log` in that agent's scratchpad
  (`evidence/ticket-486/load-old-run-10.log.gz`).
- 2027-01-01: taken by console-token-keepalive from main e454b387e.
- 2027-01-01: failed first, deterministically. The plant held the event
  loop for 6 s, past the backend's 5 s keep-alive, as a slow blocking
  `shem` does (`Atomics.wait`). It sat right after the case's
  `dev.shem(["actors", "cart", "--json"])` and before its fetches. The
  token case failed, and so did the next case, which reuses the pool
  (exit 1, `evidence/ticket-498/fail-first.log.gz`):

  ```text
  TypeError: fetch failed
  Caused by: Error: read ECONNRESET
  Serialized Error: { errno: -54, code: 'ECONNRESET', syscall: 'read' }
  ```

- 2027-01-01: the fix. The case's three `shem` calls are now
  `shemAsync`. With the plant turned into a 6 s wait that does not
  block, at the same place, all 4 cases passed (exit 0,
  `after-fix-planted.log.gz`). The same gap past the keep-alive fails
  when it blocks the loop and passes when it does not, which confirms
  the cause. The plant is then removed.
- 2027-01-01: the other files, checked. Two more integration files
  send their own fetches, on pooled connections, between blocking
  `shem` calls. They now use `shemAsync`: `web-backend.test.ts`'s
  `keysOf` (8 sites) and `loading.test.ts`'s `keyOf` (2). Left alone:
  - `tui/keys.test.ts`: its `shem` calls come before the first fetch
    and after the last;
  - `tui/actors.test.ts`: it only reads, and the core client resends a
    read lost before any answer;
  - `first-slice.walk.ts`, `invoke.walk.ts` and `parity.test.ts`: their
    own fetches have no blocking `shem` between them on a pooled
    connection. The walks' other requests are the browser's.
- 2027-01-01: tiers, under decision 1126 (test files only), each its own
  step on the machine's lock. `--changed origin/main` chose integration
  on the 3 files and passed in 24 s (exit 0). Unit passed in 8 s (exit
  0). `--repeat integration 10` at 8 files under
  `taskpolicy -c background` passed 10 of 10, in 187 to 266 s each
  (exit 0, `evidence/ticket-498/load-10/`). Closed.
- 2027-01-01: decision 1203's CI line, added by the console lead:
  Console run 53157837809 on jdegoes/shem 73a0268, the first green
  run at or after this ticket's sync f67db5c, all 8 jobs green.
