---
id: 396
title: "Console tests: steps read the view or a tail before real I/O has answered, on a slower machine"
state: closed
kind: bug
area: [console, tests]
assignee: console-ci
created: 2026-12-30
updated: 2026-12-30
decisions: [916, 935]
resolution: fixed
closed_by: 2b8e0ef91
---

## Problem

Console run 52852606054 on jdegoes/shem stopped at the integration tier
on macos-15, macos-15-intel and ubuntu-24.04-arm. These runners are
slower than John's Mac. Four causes, all in the tests, none in the
console:

1. **A step's settle returns before the fetch.** `TestHost.settle`, which
   each Play step runs, gives a pending fetch three quiet macrotasks and
   then returns with it still in flight (its own doc: "Drive work that
   outlasts the macrotask grace from the test"). A fetch to the
   fixture's `shem dev` outlasted that grace. `expect` then read the
   frame drawn before the answer, `0 actors · Loading actors…` and
   `"rows": []`, and failed at once (40 ms). Failed:
   - `harness.test.ts`: `HtmlPlay.expect(text /"loaded": true/)`;
   - `tui/first-slice.test.ts` and `tui/frames-start.test.ts`:
     `OpenTuiPlay.expect(text /5 actors/)`.
2. **A fixed wait for a tail.** `commands.test.ts` started
   `shem events … --limit 2`, slept 1.5 s, made one call, and waited for
   the CLI to exit. On Intel the CLI took longer than 1.5 s to start and
   subscribe, so it missed the only call and waited until the test's
   60 s timeout (`TestTimeoutError: 60000ms`). The client's tail tests,
   in `shem-client.test.ts` and `first-slice.test.ts`, had the same
   shape with 300 ms.
3. **A blocked event loop beside a pooled connection.** In
   `shem-client.test.ts` the read test called `dev.shem`
   (`execFileSync`) between the client's fetches. That blocks the
   test's event loop for the CLI's run. Two runs back to back, `shem
   inspect` and the next type's `shem actors`, took over 5 s on Intel,
   longer than the server's keep-alive timeout. The server closed the
   client's pooled connection. The blocked loop read no close, and the
   next fetch went out on the dead socket: `ShemError … read
   ECONNRESET`. Reproduced on this Mac with a Node server in another
   process: a fetch, `execFileSync("sleep", ["7"])`, then a fetch is
   reset. At 3 s, 4.5 s and 5.5 s it is not.
4. **`document.fonts.ready` before a face loads** (web tier, seen here
   under load: `the bundled faces load: expected [ false, true, true ]`).
   `fonts.ready` waits only for loads already started, and it resolved
   before Inter's load had begun.

## Expected

Each step waits on the signal that the work is done, not on a fixed time
or a grace period, and the tests pass on CI's runners.

## Plan

1. `test/fixture/settled.ts`'s `settledIo` settles again, with a real
   10 ms wait between settles, until no fetch or Command is in flight on
   the host. It dies after 30 s naming what is still pending. The tests
   that mount a view over the real fixture call it after the mount and
   after each key that starts I/O.
2. The tails get a call each half second until they end. A tail gives
   no signal that it is listening, and the test's evidence is the tail's
   own output. The client's tails drop events until a call's invoke, so
   a tail that starts listening partway through a call still ends on a
   whole one.
3. `Dev.shemAsync` runs the CLI without blocking the loop. The
   integration tests that mix it with in-process fetches use it. The
   sync `dev.shem` says why it is not for such tests.
4. The walk loads each face by name (`document.fonts.load`) and checks
   that it loaded.

## Done when

- **Integration** (`test/integration/settled.test.ts`): over the real
  fixture, with each fetch held 400 ms, a bare settle returns with the
  list's fetch in flight and the view still loading. `settledIo` waits
  for the fetch, and the view shows the five actors. That is the CI
  failure, made to happen on any machine, with its fix.
- `npm test` in `code/shem-console` passes on this Mac, under load (two
  runs at once), and in `scripts/linux-test.sh`.

## Log

- 2026-12-30: filed and fixed from Console run 52852606054 (ticket 335).
