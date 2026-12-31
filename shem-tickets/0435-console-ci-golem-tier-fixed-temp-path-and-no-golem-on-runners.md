---
id: 435
title: "Console CI is red: the Golem tier's fixed macOS log path, and no Golem on the runners"
state: closed
kind: bug
area: [console, tests]
assignee: the console's lead
created: 2026-12-31
updated: 2026-12-31
decisions: [1125]
resolution: fixed
closed_by: null
---

## Problem

Every Console run has been red since ticket 202 put the "golem actor
detail" tier into `npm run properties`, and no one reported it. The
coordinator found it on 2026-12-31. Run 52950426055 (dbb9179, the run
meant to close ticket 418) failed on three runners:

- **ubuntu-24.04 and ubuntu-24.04-arm:** `test/golem/detail.mjs:13`
  kept its logs at the fixed macOS path `/private/tmp/shem-console-golem`.
  Its `mkdirSync` failed with "EACCES: permission denied", 0 s into the
  tier.
- **macos-15:** "# golem-server: not ok - golem-version: the Golem
  binary /Users/runner/.tmp/shem-golem-1.6.5/bin/golem does not exist",
  then "no server log to keep (the server never started)", harness exit
  1. The runners carry no Golem.

Run 52963016284 (3027e11) is red on ubuntu-24.04-arm too.

The lead missed it because the lead's CI monitor printed only the runs
completed since its own start, and each time it was re-armed it took the
current list as already seen. A run that completed between an expiry
and a re-arm was never shown.

## Expected

- The tier takes its directory from `os.tmpdir()`, never a fixed path.
- On CI (`CI=true`), with no declared Golem binary, the tier says why
  and skips. Off CI, a missing binary stays a failure.
- A unit check fails on any test file that names a fixed temporary
  directory.

## Plan

- `test/golem/where.mjs`: `keptDir` (under `os.tmpdir()`, or
  `SHEM_CONSOLE_GOLEM_LOGS`) and `ciSkip`, which reads shem-golem's
  `versionRefusal` of `golemBin()`. `detail.mjs` uses both.
- Decision 1125 chooses the skip over installing Golem on the runners.
- `test/unit/temp-paths.test.ts`: the check, with planted lines.
- The lead's CI monitor keeps a file of the runs it has reported, so a
  re-arm never drops one.

## Done when

- **Unit** (`test/unit/temp-paths.test.ts`): no file under `test/`
  names a fixed temporary directory. It failed before the fix, on
  `detail.mjs` lines 4 and 13. Planted lines are caught (the macOS path,
  a quoted and a bare Unix path), and a `tmpdir()` path is not.
  `keptDir` and `ciSkip`'s four cases pass.
- **The tier, by hand:** with `CI=true` and a missing `GOLEM_BIN` it
  prints the skip and exits 0. Without `CI`, it fails with the harness's
  refusal, exit 1.
- `npm test` and `npm run properties` in `code/shem-console` exit 0.
- **CI:** the first finished Console run at or after the fix is green
  on all four runners (decision 1120). That run also closes ticket 418.

## Log

- 2026-12-31: filed and fixed by the lead at the coordinator's request.
  The unit check failed before the fix:
  `test/golem/detail.mjs:4: // server's log is gzipped into
  /private/tmp/shem-console-golem/...` and `test/golem/detail.mjs:13:
  const KEPT = "/private/tmp/shem-console-golem"` (1 failed, 3
  passed). It passes after it (4 passed). By hand, `CI=true
  GOLEM_BIN=/nonexistent/golem node test/golem/detail.mjs` printed
  "skipped on CI, which has no Golem server: the Golem binary
  /nonexistent/golem does not exist ..." and exited 0. With `CI` empty
  it printed the harness's refusal and exited 1. Logs now go to
  `os.tmpdir()`'s `shem-console-golem` (on the lead's machine, under
  `~/.tmp`).
- Not fixed here: shem-golem's own `SHIM_DIR`
  (`scripts/golem-version.mjs`) and its other harness roots are fixed
  macOS paths too, which breaks any Linux user with Golem. That is
  ticket 436.
- 2026-12-31: closed on Console CI run 53018316841 (jdegoes/shem at 061bd50,
  after this ticket's fix reached 9ac501a): green on all eight jobs, test and
  properties on ubuntu-24.04, ubuntu-24.04-arm, macos-15 and macos-15-intel.
  Its golem actor detail tier skipped on CI as designed, and the temp-path
  scan passed in unit everywhere.
