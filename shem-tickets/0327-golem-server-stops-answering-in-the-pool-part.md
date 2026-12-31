---
id: 327
title: "Golem: the server stops answering requests in the pool part"
state: open
kind: bug
area: [provider-golem, tests]
assignee: agent-a823b6689371f217e
created: 2026-12-30
updated: 2026-12-30
decisions: [938]
resolution: null
closed_by: null
---

## Problem

Ticket 294's verdict s294c, on main 7400feda0, held in Golem's pool
part: its server (Golem 1.6.5, a fresh one for the part) stopped
answering requests during `inbox-pool`. That gave 13 not ok and 0
harness errors:

- inbox-per-call: "hbnote get ipw-...-latch: 0 TimeoutError";
- receipt-gets: a timeout;
- slot-stale, slot-exhausted, slot-leak and pool-inbox-restart: each
  timed out on its ShemInbox CLI read, 120 s apart;
- inbox-pool: "the server answers no new request: a request to
  .../hbtally/.../total unanswered after 60005 ms (TimeoutError)";
- golem-server-unanswering. The rest of the part never ran
  (worker-pool, timers-pending, snapshot-restart, restart-check).

What the run kept (`failed run kept`, copied to the bug folder's
`evidence/G76/s294c/`):

- RSS: 1.08 GiB at 07:46:46Z, 1.87 GiB at 07:46:56, 7.36 GiB at 07:47:06,
  35.5 GiB at 07:47:16, then flat at 35.5 to 35.7 GiB to the end
  (07:59:22).
- The server's log: 121,594 lines in 07:47, 659 in 07:48, then 3 to 585
  a minute. It shows no panic. Its 66 ERROR lines are API requests for
  invocations not found ("Invocation not found").
- Load: a 1-minute average of 3.6 to 4.9 in the last minutes; the part's
  range was 2.3 to 16.6.
- Nothing else held the suite lock or ran a suite; only pre-lock dries
  (git work) ran, at 01:56 to 02:02 local, before the part began
  (02:46 local, 07:46Z).

Ruled out on our side: ticket 294 changes only the shared part's
http-trigger-at and timers-pending scripts and test.sh's line for
http-trigger-at. Ticket 322 (landed 2026-12-29) changed the pool part
only at its two ends: the start's agent snapshot (`run-agents.mjs
snapshot`, now Golem's paged listing instead of reading the kv-store,
done before any check) and the end's look (`seen`, never reached here).
322's own verdict s322b passed the pool part (91 ok), as did s294a and
s314j before it; their pool parts peaked at 45 to 46 GiB over 1,640 s,
with no 33 GiB step in 20 s.

## Expected

The server answers every request, or fails one by name; a run that
stops answering is captured live (below) before it is killed, so a
deadlock, a busy loop and a dead process can be told apart.

## Plan

1. The harness captures the server the moment it finds it answering
   no new request, before its teardown (done in this ticket's first
   commit): `scripts/server-capture.mjs`, called by `golem-server.mjs`
   on `golem-server-unanswering`. It records whether the server is
   alive, its state, CPU and RSS (`ps -g`), its open files and
   connections (`lsof`, counted by TCP state) and a 10 s `sample` of its
   threads, and the machine's memory (total, the kernel's free
   percentage and pressure level, swap used, `vm_stat`; `memory_pressure`
   applies pressure, so it is not run), into the failed run's
   `evidence/capture/`. Its `--check` (a
   child stopped with SIGSTOP, then killed) and its mutant `no-sample`
   run in the setup part.
2. The repro: the pool part three times at its own lock turn (setup and
   pool, then pool twice), with `SHEM_GOLEM_KEEP_LOG`, the logs and
   captures in the bug folder (`r327.sh`).
3. From what the capture shows, the report for John (G76 in
   `~/Documents/golem-bug-reports-2026-12-16/`), never sent; this
   ticket stays open, a TODO, until Golem fixes it. No emulation or
   workaround.

## Log

- 2026-12-30: filed from s294c (the coordinator: rule out our side, the
  repro with a live capture, the ticket and the bug folder; 294 holds
  until a fresh run after the repro).
- 2026-12-30: the jump read from s294c's own records. `inbox-pool` began
  at 07:47:03.382Z (its progress log); its first pair at 07:47:06, then
  `inbox-per-call`, 100 calls once the pool is warm. From 07:47:07 to
  07:47:16 the server logged 11,000 to 16,700 lines a second, nearly all
  host calls (`wall_clock::now` 18,033, the invocation context 8,065
  times each, `wasm-rpc::new` 2,999), and started 437 agent instances in
  07:46 to 07:47 (91 ShemCreator, 84 ShemHbnote, 80 ShemHttp, 64
  ShemFunction, 45 ShemWaker, 24 ShemInbox, ...): about 80 MiB of RSS
  each, 35.5 GiB by 07:47:16. Its last lines of the burst, at
  07:47:17.606, are a fire-and-forget invoke to a ShemHbnote; then the
  server logged 4 lines in 07:47:17 to 07:47:46 and a few a minute after,
  its API requests still answered (an executor quiet, not a dead
  process). The machine: 512 GiB, no swap configured (`vm.swapusage`
  0), 94% free now; the run's load 3.6 to 4.9. Whether the 437
  instances are ours (the test making them) or Golem's retention (an
  ephemeral router's instance kept after its request) is for the repro's
  per-second RSS and capture to say.
- 2026-12-30: r327c, the repro at its own lock turn (`setup,pool`, then
  `pool` twice, the server log kept, RSS each second): all three passed
  (pool ok in 1657, 1644 and 1649 s; nothing unanswering, so the capture
  had nothing to take). Each shows the same rise as s294c at the same
  check: +38.9, +42.2 and +41.0 GiB in 20 s at `inbox-pool`, peaks
  45.77, 45.75 and 45.83 GiB, then +34 GiB at `worker-pool` and +24 GiB
  at `timers-pending`, RSS falling back between checks; free 94%
  throughout. So memory is not the lead: the rise is the pool's own
  agents, the same in passing runs and released once each check is done,
  and no retention shows. In run 1 the log rate at `inbox-pool` matches
  s294c's (7,000 to 19,600 lines a second) and carries on past the point
  where s294c's executor went quiet. (A correction to the entry above:
  s294c's load log has the 1-minute load at 16.6 at 07:47:16, as the
  burst ran, falling to 9.3 by 07:48:06; 3.6 to 4.9 was earlier in the
  run.) Filed as G76 in the bug folder with both runs' logs: seen once
  on 1.6.5, not reproduced in 3, the cause not known. The ticket stays
  open, a TODO; the capture is in the harness for the next occurrence.
- 2026-12-30: the load, against outside load. r327c's three pool runs
  peaked at a 1-minute load of 13.9, 17.9 and 16.2 (each run's own
  `golem-server: load` summary; mean 7.0 to 7.8), so s294c's 16.6 at its
  stop is within what the part makes by itself. The passing runs kept
  no per-sample load, so the value at the same point of `inbox-pool` is
  not known; the rise there is the likeliest peak. s294c held the suite
  lock, so no other verdict ran then. The stall is not shown to need
  outside load. Added to G76. The cost the pool's calls put on Golem
  (about 4 instances and 400 MiB a call) is ticket 328's.
