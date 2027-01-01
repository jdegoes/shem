---
id: 508
title: "Console tests: no fetch reuses a pooled socket that a blocking shem call let go stale"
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
