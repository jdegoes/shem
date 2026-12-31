---
id: 403
title: "Golem: SHEM_GOLEM_KEEP_LOG takes any value as a path, so \"1\" wrote 183 MB into the tree"
state: open
kind: bug
area: [harness, provider-golem, tests]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: []
resolution: null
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

`SHEM_GOLEM_KEEP_LOG` must be an absolute path to a folder outside the
repository (the coordinator, 2026-12-30). Any other value fails at
startup, before the server starts, with a message that quotes the
value.

## Plan

- Check the value in `golem-server.mjs` at startup. Refuse a relative
  path, and refuse a path inside the repository: the repository is the
  git top level of the script's own checkout, and the comparison is
  made on resolved real paths. Exit with a usage error that names the
  value.
- Today the value is a file, and `parallel.mjs` passes
  `<run>/<id>-server.log`. Moving to a folder changes every caller,
  including `parallel.mjs` and the landing scripts that pass a file per
  run. Make that change in the same commit as the check.
- The README line on the variable says the same.

## Done when

- A test runs `golem-server.mjs` with `SHEM_GOLEM_KEEP_LOG` set to `1`,
  to a relative path and to a path inside the repository. Each run
  fails at startup with the value in its message, starts no server and
  writes nothing.
- An absolute folder outside the repository still keeps the log.
- The README line describes the rule.
- It is a Golem harness change, so it lands with its own Golem full run.

## Log

- 2026-12-30: filed from f146o's hold (ticket 146). Ranked right after
  ticket 294 (the coordinator).
