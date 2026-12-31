---
id: 410
title: "Console TUI: the untrusted-text integration test sits on \"Loading actors…\" on CI"
state: closed
kind: bug
area: [console-tui, tests]
assignee: agent
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: fixed
closed_by: null
---

## Problem

Console run 52898459322 on jdegoes/shem (commit 8b87fcd, tickets 336
to 338 on main) failed `npm test` on macos-15-intel only. The other
three runners passed, and so did the next run on macos-15-intel
(52901396621, c121fec). The failing test was
`test/integration/tui/untrusted.test.ts`, "a connection named with
every class, from the project's file, opens escaped through the host's
start" (3164 ms):

```text
Error: OpenTuiPlay.expect(text /5 actors/).toExist(): nothing matches; elements:
  <box>0 actorsLoading actors…
  <text>0 actors
  <text>Loading actors…
```

Run 52902814117 (7e3d567, decision 954 on main) failed the same test,
with the same elements, on macos-15 (337 s into the integration tier),
while macos-15-intel passed. So it is not one runner's.

The list never left "Loading actors…". That is the symptom ticket 396
fixed, where tests now wait on real IO with `settledIo`. So the likely
cause is a path that `settledIo` doesn't cover: the host's start, a
connection from the project's file, or the first list read. Until it is
shown otherwise, this is a race, not a slow machine.

## Expected

The test waits on the real event that fills the list, never on time,
and passes under load.

## Plan

- Reproduce it locally under the load that triggered it: CPU throttling
  (for example `nice -n 19` with a second `npm test` beside it), or the
  test repeated in a loop beside a second run, until it fails.
- Find the wait that doesn't cover the list's first read, and fix the
  race. Add no retries and lengthen no timeouts.

## Done when

- The failure reproduces locally, recorded in the Log with its command.
  After the fix it does not, over the same number of repeats.
- A test, or a planted case, shows the uncovered path waited on.
- The console's `npm test` and `npm run properties` pass, and so does
  a Console CI run on all four runners.

## Log

- 2026-12-31: more hits, all with the same frame. Run 52905950683
  (072bde7, macos-15-intel) failed it in `untrusted.test.ts` and in
  `tui/frame.test.ts` ("slots other tickets fill"). A local `npm test`
  on macOS, at about 00:35, failed `tui/frame.test.ts` ("the
  connection's name and URL…"). Its frame showed `◐ stale`,
  `◌ connecting` and "0 actors / Loading actors…".
- 2026-12-31: reproduced. The command was the one test,
  `nice -n 19 npx vitest run --project integration <file> -t "project's
  file"`, in a loop on an untouched copy of the file. Beside it ran four
  loops of the whole integration tier (`vitest run --project
  integration`, nice 19) and 64 `yes` burners at nice 19. It failed
  1 of 16, then 1 of 40, each with the CI frame. With a throttled
  Chromium run also on the machine, the untouched copy and the fixed
  file ran side by side, 100 repeats each. The copy failed 22 of 100;
  the fixed file failed 0 of 100.
- 2026-12-31: the cause. The two files that failed were the only
  integration files whose expects ran with no `settledIo`. Their first
  `expect` read the frame drawn before the first list read answered.
  That read goes through the host's start, the project file's
  connection and the TUI's client Layer, and it outlasts a step's
  settle. The frame is the one before the answer, not a failed load. A
  failed first read sets the connection `lost` and draws the failure
  in place of "Loading actors…". The list then keeps that failure until
  `R`, while the counts refetch every 30 s.
- 2026-12-31: fixed. `untrusted.test.ts` and `tui/frame.test.ts` wait
  with `settledIo` before every read that follows real IO: the first
  list read, Escape back to the list, `R` after the server stops.
  `test/integration/settled.test.ts` gains a planted case for this
  path. A connection from the project's `.shem/console.json`, on the
  gated variant, is opened through `startFrom`, with every answer held
  400 ms. After a bare settle the first list read is still in flight
  and the frame says "Loading actors…"; `settledIo` waits for it, and
  the list shows 5 actors.
- 2026-12-31: the same frame showed a wrong word. Before Shem first
  answers, the live indicator said `◐ stale`, but nothing is stale
  when there is no data yet. `liveOf` now gives `◌ connecting` for the
  initial connection state, on both hosts. In the TUI's header it is
  plain, not a caution. `test/unit/frame.test.ts` checks the initial
  atom. The guide and the website's CLI page name the word.
