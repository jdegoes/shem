---
id: 412
title: "Console tests: the fixture-leak check finds a shem dev folder still present under load"
state: open
kind: bug
area: [console, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: [944]
resolution: null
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
