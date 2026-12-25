---
id: 152
title: "Test runner: a compile cache shared by every run holds processes past their end under load"
state: closed
kind: bug
area: [tests]
assignee: agent
created: 2026-12-25
updated: 2026-12-25
decisions: [773]
resolution: fixed
closed_by: agent
---

## Problem

The shared test runner, `code/shem/test/run-file.mjs`, which runs
core's, Cluster's and Cloudflare's suites, gave every test process
`NODE_COMPILE_CACHE=<the machine's temporary folder>/node-compile-cache`.
This was one folder for every run on the machine
(`/Users/john/.tmp/node-compile-cache`), and it had grown to 10 GB in
525,420 files. Node writes a process's cache entries as the process
exits (`CompileCacheHandler::Persist` in `RunAtExitCallbacks`:
`rename` and `pwritev`). After a fresh build every entry is new, so
every process of the first wave writes. Under two suites' load those
writes held processes for minutes past their end, and the runner
reported them hung, with "event loop blocked".

This confounded every suite's verdict on this machine, including
ticket 113's comparisons of stage A against base.

## Evidence

- Two Cluster suites at once (`SHEM_TEST_COPIES=2`) on base 1ca44637,
  in a fresh second worktree: 69 files failed, with 134 HUNG lines,
  132 of them "event loop blocked".
- A base `ticket27-runner` was still alive 7 minutes after its run
  ended. `sample` showed its main thread in exit, in the cache
  (`/Users/john/.tmp/agent-a823-logs/two-base/29595-ticket27-runner.stack`):

```text
800 node::Environment::RunAtExitCallbacks()
  669 node::CompileCacheHandler::Persist()
    669 uv_fs_rename
      669 __rename
  107 node::CompileCacheHandler::Persist()
    6 pwritev
```

- Exit time of N processes started at once, each importing Cluster's
  build (`exit-bench.mjs`):

| Processes | Cache | Exit, median | Whole run, median |
| --- | --- | --- | --- |
| 48 | off | 13 ms (worst 50 ms) | 1,468 ms |
| 48 | cold folder | 108,762 ms | 110,242 ms |
| 48 | warm folder | 18 ms | 2,212 ms |
| 96 | off | 22 ms (worst 118 ms) | 2,546 ms |
| 96 | cold folder | 210,528 ms | 214,312 ms |
| 96 | warm folder | 22 ms | 4,982 ms |

- Cluster's full suite (width 28) under each option, as the
  coordinator asked: off, a folder of the run's own (under the run's
  temporary folder, removed at its end), and one per worktree
  (`node_modules/.cache`). The "hung" column counts processes held past
  their end:

| Option | Wall | CPU user / sys | Failures | Hung |
| --- | --- | --- | --- | --- |
| off | 527 s | 306 s / 144 s | 21 | 1 |
| the run's own | 799 s | 413 s / 204 s | 87 | 81 |
| per worktree, cold | 417 s (no summary) | 355 s / 178 s | not reported | 79 |
| per worktree, warm | 637 s | 367 s / 167 s | 26 | 1 |

A cache of the run's own is always cold, so it pays the exit cost on
every run. A per-worktree cache is cold after every build that changes
the code, which is when the suite runs. Even when warm, it is slower
than no cache at all.

## Fix

- The runner gives every test process `NODE_DISABLE_COMPILE_CACHE=1`
  (`compileCacheOf`). It removes any `NODE_COMPILE_CACHE` or
  `NODE_DISABLE_COMPILE_CACHE` it inherited (`withoutCompileCache`),
  so a shell's setting is not passed on. The cache is turned off, not
  left unset, because TypeScript's compiler turns it on in its
  temporary folder.
- No other runner sets a compile cache. A search of `code/` found
  `NODE_COMPILE_CACHE` only in `run-file.mjs`; Golem's and
  Cloudflare's scripts set none, and the Cloudflare suite runs through
  the same runner.
- `code/shem/test/compile-cache-gate.mjs`, run by code/shem's
  `npm test` before the build, runs the runner on a throwaway package.
  The runner is given a shared `NODE_COMPILE_CACHE`, as a shell would
  give it. The package's probe fails unless its cache is off or inside
  its own run. With `--mutants` the gate requires two mutants to be
  caught, and both are:
  - `machine-cache`: the machine's one folder, as before;
  - `inherited-cache`: the runner's own setting passed on.

## The old folder

The fix landed on main at 3da62811 (Shem sync fd2b2f9). After that,
`lsof +D /Users/john/.tmp/node-compile-cache` came back empty, and no
running process had `NODE_COMPILE_CACHE` in its environment. The
folder (10 GB) was then removed by its absolute path. During the
removal, builds made 1,581 new entries (15 MB) in it. TypeScript's
compiler turns the cache on for itself in the default temporary
folder, which is this one. These entries were checked the same way
and removed. The compiler will make the folder again on every build.
This is its own cache, for its own process only, not one given to a
test process, so the gate does not cover it.
