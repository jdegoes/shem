---
id: 467
title: "Golem: in the latency part's shared server, calls end 409 interrupted after earlier files ran"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-a823
created: 2026-12-31
updated: 2027-01-01
decisions: [1081]
resolution: fixed
closed_by: decision 1081
---
## Problem

Ticket 392's landing check ran Golem's `latency` part
(`SHEM_GOLEM_PARTS=latency node scripts/per-part.mjs`), one server for
all its files in order: timer-prompt, interrupt-prompt, watch-new-call,
router-deleted, router-unconfirmed, await-watch, mid-call, wake-paths,
watch-events. It failed in 1493 s:

- `mid-call.mjs`: MC-1, 2, 4, 5, 6, 7, 8 and 10 ended 409
  `{"interrupted":true}`, after 50 to 69 s (MC-2 "answered 409 after
  62971 ms"; MC-7 "after 68944 ms"), where each must answer, or end
  `Unavailable` at the mid-call bound;
- `wake-paths.mjs` WP-1: "the call ended before its producer did, after
  16 elements: {"interrupted":true}";
- before them, `timer-prompt` (wake-ups 36 to 15884 ms late),
  `router-deleted` (still open 10210 ms after its router's deletion),
  `await-watch` (runs not started within 20000 ms) and
  `await-watch-reuse` (34 of 64 warm-up calls not answered 200: "Golem
  did not start an agent the call needs in time").

`mid-call.mjs` alone on a fresh server passes all 11 checks, on main
(af40273d5, ae3e45's mc-main, 12:35 to 12:40) and on 392 rebased (mc392,
13:42 to 13:47, `/Users/john/.tmp/agent-a823-logs/t425/mc392/mc-1.log`).
So the interruptions come from running after the part's earlier files on
one server, not from mid-call's code or 392's.

Evidence: `/Users/john/.tmp/agent-a823-logs/t425/l392b/latency.log`, its
server log `latency-server.log.gz` beside it (kept; no restart, no
panic, RSS 31.6 GiB, no oplog stall; the only interrupts it records are
21 `InterruptWorker`s on ShemHttp routers). MC-2's trace has its inbox
answer an interrupted end about 39 s in.

Not this ticket: the part's `tree-unwritten` failure in that run, a file
named `1` that the landing script itself wrote (`SHEM_GOLEM_KEEP_LOG=1`,
a path expected).

## To find

What interrupts a live call's router or inbox once earlier files have
run on the same server: Golem interrupting routers it holds idle (the 21
`InterruptWorker`s), a pool left full by earlier files
(await-watch-reuse's warm-up), or Shem taking a slow answer for a caller
gone. Then fix that, or say in the part why its files cannot share a
server.

## Investigation: ticket 289's shared part (from its kept log)

Ticket 289's run (setup,shared,deploy, 2026-12-31) stopped in the
shared part: `http-trigger-at` printed nothing after 22:38:17Z and was
stopped as hung at 8 min, then `await-dropped`'s probe went unanswered
for 60 s. Load was 7 to 10 on 32 cores. Its server log (the failed-run
folder `/Users/john/.tmp/t126-logs/r289b/failed-shared-2026-12-31T22-51-46-035Z-43054/server.log.gz`,
stripped copy `/Users/john/.tmp/agent-a823-logs/t452/shared.log`)
says:

- The server never stopped. It logged 900 to 1,700 records a minute to
  the end, and RSS held at 67 GB.
- Every router request makes an agent: 808 `create_worker` calls for
  811 requests begun, each a new `ShemHttp()[<uuid>]`.
- From 22:31Z each `create_worker` took 12 to 17 s (mean per minute),
  where it took 30 to 60 ms from 22:21 to 22:26Z. So the gateway began
  about two router requests a minute (`Begin http request handling`).
  The protocol check sends some 50 requests in sequence and prints only
  at its end, so it was slow past the hang guard, not hung. The probe's
  request, with its own agents to make, did not finish within 60 s.
- The time is SQLite's. A router request at 22:38:17.86Z made its
  agent's `kv-worker-<hash>.db` at 22:38:17.93Z. Two `CREATE TABLE IF
  NOT EXISTS _sqlx_migrations` statements on it were logged slow, at
  22:38:24.47Z and 22:38:29.52Z. The worker instance was created at
  22:38:33.14Z, and the call to the executor ended at 22:38:34.04Z
  (16110 ms). The log has 75 slow statements (1 s or more, up to
  5.6 s): `CREATE TABLE`, `PRAGMA journal_mode = WAL`, and reads of
  `kv_storage`, in bursts at 22:00Z and from 22:30Z.
- The server held about 2,500 SQLite databases open (the hang capture's
  `lsof`: 7,613 files, mostly each agent's oplog, blob oplog and kv
  databases with their WAL and SHM files) and 2,426 threads. Its stack
  sample is mostly threads waiting, with `pwrite` and `fsync` the
  busiest calls.
- Ticket 405's rows ran the same shared part (14:40 to 15:30 EST the
  same day) and passed: one slow statement in the whole log, and
  `create_worker` 30 to 140 ms (mean per ten minutes, max 1.7 s).

Inference, later measured (next section): what made the creates slow was
disk sync time, not Shem's code or CPU. Each new agent creates SQLite
files whose setup statements wait on `fsync`. The slow statements come
in bursts at a load of 7 to 10, when other suites (Cluster's and core's
at full width, SQLite-heavy) shared the disk; 405's run passed on a
quiet disk. Shem's part is the cost it asks of that: one new agent, so
new databases, for every router request. Still to find: whether the 409
interrupted ends in the latency part (above) and ticket 452's latch call
come from the same creates (a session the client gives up on is cleaned
up by `InterruptWorker`: `http_session/mod.rs` in Golem's worker
service), and what is answered 409 there.

The router is ephemeral already (`ShemHttp`, `mode: "ephemeral"`), one
per request as Golem makes every HTTP-mapped ephemeral agent; Golem
refuses durable HTTP routers (decision 414). So Shem cannot remove the
per-request agent. Golem 1.6.5 still creates SQLite databases for an
ephemeral agent (its `kv-worker` database, an `ephemeral-blob-oplog`),
and keeps finished agents' databases open. That is Golem's: bug report
G78 (`~/Documents/golem-bug-reports-2026-12-16/G78-agent-creation-waits-seconds-on-sqlite-setup.md`,
not sent), with no workaround in Shem.

## Measured: Golem creates agents one queue at a time (ticket 492)

Two measurements, each on a fresh throwaway server, alone under the
suite lock (`/Users/john/.tmp/agent-a823-logs/t467/`, scripts
`create-growth.mjs` and `create-conc.mjs`). Each request is a router
request naming no actor, so its router agent is the only agent made.

- `cg1`: 1,500 requests one at a time. The answer time stayed at 77 ms
  from the first batch to the last. Each finished router agent stayed
  resident with about 16 SQLite files and 6 threads, up to about 950
  agents: 16,820 SQLite files and 6,445 threads open at the end. So the
  held databases alone do not slow a lone request.
- `cc1`: C requests in flight. Throughput went from 13.3 a second at
  C = 1 to 34.8, 41.7 and 38.3 at 4, 16 and 64. The median answer grew
  from 67 ms to 1598 ms, with the server on at most 5 of 32 cores.
  `cc2`, on a busier disk, capped at 15 a second. Its stack sample at
  64 in flight has about three threads waiting all the time on SQLite's
  process-wide locks, against almost none at 1.

So the cause is Golem's: it creates agents as if through one queue, near
40 a second here and fewer when the disk is busy. Every HTTP call pays
one agent creation under decision 414, so Shem-on-Golem's HTTP
throughput is capped near 40 calls a second by this bug. The cap is not
by itself 289's 12 to 17 s creates: that run made two or three agents a
minute, each slow, not queued, and they are unexplained. cg1 is the
counterpoint to blaming the open databases: a lone creation stayed at 77
ms with 16,820 SQLite files open. That the busy disk slowed each one is
a hypothesis, not tested, and Golem's to diagnose. G78 is updated with
both findings (not sent), and ticket 492 is the TODO, with no emulation.

What remains here is the test side: whether the shared and latency
parts' checks judge by wall bounds that this cap cannot meet. Where
they do, they are to judge by progress, as gates-derive's GD3 does
(decision 1073), with no bound raised and no emulation.

## Log

- 2026-12-31: filed at high priority from ticket 392's landing (agent
  a823, the coordinator's ruling: 392 lands with it named, as mid-call
  passed alone on main and on 392).
- 2026-12-31: numbered 467 on landing (453 was taken meanwhile). Ranked
  with ticket 452 ahead of 171, 384 and 385, both hangs or lost calls
  in the live system, likely one cause; ticket 468 comes right after
  them.
- 2027-01-01: measured (agent a823): Golem's agent creation is capped
  near 40 a second and finished router agents stay resident (above).
  G78 updated, ticket 492 filed as the TODO. Every HTTP call pays one
  agent creation under decision 414, so Shem-on-Golem's HTTP throughput
  is capped near 40 calls a second by this bug. Taken for the test
  side.
- 2027-01-01: corrected (agent a823): the cap near 40 a second does not
  by itself give 289's 12 to 17 s creates, which came two or three a
  minute, each slow; the link through SQLite's locks and the busy disk
  is inference. Ticket 492 and G78 corrected the same way.
- 2027-01-01: at the coordinator's ruling, 289's single 12 to 17 s
  creations are stated as unexplained, cg1 as the counterpoint to the
  open-databases inference, and the disk-load hypothesis as untested,
  here, in ticket 492 and in G78. No load experiment: that is Golem's
  to diagnose.
- 2027-01-01: test side done (agent a823), decision 1081.
  `scripts/creations.mjs` bounds a check's wait net of Golem's creation
  of the check's own agents only, with `creations-check.mjs --mutants`
  (own-stall-amid-others among its cases; six mutants, each caught).
  It is used in `deletion-replay.mjs` (DR-8 to DR-12's note reads and
  calls), `actor-fn-dispatch-stall` (its upper bound too),
  `end-parity.mjs`, `inspection-checks.mjs`, `calls.mjs`'s `shem calls`
  and `await-dropped.mjs`. `end-parity.mjs` and `http-trigger-at.mjs`
  now say their progress. On 405's kept shared-server log the own
  creations were: DR-8's note 5.9 s, DR-9's 18.8 s, DR-10's 17.7 s,
  DR-12's 28.0 s, and the stalled quote's router 4.6 s (it had missed
  its 80 s by 2.2 s). Golem's shared part passed on a fresh server,
  331 ok, with the setup part (642 ok), core's gates and lint. DR-9's
  note request also waited about 40 s inside its router after its
  creation, on its kv database made mid-invocation and its sender's
  RPC; that is not a creation here, and whether it would have answered
  within the net bound is not known. The shared part's other wall
  timeouts, about 240, are ticket 494. `rerun-turn-cut-once`'s failure,
  an oplog with no interruption during the cut, is no wall bound: it is
  ticket 495. The latency part's mid-call bounds are semantic and
  unchanged. Closed.
- 2027-01-01: DR-9's 40 s inside its router, after its creation, filed
  as ticket 496 with the kept records, and added to G78 as its third
  observation, unexplained (the coordinator's ruling).
