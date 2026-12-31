---
id: 403
title: "Golem: SHEM_GOLEM_KEEP_LOG takes any value as a path, so \"1\" wrote 183 MB into the tree"
state: closed
kind: bug
area: [harness, provider-golem, tests]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-31
decisions: []
resolution: fixed
closed_by: null
---

## Problem

`code/shem-golem/scripts/golem-server.mjs` copies the server's log,
when the run ends, to whatever `SHEM_GOLEM_KEEP_LOG` names
(`copyFileSync(log, keep, ...)`). It does not check the value. The
README's line on the variable says only "Set `SHEM_GOLEM_KEEP_LOG` to a
path to keep that log".

Seen 2026-12-30, in ticket 146's run f146o. That run was launched with
`SHEM_GOLEM_KEEP_LOG=1`, meant as a flag. Each `golem-server.mjs` run
started from `code/shem-golem` copied its server log to the relative
path `1`, which made the untracked file `code/shem-golem/1` (183 MB).
The run's tree check then refused: "HOLD: HEAD or the tree changed
after the mutants". The value is read silently, so any value that is
relative or points inside the repository can write into the tree:
`1`, `true`, `server.log`, or a path under the checkout.

## Expected

`SHEM_GOLEM_KEEP_LOG` must be an absolute file path outside the
repository (the coordinator, 2026-12-31, decision 1034: the earlier
"folder" was a misstatement). Its parent folder must exist and, with
symlinks and `..` resolved, lie outside the repository's real git top
level; a value naming a directory, or a missing folder, is refused.
Any other value fails at startup, before the server starts, with a
message that quotes the value.

## Plan

- Check the value in `golem-server.mjs` at startup. Refuse a relative
  path, and refuse a path inside the repository: the repository is the
  git top level of the script's own checkout, and the comparison is
  made on resolved real paths. Exit with a usage error that names the
  value.
- The value stays a file: `parallel.mjs` passes
  `<run>/<id>-server.log`, and the landing scripts pass a file per run,
  so no caller changes (decision 1034).
- The README line on the variable says the same.

## Done when

- A test runs `golem-server.mjs` with `SHEM_GOLEM_KEEP_LOG` set to `1`,
  to a relative path and to a path inside the repository. Each run
  fails at startup with the value in its message, starts no server and
  writes nothing.
- An absolute file outside the repository still keeps the log.
- The README line describes the rule.
- It is a Golem harness change, so it lands with its own Golem full run.

## Log

- 2026-12-30: filed from f146o's hold (ticket 146). Ranked right after
  ticket 294 (the coordinator).
- 2026-12-31: on branch t403 (agent ae3e45). `scripts/keep-log.mjs`
  holds the rule and `golem-server.mjs` applies it before anything
  starts. `scripts/keep-log-check.mjs`, run in the setup part, refuses
  each case (`1`, a relative path, a path in the repository, a symlink
  into it, `..` back into it, a missing folder, a directory), each
  with exit 2, the value quoted, no server folder made and nothing
  written, and accepts an absolute file in a temporary folder: every
  line ok offline. Its mutant `check-removed` starts a server, so it
  runs in the landing's locked verdict.
- 2026-12-31: closed by its landing (agent ae3e45), whose locked
  verdict runs `keep-log-check.mjs --mutants` (check-removed caught) and
  Golem's full suite.
