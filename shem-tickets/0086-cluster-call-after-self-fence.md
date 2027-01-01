---
id: 86
title: "A Cluster call may not recover after its runner fences itself"
state: closed
kind: bug
area: [provider-cluster]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-17
updated: 2027-01-01
decisions: [391, 1098]
resolution: fixed
closed_by: null
---

## Problem

`held-bound-http` HB-CH1 (a plain call, not a receipt) hits its fixed 2-minute
timeout under the full suite, in the full run and in the grouped rerun. Both
logs show the single runner fencing its own entities ("wrote … after another
runner took it over", "Defect in entity, restarting"), with heartbeat and
shard-lock unhealthy lines. It predates the receipt-retention branch: five
kept logs from 2026-12-16 show it.

Hypothesis (unverified): the starved runner loses its shard lock and takes it
back under a new epoch; the restarted entity never re-parks the 40 × 1 MB turn
the check waits on, so the call never finishes.

## Expected

A call survives its runner losing and retaking its shards: it finishes with
its one answer (or its typed failure), exactly once, as on every other
provider. A hang is a bug.

## Plan

Reproduce deterministically (force a shard-lock loss and retake mid-call),
confirm or refute the hypothesis, fix the recovery, and check it with a mutant.

## Done when

- The cause is proven and fixed, with a deterministic check and a mutant.
- HB-CH1 passes 20 of 20 runs under the full suite's load.

## HB-CH1 self-fence: what holds the loop (from ticket 32's investigation, 2026-12-19)

### Measured

- Setup: HB-CH1 (`code/shem-cluster/test/held-bound-http.ts`), single runner.
  The first turn emits 40 elements of 1,000,000 characters; the actor's
  snapshot, with its outbox, is about 40 MB. Lease 15 s, margin 3 s: a shard
  lapses when no refresh transaction begins for 12 s. The refresh shares the
  file's one `node:sqlite` connection and the event loop. Both trees run
  `synchronous=full`, `fullfsync=1`.
- 20 probed pairs (main vs branch, with the 11 other Cluster files running
  beside it):
  - Stall 1, the single synchronous 40 MB `insert into shem_actors`: 22–32 s
    under load (main median 26.5 s, branch 29.6 s; p=0.13). It carries 4 commits
    of about 0.1 s in all: the time is the insert, not fsyncs.
  - Stall 2, the re-send after the restart: 7.5–14.3 s (main 10.9 s, branch 11.8
    s; p=0.10), median 137 fsync'd group commits on both trees (main 129–150,
    branch 47–150; p=0.85), commits up to 2.0 s (main) and 3.8 s (branch).
  - Fenced at least once: every run on both trees. Fenced twice: main 5/20,
    branch 12/20 (p=0.054).
- Alone (no other test file running; machine load ~5, fseventsd ~1 core, one run
  per tree): HB-CH1 passes in 15–16 s with no fence. The first turn's loop stall
  is 4.8 s (main) and 5.1 s (branch), well under the 12 s budget; the 40 MB
  insert itself takes under 0.15 s (no statement in the run reaches 0.15 s; the
  rest of that stall was not profiled alone), and the run makes about 430
  commits totalling about 6 s. The snapshot row is 40,009,833 bytes of text on
  both trees. So the SQLite work that holds the loop for 22–32 s beside the
  other files (97% of that stall's profile) takes about 0.1 s alone. Inference,
  not verified: the fence comes from contention for the disk and page cache, on
  a loop that cannot yield while a statement runs, rather than from the insert's
  own cost. (Disk throughput was not recorded in this run.)

### What the code does (read from source, both trees alike)

- A turn's emitted elements are written twice: once inside the actor's snapshot
  (its outbox, N×S in one insert, `made.save()`,
  `code/shem-cluster/src/shem-cluster.ts` 1754/1911–1912 on main (branch
  2114/2277); line numbers are main's, the branch's in brackets), and again by
  the call's `ShemCall` record as N element rows `~call/<h>/<i>` (about S each,
  1203 (1461)) plus a head write `~call/<h>` per element (`save()`, 1017
  (1256–1262; the branch adds stamping, inert here), called at 1221 (1479)),
  over many group commits.
- The outbox is handed to the call only after the snapshot's commit settles
  (1754 (2114)). When the first stall fences the runner, that commit fails,
  recovery re-queues the outbox (1823 (2190)) and `flush` sends it again
  (1701–1717 (2061–2077)): the second copy runs again in full, and its fsync'd
  commits (about 10 s) can lapse the lease a second time. **Recovery from one
  fence can cause the next.**
- The actor's snapshot is not rewritten per element (a hand-over is recorded in
  memory, 1712 (2072); the outbox is trimmed when the next turn builds its
  snapshot, 1904 (2271)): total bytes are linear, not quadratic.
- To confirm the sizes without a source change: the
  `leaseTesting().stored(entry, value, …)` hook reports each write's entry and
  `value.length`. If it shows the actor's own entry (`hbtapch/arg:`) saved
  repeatedly during the re-send, the reading above is wrong.

### File growth, measured (2026-12-19, ticket 32's step 3 and file-growth check)

- Under the same background load (the 11 other Cluster files), the actor's 40 MB
  snapshot insert takes 18–47 s the first time (median 28.5 s main, 31.2 s
  ticket 32's tree; 20 samples per tree), into a file just created; the same 40
  MB written again after the restart takes 0.03 s median (0.028–0.83 s, 21
  rewrites). Disk throughput during the first insert is 25–40 MB/s, with no
  page-outs or swap-outs (vm_stat), on a machine with 89% memory free.
- With the file pre-grown before the actor's first write (a 50 MB zeroblob made
  and dropped at the database's opening, probe-only, no source change: the WAL
  at 50.4 MB and the database at 50.1 MB, 12,219 pages on the freelist), the
  first 40 MB insert takes 119–134 ms (4 samples, 2 per tree); the controls,
  interleaved, 28.9–34.0 s (4 samples). No pre-grown sample was fenced (0 of 4);
  every control was (4 of 4, one twice). The pre-growth itself took 23–28 s
  under that load, at the opening, before the runner held any shard.
- So, under load, the cost is growing the file (the WAL and the database,
  `synchronous=full`, `fullfsync=1`), not writing 40 MB: once the space exists,
  the same bytes go in about 250 times faster.

- Group-commit batching can lengthen a burst. A batch of waiting writes is made
  in one transaction and one synchronous, fsync'd COMMIT on the loop. Measured
  in ticket 32's hbio2 run (10 pairs, under the 10 other Cluster files): when
  the re-send after a fence found many element writes already waiting, they were
  batched into about 48 commits of about 1.65 MB each, at 164–179 ms per commit
  (median), and the burst lasted 12.5–13.5 s (median), past the 12 s budget, so
  every run was fenced a second time. In hbio (the same design with one more
  background file), the same burst was about 244 commits of about 0.5 MB at
  34–51 ms, 10.6–12.9 s, and often survived. Bounding a single commit's size or
  time (the chunking candidate) bounds this too.

Candidate fix added to the design question (not answered here): preallocate or
reuse file space, so that a large write does not grow the file on the loop (for
example, grow it at opening or off the loop).

### Design question (for John; not answered here)

Any burst of synchronous, fsync'd writes on the runner's event loop longer than
the lease minus its margin fences the runner. Which of these, if any, should
Shem do?

- Make store writes off the loop (a worker).
- Make the lease refresh off the loop.
- Bound a single write's size or time (chunking).
- Refuse an over-large snapshot with a typed error.
- Keep one copy of emitted elements (the outbox and the call's element rows
  share it), or bound the call record's writes per commit, or move them off the
  loop.

## Log

- 2027-01-01: the self-fence this ticket found no longer happens where
  it was found. In the seven full Cluster runs kept from 2026-12-30 to
  2026-12-31 (`/Users/john/.tmp/t127/rows/l456` to `l488`), held-bound-http
  logs no fence. The fences in those runs come from store-busy, lock-ops,
  ticket32 and start-bound, which force their takeovers. Three changes
  took its causes away: on one node a live runner keeps its shards,
  judged by its process and not by its renewals' times (ticket 123); its
  commits are made off the event loop (ticket 443); and a large statement
  no longer writes the WAL on the loop (ticket 473).
- 2027-01-01: the hypothesis is refuted by a deterministic check, and
  the recovery it doubted is now guarded (decision 1098). SR1
  (`code/shem-cluster/test/self-retake.ts`) makes the one case left on
  one node. A runner with no identity is registered beside the host, so
  every runner keeps the time rule (`runner-life.ts` RL4). HB-CH1's
  actor then holds its turn back, and the host's lock operations are held
  back (`blockLocks`) until its lock has lapsed and it has let the shard
  go. Once it takes the shard back and the client reads, the turn is
  applied once (the tally's total is 41, asked at the end) and the
  client hears each of the 41 elements once, in order. Each stage is
  printed. A call stopped for 60 s with no progress fails it ("did not go
  on"), as a guard only.
- 2027-01-01: its mutant `parked-forgotten`
  (`code/shem-cluster/test/self-retake-mutants.mjs`) restores the actor
  without the turn it kept waiting (its snapshot's `parked`). The
  client then hears the 40 large elements, the tally stays at 40, the
  call never goes on, and its call entity is fenced 24 times. This is
  the ticket's symptom, caught exactly by SR1. Unmutated, nothing is
  fenced. The handler count SR1 first asserted (10 runs for 2 turns) was
  the contract's recomputation, 5 per turn with no shard lost, filed as
  ticket 522.
- 2027-01-01: not done here: HB-CH1's 20 of 20 under the full suite's
  load is the full run on main's to show (decision 1049). Ticket 308
  closed HB-CH1's own timeout.
