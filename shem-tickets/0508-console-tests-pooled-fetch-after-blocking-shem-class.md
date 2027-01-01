---
id: 508
title: "Console tests: no fetch reuses a pooled socket that a blocking shem call let go stale"
state: closed
kind: test
area: [console, tests]
assignee: console-no-keepalive
created: 2027-01-01
updated: 2027-01-01
decisions: [1260]
resolution: fixed
closed_by: null
---

## Problem

Ticket 498 found that a test which calls the fixture's blocking
`dev.shem` between fetches can hold its event loop past the server's
5 s keep-alive. The next fetch then reuses a socket the server has
closed and fails with `read ECONNRESET`. 498 fixed three files.

The hazard is a class. On main e9fa8564d, the blocking `dev.shem([` is
still called in `commands.test.ts` (8 times), `dialog-frame.test.ts`
(2), `parity.test.ts` (2), several TUI integration tests and frames,
and some web walks. Any of them that fetches on a pooled connection
after a blocking call can fail the same way under CI load. The coordinator
found this when it checked 498.

## Expected

No console test can reuse a pooled socket that has gone stale, in the
files that exist now and in files added later.

## Plan

- Preferred, one change in one place: stop the tests' fetches from
  keeping connections alive. `test/fixture/shem-dev.ts`'s `fetchOnce`
  and `invocations.walk.ts` already send `connection: close`. Tests
  also call `fetch` directly, so the fixture alone may not reach every
  fetch. If it does not, use a setup file for the integration and
  system projects that turns keep-alive off for the process's fetch.
- Fallback: a unit guard that fails when a test file both fetches (or
  uses a fixture that fetches) and calls the blocking `dev.shem`.
- Leave `shemAsync` as the rule for new tests, as the README says
  since 498.

## Done when

- Fail-first: 498's planted case, a 6 s `Atomics.wait` after a
  blocking `dev.shem` and before the next fetch, is kept as a planted
  test. It fails with ECONNRESET before the change and passes after it,
  with no change to that test's calls.
- The changed projects' tiers pass through the runner
  (`--changed origin/main`), each run its own step with an exit file.
- The README's note on `shemAsync` says what now guards the class.

## Log

- 2027-01-01: filed by the console lead from the coordinator's check
  of 498 on main e9fa8564d.
- 2027-01-01: the preferred plan, decision 1260.
  `test/fixture/no-keep-alive.ts` wraps the process's `fetch` so each
  request sends `connection: close` (and `keepalive: false`, Bun's
  switch). It is a `setupFiles` entry of every vitest project but unit
  and the frames' `--preload` in `test/system/tui/run.mjs`. It reaches
  the test's own fetches and the fixture's, and also the core client's
  and the web backend's when they run in the test's process. A probe
  of four fetches to one server opened 2 sockets under Node and 1
  under Bun before the change, and 4 under each after it.
  `keep-alive.test.ts` (ticket 398) is about a pooled connection, so
  it uses the runtime's own fetch (`fetchPooled`).
- 2027-01-01: fail-first. The planted
  `test/integration/stale-socket.test.ts` makes two cases. Each one
  fetches, calls the blocking `dev.shem`, holds the loop 6 s with
  `Atomics.wait`, then fetches at once. The first goes to `shem dev`,
  the second to the web backend in the test's process. Before the
  setup file, through the runner (`--changed origin/main`, exit 1),
  the web-backend case failed with 498's error: `TypeError: fetch
  failed / Caused by: Error: read ECONNRESET` (errno -54). The case to
  `shem dev` passed; whether that one resets is a race in the client
  (ticket 398). `evidence/ticket-508/fail-first.log.gz`.
- 2027-01-01: the first run after the change failed
  `tui/host.test.ts`'s dropped-connection case ("0 actors"). Its test
  proxy passed the request's `connection: close` on to `shem dev`,
  and the dev front answered with its version's
  `connection: keep-alive`. The next request on that socket got a bare
  400. That Shem bug is ticket 509. The proxy now drops hop-by-hop
  headers both ways, as RFC 9110 7.6.1 requires of any HTTP proxy.
  That is correct on its own terms, does not depend on 509's fix, and
  stays after it lands. The file passed 6 of 6.
- 2027-01-01: tiers, under decision 1126. The change to
  `vitest.config.ts` chose every tier. `--changed origin/main` ran as
  its own step on the machine's lock and passed (exit 0). Unit took
  9 s; integration took 53 s, 185 passed; web 159 s; tui 103 s; parity
  34 s; acceptance passed. `evidence/ticket-508/changed.runner.txt`
  and `changed.log.gz`. Closed.
- 2027-01-01: rebased onto main 289f26425 (ticket 497, which adds a
  web walk and changes `src/web`, both reached by the setup file), so
  rerun under decision 1203. `--changed origin/main` ran as its own
  step and passed (exit 0): unit 9 s, integration 55 s, web 163 s
  (119 passed), tui 126 s, parity 35 s, acceptance.
  `evidence/ticket-508/rebased.runner.txt` and `rebased.log.gz`.
- 2027-01-01: CI, added by the console lead (decision 1203): the first
  green console run after this landing is run 53188815595 on Shem
  84fd0a3 (main c4a0a0436, which has this landing), with all 8 jobs
  green, Intel properties included. It was held while the two red Intel
  Firefox runs (7c2c76a, 938d2ec) were looked into. Those reds came on
  code that this run later passed, so they are intermittent and tracked
  in ticket 549, not caused by this landing.
