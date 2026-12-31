---
id: 412
title: "Console tests: the fixture-leak check finds a shem dev folder still present under load"
state: closed
kind: bug
area: [console, tests]
assignee: agent
created: 2026-12-31
updated: 2026-12-31
decisions: [944]
resolution: fixed
closed_by: null
---

## Problem

In ticket 340's mac `npm test` (2026-12-31, the console-tui-host
worktree, beside a Docker Linux run), ticket 402's check failed:

```text
test/integration/fixture-leak.test.ts > a fixture's shem dev dies with its
owner (ticket 402) > an interrupted run (SIGINT to the runner) leaves no
shem dev, no version and no ports file
- []
+ [ "folder /Users/john/.tmp/shem-console-dev-9ovfVo" ]
 ❯ nothingLeft test/integration/fixture-leak.test.ts:64:10
 ❯ test/integration/fixture-leak.test.ts:91:9
```

The file passed 7 of 7 run alone. Under load, either the fixture's
cleanup of its `shem dev` folder can be outrun by the runner's exit
after SIGINT (a real leak), or the check reads before a cleanup that
is still under way. Both are races, so this is not a flake.

## Expected

After SIGINT to the runner, the folder is gone once the run has
exited, and the check waits on the run's exit and its cleanup, never
on time.

## Plan

- Reproduce it: the file repeated beside a second `npm test` or at
  `nice -n 19`, until it fails. Record the command and the count.
- Find whether the folder outlives the run (fix the fixture's cleanup
  on SIGINT) or the check is early (wait on the real event). Add no
  retries and lengthen no timeouts.

## Done when

- The failure reproduces locally, recorded in the Log; after the fix it
  does not, over the same number of repeats.
- The console's `npm test` and `npm run properties` pass.

## Log

- 2026-12-31: the SIGINT case alone, `nice -n 19 npx vitest run
  --project integration test/integration/fixture-leak.test.ts -t "SIGINT
  to the runner"`, in a loop. Beside a full `npm test` it failed 0 of
  40. Under 64 `yes` burners at nice 19, two loops of the integration
  tier and a WebKit walk loop, it failed 0 of 40. Under 32 `yes`
  burners at nice 0, so that they outrank the test, it failed 1 of 40,
  with the reported "folder …/shem-console-dev-…" left behind.
- 2026-12-31: the cause. Two places remove a server's folder: the
  owner's exit hook (`hookExit` in `test/fixture/shem-dev.ts`) and the
  server's tether (`src/web/tether.mjs`). On SIGINT the owner's exit
  sends SIGTERM to the server's group and removes the folder at once,
  while the server is still stopping. A watched `shem dev` changes its
  folder for tens of milliseconds after SIGTERM, and a `shem serve`
  makes its store's folder whenever it takes the store (`holdStore`'s
  `mkdir -p`). A write after that removal can fail it with ENOTEMPTY,
  which also skips the rest of the hook, or can make the folder again.
  The tether removed the folder at exit only when the owner was gone
  by then. A server that finished stopping while its owner was still
  exiting left the folder for no one.
- 2026-12-31: fixed. The tether removes its folder on every exit,
  however the server was stopped: it is the last to write there. The
  owner's exit hook still stops every server, and its removal is now
  best-effort for each. A planted case in `fixture-leak.test.ts` uses
  `test/fixture/late-writer.mjs`, a tethered server that, on SIGTERM,
  waits for its folder to be removed and then makes it again. The test
  sends it SIGTERM and removes the folder, as an owner's exit does, and
  waits for its exit. On the old tether the folder outlives it every
  time; on the new one it is gone. That planted case is the fix's
  test. The natural counts only support it: under the nice-0 load the
  fixed code failed 0 of 40 against the old code's 1 of 40, which by
  chance alone would happen about a third of the time.
