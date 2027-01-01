---
id: 436
title: "shem-golem: fixed macOS temporary paths break its harness on Linux"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent (branch console-golem-paths)
created: 2026-12-31
updated: 2027-01-01
decisions: [1125, 989]
resolution: fixed
closed_by: agent
---

## Problem

shem-golem's scripts name `/private/tmp`, a directory only macOS has.
On Linux every one of them fails, as the console's Golem tier failed on
CI (ticket 435): "EACCES: permission denied". This breaks any Linux
user who has Golem installed, not only CI. Found while fixing 435, on
main at 563555f57:

- `scripts/golem-version.mjs:22`: `SHIM_DIR`, the directory of the link
  `golem` to the declared binary, which every harness run puts first on
  `PATH` (decision 515).
- `scripts/golem-server.mjs:94`: `ROOT`, where each throwaway server's
  data directory is made, and the `shem-golem-failed/` folder its kept
  logs go to (line 35).
- `scripts/parallel.mjs:74`: the parallel runner's directories and its
  kept artifacts (`shem-golem-artifacts-<version>`, line 40).
- `scripts/lock-check.mjs:14`: the stand-in layout the lock check
  builds.
- `scripts/per-part.mjs:58` falls back to a bare `/tmp` when `TMPDIR`
  is unset. That fallback is fine on Linux, but it is a fixed path all
  the same.

Unverified: a fixed short root may have been chosen on purpose, because
macOS's `os.tmpdir()` is a long `/var/folders/...` path, and a Unix
socket path has a length limit. Check this before choosing the fix.

## Expected

The harness takes its directories from `os.tmpdir()`, or a `mkdtemp`
under it. Where a short path is needed, it uses a documented override,
not a fixed macOS path. It runs on Linux and macOS alike.

## Plan

- One helper in `scripts/` for the harness's root, used by every script
  above.
- Extend ticket 435's guard (`code/shem-console/test/unit/temp-paths.test.ts`)
  to shem-golem: a check in shem-golem's own `npm test` fails on any
  file under `src/`, `test/` and `scripts/` that names a fixed temporary
  directory. Share the pattern, not a second copy, if the packages can.
- Golem runs only on the harness's own throwaway server, as always.

## Done when

- **Test** (in shem-golem's `npm test`): the guard fails before the fix
  and names each line above. Planted lines (the macOS path, a quoted and
  a bare Unix path) are caught, and a `tmpdir()` path is not. It passes
  after.
- ~~shem-golem's `npm test` and `npm run properties` exit 0 on this
  machine.~~ Amended under decision 1049 (AGENTS.md, "Land a Shem ticket
  on the tests it reaches"): for `shem-golem`, the test files that
  cover the change run through the runner, not the whole live suite.
  The full suite runs on main. So these run on the branch, each exiting
  0:
  - the changed scripts' own checks: `temp-paths.mjs` (the guard),
    `golem-version.mjs --mutants`, `lock-check.mjs`,
    `keep-log-check.mjs`, `script-imports-gate.mjs` and
    `scripts-check.mjs`;
  - one server part through the runner (`SHEM_GOLEM_PARTS=setup,guard
    node scripts/per-part.mjs`), with `SHEM_GOLEM_KEEP_LOG` at an
    absolute path outside the repository (decision 1034), and the
    server's data directory checked for Unix sockets;
  - shem-console's `test/unit/temp-paths.test.ts` and its unit tier;
  - the website's `npm test`.
- The harness also starts a throwaway server in a Linux container (as
  shem-console's `scripts/linux-test.sh` runs one), with its log kept.
- shem-golem's README says where the harness keeps its directories and
  how to override them, per AGENTS.md.

## Log

- 2026-12-31: filed by the console's lead from ticket 435's finding, at
  the coordinator's request (its own ticket, under the scope rule).
- 2026-12-31: taken on branch console-golem-paths, from main
  985319802.
  - **Unix sockets, checked first.** The harness opens none. A
    throwaway server on macOS (root `/Users/john/.tmp`) ran
    `find -type s` over its directory and `lsof -U` over its process
    group: no socket file, and its Unix sockets are anonymous
    socketpairs with no path. On Linux (root `/tmp`) neither the
    directory nor `/proc/net/unix` has a socket path. So no socket
    length limit applies, and the root is `os.tmpdir()`, with no short
    fixed path (decision 989).
  - **The fix.** `scripts/temp-root.mjs` is the one root:
    `os.tmpdir()`, or `SHEM_GOLEM_TMP` when it names an absolute
    directory that is there already (else refused, exit 2). All five
    sites read it, as do the two that read the same folders:
    `keep-log-check.mjs` and `code/test-all.mjs`. `golem-version.mjs`'s
    `SHIM_DIR` became `shimDir()`, so a bad override is refused, not
    thrown at import.
  - **The guard.** `scripts/temp-paths.mjs` runs in setup, with its
    planted lines and the root's cases. On 985319802's `src/` and
    `scripts/` it failed (exit 1), naming 13 lines: each one above,
    plus `keep-log-check.mjs:4, 25, 26` and the comments that named
    the path. It passes on the branch (248 files). shem-console's
    `temp-paths.test.ts` now imports its pattern (4 of 4 pass).
  - **Runs** (evidence in `code/shem-golem/evidence/golem-temp-root/`):
    - the changed scripts' own checks each exit 0: `temp-paths`,
      `golem-version` and its `--mutants`, `lock-check`,
      `keep-log-check`, `script-imports-gate`, `scripts-check`;
    - macOS, `SHEM_GOLEM_PARTS=setup,guard node scripts/per-part.mjs`
      under shem-golem's lock, KEEP_LOG at an absolute path outside the
      repository: setup ok (465 s), guard ok (114 s), exit 0. After
      the rebase onto 385c3439a (main had changed `test.sh`), the
      first try failed typecheck because this worktree's Shem dist was
      stale (`runUnendedWords` missing). With Shem rebuilt, setup was
      ok (450 s) and guard ok (111 s), exit 0;
    - Linux, Docker ubuntu 24.04 with Golem 1.6.5's
      aarch64-unknown-linux-gnu binary and TMPDIR unset: the root is
      `/tmp`, the guard passes, and `golem-server.mjs` starts and stops
      a throwaway server, exit 0. The first try failed only the
      dependency gate (`git diff HEAD` in an uncommitted copy). It is
      kept as `*-1-no-commit`;
    - the website's `npm test`: 42 pages, 0 broken links, exit 0.
  - **Console tiers** (the coordinator's choice, its message on
    2026-12-31: `--changed` over-selects for golem's evidence and
    docs, but golem-server.mjs and test.sh reach the golem tier):
    unit, then `--repeat "golem actor detail" 1`, then
    `--repeat integration 1`, on the default lock. They are queued for
    the coordinator's announcement.
  - **Main merged** at 3a9d60a6f (one conflict, DECISIONS.md, both
    kept). The files both sides changed are docs only: code/README.md,
    README.md and DECISIONS.md. Main's `decision-numbers.test.ts` gives
    980 to 989 to ticket 197, so it now names ticket 436 there too, the
    way decision 1022 added 418 to its block. It passes 2 of 2.
- 2026-12-31: the console tiers, at f739e0474 on the default lock, each
  exit 0:
  - unit: passed in 5 s;
  - golem actor detail: passed in 92 s. Its harness
    (`test/golem/detail.mjs`) keeps the server's log itself, under the
    root: `/Users/john/.tmp/shem-console-golem/`, with the server's own
    directory `/Users/john/.tmp/shem-golem-server-k0Jj3a`. The gz copy
    and the run's log are kept as `*-golem-actor-detail`;
  - integration: passed in 287 s. It starts no Golem server.
- 2026-12-31: main at 97a2dc61d merged. Main's decision 1067 (ticket
  466) had changed four of this ticket's files: `golem-server.mjs`,
  `per-part.mjs`, `keep-log-check.mjs` and `test.sh`. `per-part.mjs`
  conflicted on its imports, and both were kept (`tempRoot` and
  `keepLogOfPart`). README.md and DECISIONS.md conflicted, and both
  sides were kept. So the shared files' runs were repeated on the
  merge (decision 1051):
  - Shem rebuilt, and shem-golem's dependencies reinstalled. The
    installed `shem` predated its `./test-clock` export, so
    `script-imports-gate.mjs` failed until then;
  - the changed scripts' own checks, each exit 0: `temp-paths`,
    `golem-version` and its `--mutants`, `lock-check`,
    `keep-log-check`, `script-imports-gate`, `scripts-check` and
    `temp-root`;
  - shem-console's `temp-paths.test.ts` and `decision-numbers.test.ts`
    (6 of 6), and tsc;
  - `SHEM_GOLEM_PARTS=setup,guard node scripts/per-part.mjs` under
    shem-golem's lock, KEEP_LOG at an absolute path outside the
    repository: setup ok (475 s), guard ok (114 s), exit 0. Kept as
    `*-macos-guard-merged`;
  - shem-console's `--repeat "golem actor detail" 1`, since
    `golem-server.mjs` changed: passed in 58 s, exit 0. Its server log
    was kept under the root (`/Users/john/.tmp/shem-console-golem/`)
    and copied as `*-golem-actor-detail-merged`. Unit and integration
    reach none of the shared scripts, so they were not repeated.

  Every Done-when item has run, so the ticket is closed.
- 2027-01-01: main at f07f2d771 merged (DECISIONS.md conflicted, both
  kept). Ticket 481 had added a check to `keep-log-check.mjs`, a copy
  of `keep-log.mjs` outside a checkout, with a fixed `/private/tmp` in
  two lines: `mkdtempSync` and the child's `cwd`. The guard caught
  both (`temp-paths.mjs` exit 1, naming lines 69 and 74), the way
  it is meant to. Both now take the harness's root (`ROOT`, from
  `tempRoot()`). On the merged tree each exited 0, its code kept in an
  exit file:
  - Shem's build and shem-golem's `npm ci`;
  - `temp-paths`, `golem-version` and its `--mutants`, `lock-check`,
    `keep-log-check` and its `--mutants` (481's "outside a checkout"
    passes, and its `git-only-top` mutant is caught),
    `script-imports-gate`, `scripts-check` and `temp-root`;
  - shem-console's `temp-paths.test.ts` and `decision-numbers.test.ts`
    (6 of 6).

  No server part reruns: the only shared script is a check setup runs
  offline, and it ran here directly.
