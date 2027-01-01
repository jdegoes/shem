---
id: 490
title: "Golem: the pool part's run-agents-seen failed on main, a page of the agent listing unanswered in 30 s"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-a823b6689371f217e
created: 2027-01-01
updated: 2027-01-01
decisions: [1085]
resolution: fixed
closed_by: decision 1085
---

## Problem

Ticket 481's chunk p1 ran the pool part alone as its control, on main
4d8006d8b, on a fresh Golem server of its own
(`SHEM_GOLEM_PARTS=pool node scripts/per-part.mjs`, under the suite
lock, 03:18 to 04:04). Every check of the part passed but one:

`not ok - run-agents-seen: the listing of
01a2d054-2150-7ab3-88bb-8c73bd64e5cb got no answer: TimeoutError: The
operation was aborted due to timeout`.

`scripts/run-agents.mjs` lists the run's agents at its end, a page of
500 at a time (`/v1/components/<id>/workers/find`, `precise: true`),
each page bounded at 30 s; one page took longer. The part makes many
agents (its peak RSS was 46.9 GiB, worker-pool's checks adding 22 GiB),
and the server's 1-minute load average was 10.4 to 42.2 over the run
(mean 17.8), other trees' suites running. So load or the listing's
size is suspected: unverified. Ticket 322 (closed) was this script's
earlier bound.

- The run's output:
  `/Users/john/.tmp/t126-logs/pool-490/control.out` (line 9032).
- Its server log:
  `/Users/john/.tmp/t126-logs/pool-490/control-server.log.gz`.

## Expected

The pool part's listing at its end answers within its bound on main, or
the bound is set from a measure of a page's time at the part's size.

## Plan

- Read the server log for the listing's requests at the run's end: how
  long each page took and how many agents it returned.
- Measure a page's time on an unsaturated run of the pool part, then
  fix the bound or the listing from that measure, with its check.

## Done when

- The cause is named from the logs and measure, and the pool part's
  control passes run-agents-seen. Ticket 481's pool chunk waits on this
  ticket.

## Read: the control's listing

The control's server log has the listing's executor calls
(`get_workers_metadata`) at the run's end. After restart-check's second
restart the server retried `NoActiveShards` at 09:01:23Z. Then came 14
calls of 1.1 to 6.3 s each, and a last one of 28,533 ms at 09:02:26.
Earlier listings in the run, 08:58 to 09:00, took 1.3 to 6 s a call.

## Measured: page time against agents (lg1)

`list-growth.mjs` ran alone under the suite lock on a fresh, restartable
server with 128 GiB usable for agents. It made durable counters through
the router, 16 at a time, and listed after 1000 and after 4000 of them.
The server reached Golem's memory limit (137 GB RSS) at 12:37Z, before
the 1000th counter, and stayed there, so every number below was
measured at the limit. Counter creations then failed steadily near
counter 6870, and the run was stopped by its own PIDs.

| Listing | Agents | Pages | Full pages (ms) | Last page (ms/agents) |
| --- | --- | --- | --- | --- |
| after 1000 counters | 1900 | 4 | 10,134 to 11,623 | 28,760/400 |
| again | 1900 | 4 | 10,124 to 13,536 | 23,825/400 |
| after 4000 counters | 6954 | 14 | 9300 to 11,806 | 59,747/454 |
| again | 6954 | 14 | 8619 to 21,847 | 88,950/454 |

- **Where the time goes.** The executor's own `get_workers_metadata`
  durations match the client's page times to the millisecond, so the
  time is inside Golem.
- **Full pages.** Within a full page the executor opens each agent's kv
  database in turn (one "DB migration" record per agent), with gaps of
  up to 15.7 s between them.
- **The last page's stall.** After its last record, the last page is
  silent: 10.0, 8.4, 28.0 and 39.3 s before it answers.
- **Cause: unexplained, Golem's to diagnose.** The stall may come from
  memory pressure. It is recorded as an observation in G60 (John's
  folder), with lg1's evidence.
- **Shem's side.** The 500s the router answered in this run, such as
  counter 6870's after 57 s, went to ticket 489.

## Fix: the listing judged by progress (decision 1085)

A page of the listing has no wall bound of its own. Golem's time for a
page at a run's size is Golem's own and unexplained, and the 30 s
bound failed the pool part's look on main.

- **Progress lines.** `scripts/run-agents.mjs` says each page answered
  on stderr, as a progress line (`# run-agents: <component>: page <n>
  answered, <k> agents so far, in <s> s`). Nothing else speaks while a
  page is awaited.
- **Deadline for silence.** Each look (snapshot, types, seen) runs under
  `scripts/progress.mjs` at test.sh's hang guard, in test.sh and in
  `scripts/seen.sh`.
  - A page that is never answered leaves the look silent. It fails as
    hung at the deadline, so a server that answers nothing is a
    failure, not a wait.
  - A slow page that is answered passes.
- **Cursor.** A page that answers its own cursor as the next fails at
  once.
- **The check.** `scripts/run-agents-check.mjs --mutants` runs in the
  setup part.
  - Cases: `slow-page-answers` (a page after 31 s), `page-progress`
    (pages of half the deadline each, longer in all than the deadline),
    `unanswered-fails`, `cursor-stuck` and `refused`.
  - Mutants: `page-bound`, `silent-pages`, `heartbeat` and
    `cursor-unchecked`, each caught.
