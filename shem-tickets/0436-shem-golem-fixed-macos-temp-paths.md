---
id: 436
title: "shem-golem: fixed macOS temporary paths break its harness on Linux"
state: open
kind: bug
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: [1125]
resolution: null
closed_by: null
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
- shem-golem's `npm test` and `npm run properties` exit 0 on this
  machine. The harness also starts a throwaway server in a Linux
  container (as shem-console's `scripts/linux-test.sh` runs one), with
  its log kept.
- shem-golem's README says where the harness keeps its directories and
  how to override them, per AGENTS.md.

## Log

- 2026-12-31: filed by the console's lead from ticket 435's finding, at
  the coordinator's request (its own ticket, under the scope rule).
