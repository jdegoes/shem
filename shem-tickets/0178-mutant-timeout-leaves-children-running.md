---
id: 178
title: "A mutant killed at the harness timeout leaves its spawned children running: kill its process group"
state: closed
kind: bug
area: [tests]
assignee: a823b6689371f217e (after the core-judge landing, mx-land6)
created: 2026-12-27
updated: 2026-12-28
decisions: [834]
resolution: fixed
closed_by: decision 834
---

## Problem

The shared mutant runner (`code/shem/test/mutant-run.mjs`) runs each
control and mutant with `spawnSync` and a timeout. At the timeout it
kills only the process it started. Whatever that process spawned keeps
running, orphaned. Found in ticket 118's F2 dev run 3 (2026-12-27,
`/Users/john/.tmp/t118f2b`): Cluster's frozen-writer mutant
`lapse-by-time` timed out at 300 s. Twenty-five minutes later two of its
processes were still alive with parent 1:

- its child runner (`fencing-runner.js` on the check's SQLite file, port
  27008), using about 4% CPU;
- its holder (`node -e`, `BEGIN IMMEDIATE`), stopped with `SIGSTOP`
  (state `T`) and holding that file's write lock. A `SIGTERM` would wait
  for a `SIGCONT`, so only `SIGKILL` ends it.

Both were killed by pid with `SIGKILL` after their command lines were
checked. Leftovers like these load the machine under later runs, hold
ports and files, and can keep a lock a later run waits on.

## Fix

In the shared runner, start each control and mutant in its own process
group and, at the timeout and at its end, kill the whole group with
`SIGKILL`, as Golem's `grouprun.sh` does. Then check that no descendant
survives. A survivor is a harness error that names it.

## Checks

- A toy mutant whose run spawns a grandchild that ignores `SIGTERM` and
  outlives the timeout: with the fix, the grandchild is gone after the
  batch, and the batch reports the timeout as a harness error. Without
  the fix the check fails.
- The same with a grandchild stopped by `SIGSTOP`, as the holder was.

## Log

- 2026-12-27: filed by ticket 118's agent from F2's dev run 3; the
  coordinator assigned it to a823 after mx-land6, which already owns
  `mutant-run.mjs`, and not folded into mx-land6, whose verdict is
  queued.
- 2026-12-28: fixed as planned (decision 834). Each control and mutant
  runs under `code/shem/test/group-run.mjs`, in a process group of its
  own, killed whole with `SIGKILL` at its timeout and at its end, the
  kill waited out with no time of its own. It also looks at the run's
  descendants every second: one that left the group and still runs at
  the end is killed by pid, and is a harness error that names it.
  `code/shem/test/group-run-check.mjs` (core's `npm test`) runs a toy
  batch whose mutants leave a grandchild that ignores `SIGTERM`
  (GR-1), one stopped by `SIGSTOP` (GR-2), and one detached (GR-3, a
  third case beyond the plan). Each is gone after the batch, which
  reports a harness error. Its mutants `group-not-killed` (the runner
  as it was: GR-1, GR-2) and `survivors-ignored` (GR-3) each fail
  exactly their cases.
