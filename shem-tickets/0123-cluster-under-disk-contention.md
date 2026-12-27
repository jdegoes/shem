---
id: 123
title: Cluster suites fail when SQLite commits stall under disk contention
state: closed
kind: bug
area: [provider-cluster]
assignee: unassigned
created: 2026-12-22
updated: 2026-12-27
decisions: [819]
resolution: fixed
closed_by: agent
---

## Problem

On 2026-12-22, during ticket 32's work, a full Cluster `npm test` failed
21 suites while another session's work was loading the disk: shard-move,
fencing, start-bound, ticket21, ticket25, ticket27, ticket27-end,
ticket28, ticket30, ticket31, ticket32, gates-derive, store-busy,
output-gate, lease-lapse, sqlite-one-writer, held-bound-http,
deploys-rolling, audit6-stall, adversarial66 and adversarial67.

What the run measured:

- gates-derive's storage probe: SQLite commits at a median of 186 ms,
  worst 1795 ms (GD2: 139 ms). On a quiet disk afterwards, F_FULLFSYNC
  measured a median of 5.7 ms, worst 9.4 ms.
- store-busy SB-3: the event loop stopped for 1671 ms while a call
  waited on the file lock.
- GD6: the other process held the file 0.899 of the time, not about
  half.
- fencing, start-bound and ticket32: runners fenced "after another
  runner took it over", leases lapsing behind slow writes.
- shard-move's control, with no runner joining: 17 calls had no element
  after 15 s.

Ticket 32's branch changes Cluster code, but not its lease, fencing or
storage code. A load is not an excuse: each failure is a finding until
it is traced.

Evidence: `/Users/john/.shem-test-failures/test-2026-12-22T01-33-16-964Z-4cDxCs`
and `/Users/john/.tmp/t32-env/helper-move/cluster-test-1.log`.

## Rerun (2026-12-22)

The 21 suites alone, with the same outside load still running: 7
failed again, with commits at a median of 37 to 39 ms, worst 1430 to
1769 ms.

- ticket25: "it ran with no runner".
- gates-derive GD6: the other process held the file 0.792 of the time.
- lease-lapse LL1: the lease lapsed at 14016 ms, past its 10 to 14 s
  window. LL2: writes landed after the lapse (t19@c, t22@c).
- deploys-rolling: the streamed watch heard `{"elements":[200]}` and
  missed element 100.
- held-bound-http HB-CH1: timed out at 2 min.
- shard-move and ticket32: failed again.

LL2 and deploys-rolling are safety breaches, not timeouts: a write
after its lease lapsed, and a streamed element lost. Trace them first.

Evidence: `/Users/john/.shem-test-failures/test-2026-12-22T01-38-53-817Z-PoxJxZ`
and `/Users/john/.tmp/t32-env/helper-move/cluster-test-2.log`.

## Fix

Trace each failing suite and sort it into one of:

- a real defect under slow storage, such as calls that stall instead of
  failing typed, or the shard-move control's 17 calls with no element
  while no runner joined: fix it;
- a bound not derived from storage latency, where the check assumes
  fast commits: derive the bound from the storage probe's measurement,
  or have the check refuse to judge, by name, when the probe shows the
  disk is outside the bound's premise. Never pad it;
- correct behaviour that the check misjudges, such as a lease lapse
  that fences safely: fix the check.

## Done when

- Every one of the 21 suites is traced and sorted, with the reason
  recorded here.
- Each fix has a check and, where it applies, a mutant.
- The Cluster suite passes under induced disk contention (a recorded
  fsync delay), with the storage probe's numbers reported.

## Trace of LL2 and deploys-rolling

Read-only trace (2026-12-22): logs and code only, no suite run. "Logs
show" is what the evidence records; "inference" is reasoning from the
code, not observed.

### LL2: "writes landed after the lapse"

**What the check asserts.** `test/lease-lapse.ts:138` (main; ticket 32's
branch reads the time from c's log line instead, same rule) keeps every
ledger entry applied by c after `lapse` and before `unblocked`. `lapse`
is the time in the first line of c's log matching `lease lapsed at`
(`lease-lapse.ts:72`). That line is printed by `refresh`
(`src/shem-cluster.ts:3630`) the first time any shard Effect Cluster
asks about has lapsed. It is runner-wide and names no shard. The check
reads it as the ledger's shard's lapse.

**Logs show.** Rerun, `lease-lapse.log` lines 205 to 213
(`cluster-test-2.log` 489 to 490), LL2 failing after 20:39:10: c's
entries `t19@c` and `t22@c` were applied after that line. They were
sent about 2.75 s and 3.5 s after the block, so c applied them more
than 7 s late. The same assertion failed in LL1 of run 1
(`lease-lapse.log` lines 9 to 21: `t4@c` to `t11@c`). Before it, the
same run checked that every stamp sent is in the ledger exactly once
(`lease-lapse.ts:134`, `:136`), and that passed: nothing was lost or
applied twice. The same failure is in at least 14 earlier failure
folders under `/Users/john/.shem-test-failures` since 2026-12-18, three
of them on main's code (`/Users/john/.tmp/t32-env/abba/3-main.log`,
`abba2/r3-6-main.log` and `abba2/r4-11-main.log`, tree
`t32-probe-main`). c's own log, with its trace, was in the test's temp
folder and is gone, so no log shows when the ledger's shard lapsed.

**What Shem promises.** The guide (`code/shem/src/shem/README.md`):
"A write of an actor or call waits no longer than its runner's lease
of the shard: once that lapses the write is refused (`Fenced`) and the
entity stops there", and a stalled runner "writes nothing more of what
it held" once another takes its shards over. The Cluster README says
the same, "a write of an actor or call waits no longer than its
runner's lease of the shard", and under Fencing: "every write it makes
to Shem's store is a compare-and-set on that generation". The promise
is per shard: writes stop at the lapse of that shard's own lease, and
the generation compare-and-set refuses any write after another runner
took the shard. It does not promise that a write stops when some other
shard of the runner lapses.

**Inference: the check misjudged correct behaviour.** The ledger's
shard is confirmed later than the runner's other shards, so its lease
lapses later than the line the check reads:

- Effect Cluster checks a shard's lock before it saves each persisted
  reply. `entityManager.js:215` calls `isShardOwned`, which is
  `confirmShardLock` (`effect/dist/cluster/Sharding.js:1457` to 1472).
  That calls `refresh(runner, [shard])`, for that one shard. The ledger
  replies every 250 ms, so its shard gets these one-shard refreshes.
- Shem's `refresh` starts `refreshing(names)` (`shem-cluster.ts:3627`),
  which renews only the shards asked (`:3575`), and `found` confirms
  them from when that transaction began (`:3460`). So the ledger's
  shard is confirmed by the last refresh of it that began, often
  after the last full refresh began. That can be after the block: the
  gate in `unblocked` is passed when the operation is forked, and its
  transaction can begin later on a slow file.
- `stillHeld` (`:3349` to 3353) is per shard: confirmation plus lease
  less 3 s. The fenced store checks it when the write is made
  (`:3778`; `:491` for activations). A stamp applied after the first
  shard's lapse but before the ledger's own lapse is accepted. That is
  correct: the ledger's lock row was renewed in that later
  transaction, so no runner could take it yet.
- Even past that point, a write cannot land after p's takeover. p's
  acquire moves the shard's generation in the same transaction that
  takes the lock (`:3545` to 3550). c's write is a compare-and-set on
  the generation, and the two serialize on the file's write lock
  (`BEGIN IMMEDIATE`). The "each stamp once" result agrees.

Not proven: c's log is gone, so the ledger's confirmation time is not
in the evidence. A path that writes a snapshot outside the fenced
store is not excluded by the logs, only by reading `storeOf` (`:491`)
and `fencing.store` (`:3774` to 3786).

**Branch or main.** `git -C /Users/john/.tmp/t32-merge diff
origin/main...HEAD` changes `src/shem-cluster.ts` (698 lines, the
due-index and receipt work). For the lease code it changes only the
type of the testing hook (`blockRenew`, `callIdle`). `stillHeld`,
`leased`, the fenced store and the store's write queue are unchanged,
and main has not changed them since the merge base. In the tests, the
branch only moves the stamp's time from the handler to c's log line.
The behaviour, and the check's misreading, are on main too, and main's
code failed the same way (above).

**Product finding (inference, untested).** The same mechanism can cost
liveness. `refreshes` is `single` (`:3475` to 3489, `:3481`). While a
one-shard reply check runs, the periodic full refresh Effect Cluster
asks each second gets that running fiber, and none of the other shards
is renewed in that tick. When a hot shard's checks run back to back on
a slow file (each one commit, a median of 37 to 186 ms and up to 1.8 s
here), the other shards can go unrenewed until they lapse. The runner
then drops them spuriously. This is not a safety problem, but it fits
the spurious lapses in fencing, start-bound and ticket32 above.

**Proposed fix.**

- Product: `refreshing` renews every shard in `leases.confirmed`, not
  only the ones asked. One statement in the same transaction, so
  every refresh, a reply check included, renews them all, and a runner
  has one confirmation time. The alternative: when a narrower refresh
  ends, start one for the shards asked while it ran. Either way the
  runner-wide lapse line then holds for every shard.
- Product: the lapse line names its shards (or a test hook,
  `lapsed(runner, shard, at)`), so a check can read a shard's own
  lapse.
- Check: LL1 and LL2 judge each stamp against the ledger's shard's own
  lapse, not the first line.

**Deterministic check and mutants (no slow disk).** A `lock-ops`-style
case over `leasedForTesting`, with a SQL client stand-in that holds
every commit for a fixed 1500 ms:

- LP1: refresh shards A and L, then refresh only L (as `confirmShardLock`
  does) 2 s later, then block lock operations. Assert that `stillHeld`
  for A ends 12 s after the first refresh began, and for L 12 s after
  the second began. A fenced save on L made between the two lapses
  lands, and one made after L's lapse is refused (`Fenced`). Mutant:
  drop `stillHeld` from the fenced `save` (`:3778`); the late save
  lands and LP1 fails.
- LP2: for 20 s, refresh L every 250 ms and the full set every second.
  Assert A's confirmation is never older than the lease less 3 s.
  Predicted to fail on today's code (unverified) and to pass with the
  fix. Mutant: restore `held = asked.filter(...)` (`:3575`).

### deploys-rolling: element 100 missed

**What the check asserts.** For each of 12 actors, `test/deploys-rolling.ts`
forks a streamed `watch()` (line 65), sleeps 300 ms (line 67), then
calls `push({ x: 1 })` (line 68). The app's `push` emits only to
`serving.watch`, the invocations open at that moment
(`test/deploys-app.ts:83`, `:99`). After the kill, line 97 requires
the stream to have heard `[before, 200]` and ended `ok 100`.

**Logs show.**

- Rerun (`deploys-rolling.log` lines 9 and 25 to 37;
  `cluster-test-2.log` 622 and 638): only k0's stream failed. It heard
  `[200]`, ended `ok 100` 18341 ms after the kill (01:38:53.142Z), and
  k0 was on `compatible`. That is the runner in the test's own
  process, which was never killed, so k0's shard did not move. In
  run 1 (`deploys-rolling.log` lines 9 to 11 and 33 to 45;
  `cluster-test-1.log` 1649 to 1651), k1 (v1), k2 and k8 (both
  compatible) failed the same way.
- In both runs every failure is a streamed watch. Line 95, the same
  actor's watch receipt, is checked first and added nothing to
  `wrong`, so each receipt heard both elements. Every stream heard 200
  and the new code's end.
- `[200]` failures are also in failure folders from main's trees:
  `t32-main` (2026-12-19T10-07-07), `t32-probe-main` (2026-12-21
  01-29, 01-43, 02-08, 02-43, 02-48) and agent worktrees on
  2026-12-16. Ticket 116 recorded main failing it on 2026-12-19.

**Inference: the check's own race (ticket 116), not a lost element.**
A stream that opens after the push hears only 200: `emitFor` reaches
only the invocations being served. Ticket 116 reproduced exactly
`[200]` on all 12 actors by starting the stream 1500 ms late. Here the
stream's call is a persisted message whose commits ran a median of 37
to 186 ms (worst 1.8 s), so 300 ms does not cover its opening. A
stream on the runner that never moved losing the element, while its
receipt kept it, fits a late opening and nothing in the move. Not
proven: no log records when the stream's invocation opened. The guide
says "`emitFor(h, v)` emit an element on another invocation I serve"
(line 2676) but not that a stream hears nothing emitted before it
opens (ticket 116's doc gap). No product defect is indicated, so no
root cause in product code.

**Branch or main.** The branch changes only `deploys-rolling.ts`'s
failure printout (times since the kill). `deploys-app.ts` and the
stream path are as on main, and main fails it the same way.

**Proposed fix and check (ticket 116's).** Before the push, poll a
test-app method that answers `Object.keys(serving.watch).length` until
both watches are served. Fail by name, "the stream was not open before
the push", if they are not. Also print when the stream's invocation
opened. This depends on no disk speed. Mutant: start the stream 1500
ms late. The control must catch it as "not open". Once the wait is
in, a `[200]` that remains would be a real loss and a product defect.

- 2026-12-24: T65-CL1 and T71-CL1's ECONNRESET on a stale pooled
  connection may share its cause with Http.provider dying on ECONNRESET;
  see ticket 134. Not yet probed here.
- 2026-12-24: ticket 134 is closed (decision 726): `Http.provider` now
  ends a reset request `Unavailable` (`Unconfirmed`) and resends an
  attach once. T65-CL1 and T71-CL1 reset in the tests' own raw `fetch`
  (ticket65.ts:105, ticket71.ts:197), which that fix does not touch, so
  their failures here are not explained by it. Why the runner's
  connection is reset (a keep-alive closed under an event-loop stall is
  suspected) is still unprobed.
- 2026-12-24 (ticket 134's run): shem-cluster's `npm test` on branch
  `t125-134-33` hung in most suites (protocol-boundary first, after
  PB5; pre-read, park-intercept, sqlite-one-writer and more), its gates
  measuring storage saturated (ρ 0.99 to 1.00, E up to 341645 ms a
  commit) while other agents' Cluster mutants, a Golem server and rustc
  builds loaded the machine (load average 13.7). Stopped; log at
  `~/.tmp/agent-a823-logs/cluster-test.log`.
- 2026-12-24 (ticket 33's run, load average about 9): T67-CL1 died of
  `TypeError: fetch failed (cause: Error: read ECONNRESET)` from the
  test's own raw `fetch` (ticket67.ts:49 and :54), the same pattern as
  T65-CL1 and T71-CL1, which ticket 134's fix to `Http.provider` does not
  touch. Log `~/.tmp/agent-a823-logs/cluster-test2.log`, line 262.
- 2026-12-25 (ticket 126's run, load 9 to 15): `CSK3 cluster header`
  (code/shem-cluster's `test/same-key.ts`) died of `TypeError: fetch
  failed (cause: Error: read ECONNRESET)` from the test's own raw
  `fetch`, the same pattern again. It passed in the next two full runs.
  Log `/Users/john/.tmp/t126-logs/cluster-test-1.log`, line 3753.
- 2026-12-25 (ticket 126's agent): CSK3's reset traced, and fixed in its
  test. Run with output-gate and ticket21 through the runner, Node's
  diagnostics channels hooked on both ends of every socket (the test
  unchanged), CSK3 header was reset (ECONNRESET) on its first run
  (`/Users/john/.tmp/t126-logs/sk-trio/run-1.log`). Its request went out
  on a pooled keep-alive socket that had carried CSK1 header's two
  requests. The server had closed that socket 21 ms earlier, at CSK1's
  runner's teardown (`closeAllConnections`), and the client had not yet
  read the close. CSK3's new runner served the same port, so the
  process's one fetch pool still held the socket for that origin. The
  server closed nothing mid-request. `test/same-key.ts` now gives each
  check's runner an HTTP port of its own (a new origin, so no socket of
  an earlier runner is reused), with the reason in its header. A file
  that restarts a runner on one port in one process and fetches it again
  may carry the same reuse: ticket21 does so. T70 keeps both its runners
  up throughout, so its resets are not this. T65, T67 and T71 are not
  checked here.
- 2026-12-25 (ticket 113's law list): LP1 is written as `lock-ops`
  LO24, with the mutant `lease-unchecked` (a fenced save that checks
  only its generation), caught (`test/store-law-mutants.mjs`). It
  passes on main 3 of 3. It uses no SQL stand-in: nothing refreshes in
  `lock-ops` but what the check asks. On main at 02c5f7b6, LL1 failed
  again: once in two runs alone, and once beside 15 other files. LL1
  and LL2 still read the runner-wide lapse line. LP2 and the product
  fix are not yet done.
- 2026-12-25 (the ECONNRESET probe,
  `/Users/john/.tmp/agent-a823-logs/econnreset-probe.mjs`): ticket 126's
  agent caught a reset in a pooled keep-alive socket. The socket was
  reused on a port whose runner had been restarted in the same process
  21 ms earlier. ticket65, 67, 70 and 71 do not follow that pattern:
  - ticket65, 67 and 70 build their runners once and close them at the
    end;
  - ticket71 restarts on fresh ports.
  A scan of every Cluster test found no file that rebuilds a host on an
  HTTP port it has already fetched in the same process. The probe ran
  ticket70's two runners and its request pattern in two modes, 6
  rounds each, on main at 2c9cb8d1, with socket history from both ends
  (diagnostics channels):
  - idle pauses of 4 to 5 s around the keep-alive timeouts (client 4 s,
    server 5 s);
  - the event loop blocked 4 to 6 s, then a request at once, which is
    the coordinator's suspect: the server's keep-alive timer racing
    the client's reuse after a stall.
  Neither mode reset a request (0 of 0), so the suspect is not
  reproduced. The resets in these files are still unexplained. The
  probe prints each failed request's socket history, for use under
  the suite's load next.

## Fix: a lease is its runner's life (decision 819, provisional)

Mapping Cluster's 21 known-fail files (2026-12-26, from 118's S3
landing verdict, `/Users/john/.shem-test-failures/test-2026-12-26T07-37-16-658Z-l4xZo6`)
found about 14 failing for one cause. A runner was judged gone when it
had not renewed for 12 s, and every renewal is a write waiting for the
file's one write lock, which stayed busy for 15 s. The files: fencing,
lease-lapse, shard-move, start-bound, ticket21, ticket25, ticket27,
ticket27-end, ticket28, ticket30, ticket31, audit4-end-kill,
mid-call-bound and adversarial66 (ADV66-2).

The fix judges a runner by its process instead of its renewals' times:

- each runner records its process id, that process's start time and
  its machine and process-id namespace (`shem_runner`);
- a runner of the same process is alive while its lease keeping is
  open; a runner of another process is dead when no process has its
  id, or the process with that id started at another time; the start
  time is read only when the holder's lock is past the lease;
- acquire, `getRunners`, `unregister` and the runners' health checks
  judge so; a runner that cannot be judged (no identity, another
  namespace) keeps the time rule, and so does every runner of its file
  while it is registered (`Leases.timed`);
- a write of no shard waits for a busy file instead of failing
  `Stalled`, where every runner of its process judges by process.

File locks were rejected: POSIX locks are per process, so runners in
one process never conflict, and closing any descriptor of the file
drops them; Node has no `flock`.

Checks, each with mutants:

- `test/runner-life.ts` RL1 to RL5 (`time-rule-only`,
  `registry-ignored`, `dead-ignored`, `start-time-always`,
  `present-by-time`, `timed-never-kept`, in `test/store-law-mutants.mjs`);
- `test/lease-lapse.ts` LL1 (lock operations held back 20 s: every
  shard kept, same generation) and LL2 (the shard taken 1.6 s after the
  holder is killed, bound 6 s);
- `test/fencing.ts`, the takeover forced by judging a live runner dead:
  its save is refused and every tag is kept once;
- `test/frozen-writer.ts` FW1, made the stronger law: no runner lets
  go during the freeze (mutant `lapse-by-time`);
- `test/gates-safety.ts` GS1 and GS2: an honest `Unavailable` at a
  stated bound is liveness in the streaming checks' safety judges, not
  a breach (ticket 28's safety line).

The other files on the list are not lease failures: adversarial67,
gates-derive, sqlite-one-writer and pre-read (tickets 85 and 167),
held-bound-http and store-busy (ticket 105), and output-gate (ticket
143). A caller's lease (`~owner/`) is still judged by time: ticket 168.

It does not close ticket31's repeated run number (land-k, 2026-12-26:
`~fnrun` read 1, not 2, after a shard moved). The token cache that
activations take from is not the cause: a shard found another's, or
released, marks its generation dead, so the next take moves it on. The
cause is that a numbered run's count write (`begin`, `~fnrun/<entity>`)
can be refused while its elements still go out (`ordered` waits on
`writesBefore`, which ignores a refusal), and then a death alone repeats
the number. 123 removes the takeovers from a live runner, not that
path: Cluster's run-count fix, which follows 123, closes it.

At the first landing verdict (f123b, 2026-12-27) the mutant
`lapse-by-time` made `frozen-writer` fail in its words, but the check
then hung: it closed its runner's scope with the holder still stopped,
and that close waited on the frozen file for ever. The check now kills
the holder before the close, and reports within a derived bound,
whatever its cleanup does. That kill hid a hang 123 itself made, filed
as ticket 176 and fixed in this commit: a runner's close waited with no
bound while another process held the file's lock, stopped (its writes
of no shard waited `unshardedWait`, `Infinity` under 123's leases). Each
phase of a close gave up what it could not write within a lease; then
Effect Cluster's own close was found waiting too (its unregister
starved of the connection), so a close now has one deadline, held by
the runner's SQL client and store, past which everything fails at once
(check CB1); `frozen-writer` closes with the holder still stopped.

2026-12-27: the landing verdict f123h held on LL2 (`test/lease-lapse.ts`).
p took the dead runner's shard just past its 6 s bound in two full
suites, and in under 1.4 s alone and under CPU or fsync load. The check
watched by reading the file synchronously every 100 ms, busy up to
5 s, on the event loop of p, the runner it timed. It now hears p's takes
from the provider's `acquired` hook, and c's releases from c's own lock
operations, through a pipe. The bound's derivation is written term by
term, with what it assumes. gates-hang, which failed the same verdict,
fails the same way on main under load: ticket 183, known-fail.

2026-12-27: the next verdict, f123i, passed LL2 in the full suite (p
took the shard 1556 ms after the death) and held on audit6-stall, which
fails the same way on main's tree under load: ticket 185, known-fail.
