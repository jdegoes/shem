---
id: 466
title: "Golem: one SHEM_GOLEM_KEEP_LOG path for a run of several parts keeps only the last part's log"
state: closed
kind: bug
area: [harness, provider-golem, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: [1067]
resolution: fixed
closed_by: null
---

## Problem

`npm test` (`scripts/per-part.mjs`) runs each server part on a fresh
server through `golem-server.mjs`. Each server copies its log to
`SHEM_GOLEM_KEEP_LOG` when it stops. Given one path for a run of
several parts, every part wrote to it in turn, and only the last
part's log was left.

Ticket 289's run (setup,shared,deploy, 2026-12-31 16:44 to 18:24 EST)
lost the shared part's server log that way: the shared part's server
stopped answering (http-trigger-at hung, then await-dropped's probe
went unanswered), and the kept file, rewritten by the deploy part,
started at 23:03Z. Only the failed run's own folder still held the
stall. Those are the hangs tickets 452 and 455 chase.

## Fix

In a run of several server parts, `per-part.mjs` gives each part its
own kept log: the part's name goes before the file's extension
(`golem-server.log`: `golem-server-shared.log`,
`golem-server-deploy.log`; `keepLogOfPart` in `scripts/keep-log.mjs`).
A run of one server part keeps the path as given, so the many scripts
that run one part with their own path are unchanged.
`node scripts/per-part.mjs --keep-logs` prints each server part's path
and runs nothing.

## Check

`scripts/keep-log-check.mjs`, in the setup part: for the parts
setup,shared,deploy, shared and deploy each get their own path, the
part named; latency alone keeps the path as given; and the server
parts are started with that environment. It failed first on main's
`per-part.mjs` ("per-part.mjs has no --keep-logs: every part is given
the one path"). Its new mutant `one-path-for-all` (every part given
the path as given) is caught.

## Log

- 2026-12-31: filed and fixed (agent a823; the coordinator: fix it,
  fail-first, small), from aaa7914's report on ticket 289's run.
