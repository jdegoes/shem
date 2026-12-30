---
id: 303
title: "A child's output judged at its exit can lose its last lines"
state: closed
kind: test
area: [core, provider-cluster, provider-golem, tests]
assignee: agent-a823b6689371f217e
created: 2026-12-28
updated: 2026-12-28
decisions: [877]
resolution: fixed
closed_by: null
---

## Problem

Node emits a child process's `exit` when the process ends, and its
`close` only once its stdout and stderr are read to their end. A
parent that judges the child's output at `exit` can miss the lines
still in the pipe. Cluster's `test/output-gate.ts` did, in run s143j
(2026-12-28): its hang guard's line, printed last, was lost, and its
mutant batch's control was a harness error, "output-gate hang guard
printed neither ok nor not ok" (ticket 143 fixed that one site).

The same shape stood elsewhere in code/:

- core: `test/output-gate.ts` (its checks' text, judged at exit) and
  `src/shem/cli/versions.ts` (a version that exits before serving
  fails with its first `shem:` line);
- Golem: `scripts/deploy-check.mjs` (the deploy's output, two sites),
  `scripts/golem-server.mjs` (a step run with `--watch`, its last
  lines and silence), `scripts/progress.mjs` (the command's last
  lines, its ok and not ok), `scripts/watch-moved.mjs` (the
  deploy's last lines in its failure) and `local.mjs` (its server's
  stderr, said with a failure to start).

## Expected

No parent judges a child's output before its pipes are read to their
end, and a gate keeps it so.

## Plan

Judge each on `close`. Add a static gate over core, Cluster,
Cloudflare and Golem that refuses an `exit` listener in a file that
reads a child's output, unless a table allows it with its reason.

## Done when

The seven sites judge on `close`; `code/shem/test/exit-output-gate.mjs`
passes, run first by core's `npm test`, and its mutants `exit-judged`
and `allowed-stale` are refused.

## Log

- 2026-12-28: the sites above switched to `close`. The gate allows 18
  `exit` listeners, each with its reason: waits for a process to be
  gone after its kill (Cluster's store and lock tests, Golem's
  server teardown), an exit code judged alone (core's and
  Cloudflare's `cli-init`), output inherited or written to a file
  (Golem's unwatched steps, its server's log), and two that only kill
  a group at its leader's end (Golem's `deploy-check.mjs` and
  `local.mjs`). The runner
  (`test/run-file.mjs`) reads its child's output from a file, and
  `test/mutant-run.mjs` from `spawnSync` (its `test/group-run.mjs`
  child inherits its stdio), so neither is in scope. Checked:
  `node test/exit-output-gate.mjs --mutants` (1146 files, both mutants
  caught).
- 2026-12-28 (the coordinator's amendment): `close` is made sure to
  come, not left to the hang guard. `scripts/deploy-check.mjs` runs each
  deploy detached, the leader of a process group of its own, as ticket
  178's `test/group-run.mjs` does. A hung deploy is killed whole at its
  limit, what a deploy leaves in its group is killed at its end, and
  every group is killed when the check exits or is signalled (with
  `golem.yaml` put back), so no grandchild holds its pipe. Golem's
  `local.mjs` judges its server on `close` too, and kills the server's
  group at its exit, so its `close` comes at once and a failure to
  start gives the server's own exit code.
