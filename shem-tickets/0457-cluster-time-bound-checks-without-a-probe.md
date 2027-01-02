---
id: 457
title: "Cluster: eight test files judge time bounds with no storage probe, so a slow disk reads as a bug"
state: closed
kind: test
area: [provider-cluster, tests]
assignee: agent-459
created: 2026-12-31
updated: 2027-01-01
decisions: [430]
resolution: fixed
closed_by: agent-459
---

## Problem

In full443-f2 (2026-12-31, width 28), these checks failed on fixed time
bounds. Their files measure nothing of the storage, so the log cannot
tell a saturated disk from a liveness bug:

- adversarial66 ADV66-1 and adversarial67 ADV67-1: an HTTP call with a
  fixed 3 s wait, 0 bytes heard;
- held-bound-http HB-CH1: a fixed 2 min timeout;
- shard-move: its control's fixed 15 s for a first element (24 of 24
  calls had none);
- sqlite-one-writer SQ4: "took 23146 ms" against a fixed bound;
- store-busy SB-4: the control's acquire answered `[]`, late;
- ticket32 T32-15: a retry after the call's end found
  `ReceiptNotFound` with a 1 s retention, so the retry came over 1 s
  after the end;
- ticket31: silent for 204 s, the runner's deadline. It has a probe,
  but printed nothing.

The log is `/Users/john/.tmp/t127/rows/full443-f2-test.log`.

## Expected

Each of these files runs the gates' probe and takes its time bounds
from it (`gauge.gate(base, k)`, `within`), as ticket27-end does. A miss
then says whether the storage was saturated (no verdict, decision 430)
or not (a liveness failure).

## Plan

- Give each file a `probe` and gate-derived bounds, each step's `k` and
  `hops` counted where the step is defined. ticket32's retention check
  measures the retry's lateness against the retention, not the wall
  clock.
- ticket31: find what it waited on silently past its gates.

## Done when

- All eight take their bounds from the probe and report through
  `report` or its rule. No bound is widened by hand.

## Log

- 2026-12-31: filed at ticket 443's close (the coordinator). Ranked
  after ticket 455 (the agent).
- 2026-12-31: a ninth, from ticket 462. pre-read's manifest deadline,
  3 s and kind `cpu`, was measured on an idle disk and is stretched only
  for CPU load. Its PR4 commits 21 states on a synced file. Beside 16
  `F_FULLFSYNC` committers it took 10 to 11 s, not 0.9 s, so at width
  28 on a saturated disk the runner killed it as hung mid-PR4. Its
  silence bound should come from the disk's measured rate, as the
  others' bounds should come from the probe.
- 2026-12-31: seven more timing failures with no probe to judge them,
  from ticket 455's whole-suite run at width 8 (the coordinator: they
  belong here, not to 455). Each failed a fixed bound or a control
  timed by the holder:
  - shard-move: the control's 15 s for a first element;
  - runner-life RL1: "the control: B took no shard";
  - ticket425 T425-C1: due within one bound of the run's being left
    (1584 ms);
  - adversarial67 ADV67-1: the plain path's 3 s timeout, 0 bytes;
  - lock-ops LO20: a shard's release failed with an SqlError;
  - gates-derive GD6: the holder held the file 0.844 of the time, not
    about half, its own waits late under load;
  - gates-derive GD8: the probe could not densify, its own holds 13.6%
    of the lock's time against its 10% share.

  The kept outputs are in
  `~/.shem-test-failures/test-2027-01-01T02-37-04-429Z-Y8Vhr1`. GD6's
  and GD8's controls depend on their holder's and probe's timing under
  load (unverified beyond these outputs). With 455's liveness phase,
  gates-derive runs after the rest of the suite.
- 2026-12-31: held-bound-http leaves this ticket's list. Its silence
  under saturation was a blocked event loop, not a missing gate: a 40 MB
  actor save spilled to the WAL during a synchronous statement (ticket
  473, fixed), and the timed-out call left its connection in use (ticket
  474).
- 2026-12-31: close-frozen's CB1 is load-sensitive. In ticket 473's full
  Cluster npm test, its mutant refusal-skips-then went uncaught (CB1
  passed). Alone on the same build it was caught, failing exactly CB1
  ("the close did not end within"). The mutant breaks a path CB1 reaches
  only when a borrower is waiting as the close's deadline passes; under
  the suite's load that timing is not met. CB1 needs a handshake that
  puts a borrower in that wait, not a time.
- 2027-01-01: taken by agent-459. ADV67-1 fixed, as ADV66-1 was in
  ticket 105: a test fault, the check sound otherwise. Its raw requests
  waited a fixed 3 s for an answer that is a call through SQLite; every
  recorded failure in `~/.shem-test-failures` is "plain: timeout after
  3000 ms, 0 bytes", some with the timer firing 5 to 8 s late. The wait
  now ends at the peer's close or an error, with no timer, inside the
  check's own 90 s limit.
  - Fail-first (`/Users/john/.tmp/agent-459/a67/evidence.log`): copies
    of the built test with the loop blocked 4 s after each request. The
    old wait failed as recorded ("plain: timeout after 3000 ms, 0 bytes
    in 4009 ms"), the new one passed.
  - `test/adversarial67-mutants.mjs`, in Cluster's steps: mutant
    `url-resolved` (the path resolved against an origin, as before
    decision 250) is caught ("doubled: answered"), failing exactly
    ADV67-1, run alone through `ADV67_ONLY`.
- 2027-01-01: shard-move fixed: the check's bound was wrong, not the
  code. Its control waited a fixed 15 s for every call's first element,
  and in every full run today (eight kept in `~/.shem-test-failures`)
  every actor call missed it while the function calls did not. An
  actor's first element is `K_FIRST`'s 8 commits and 4 claims, a
  function call's fewer, so only a fast disk met it. shard-move now runs
  the gates' probe as ticket27-end does: the sharing at `K_SHARE`, the
  first elements at `K_FIRST` (a latch, not a poll), each call at
  `K_CALL`, the run at `K_ALL`, and `report`'s two verdicts (safety by
  `runsSafety`, then liveness). Its manifest entry says 2 oks and the
  liveness phase.
  - Fail-first (`/Users/john/.tmp/agent-459/sm/`, beside 16 fullfsync
    committers, `flushers.mjs`): the old test failed "the control: some
    calls had no element 15 s after they began", with nothing to tell a
    slow disk from a bug. The new one passed safety and said "storage
    saturated" (ρ 0.99, E 24 s a commit). Quiet, it passed both.
  - `test/shard-move-mutants.mjs`, in Cluster's steps: mutant
    `stream-stalled` (the function's run never gives its first element)
    is caught by the liveness verdict ("not done within its gate") on an
    unsaturated disk (ρ 0.07), a miss, not a no-verdict.
- 2027-01-01: runner-life's RL1 fixed: its control was wrong, not the
  code. An acquire waits half an interval (500 ms here) on its commit
  and answers what it took by then; the rest comes in the next
  acquire's answer, as Effect Cluster asks each interval (by design,
  `acquire` in `src/shem-cluster.ts`). The control read one acquire's
  answer alone, so a commit stretched past 500 ms read as "the control:
  B took no shard" (ticket 455's run at width 8). Its two acquires now
  ask until the runner holds the shard (the answer or its lock row),
  each waiting on its own commit, with no sleep, inside the check's
  60 s limit; a failure names the last holder.
  - Fail-first (`/Users/john/.tmp/agent-459/rl1/hold.log`): copies of
    the built test with the lease keeping's `blockLocks` hook holding
    back B's first acquire 1.5 s. The old control failed "the control:
    B took no shard", the new one passed. Beside 4 and 16 fullfsync
    committers, 3 rounds each, both passed: the recorded miss needs a
    starved process, not only a busy disk.
  - `test/runner-life-mutants.mjs`, in Cluster's steps: mutant
    `same-process-dead` (a runner of this process judged dead whatever
    its lease keeping) is caught ("A took the shard of B"), failing
    exactly RL1, run alone through `SHEM_RUNNER_LIFE_ONLY`.
- 2027-01-01: lock-ops LO20 fixed: its control was wrong, not the code,
  as RL1's was. The kept failure (`test-2027-01-01T02-37-04-429Z-Y8Vhr1`)
  is "the control: shard 1 not taken back", the acquire answering `[]`,
  not the SqlError on a release this log listed above. One acquire's
  answer holds only what it took within half an interval; LO20's
  control that R took both shards, and LO17's and LO20's that shard 1
  was taken back, now ask until R holds them (the answers or the lock
  rows), each waiting on its own commit, with no sleep. The file's other
  acquires time the acquire itself and are left as they are.
  - Fail-first (`/Users/john/.tmp/agent-459/lo20/hold.log`): copies of
    the built test with `blockLocks` holding back the lock writes after
    the release 1.5 s. The old control failed "the control: shard 1 not
    taken back", the new one passed.
  - `test/lock-ops-mutants.mjs`, in Cluster's steps: mutant
    `release-keeps-generation` (a take after this runner's own release
    keeps the old generation) is caught ("after a release and a new
    acquire the take answered generation 5, not 6"), failing exactly
    LO20, run alone through `SHEM_LOCK_OPS_ONLY`.
- 2027-01-01: gates-derive GD6 fixed: its control was wrong, not the
  probe. It asked for the holder to hold the file about half the time
  (0.3 to 0.7), a control of the holder's timing: Atomics.wait woke 5
  to 10 ms late on a quiet machine (median 4.8 ms, `gd6h/late.cjs`) and
  more under load, stretching the holds to 0.76 to 0.89, and at load 15
  they slipped off the slots' middles however the holder waited. GD6
  now checks what it guards against, the probe's aliasing, on the probe
  itself: a probe with fixed slots says where in its slot each counted
  sample fell, and those places must be uniform (Kolmogorov-Smirnov's D
  within 2.28/√m, the tail 4 σ leave). ρ is still judged against the
  holds the holder measured, within 4 σ. How strongly a run tests ρ in
  phase, the share of slot middles the holds covered, is reported, not
  judged. The holder's next slot also counted from slot starts, so a
  commit woken past its slot's end skipped a slot still ahead (34 of
  120 when it held to seven eighths, quiet); it now counts from the
  quarter mark. A densifying probe's child is as before.
  - Fail-first (`/Users/john/.tmp/agent-459/gd6/evidence.log`, no
    machine load): copies of the built test, their holders the same but
    asking from 1/16 of each slot to 13/16. The old control failed "the
    other held the file 0.824 of the time, not about half", as in the
    kept runs. The new check passed at 0.820 (D 0.058 of 0.149). The whole file
    passed through the runner.
  - `test/gates-derive-mutants.mjs`: mutant `sample-mid-slot` (each
    sample at its slot's middle) is caught ("the probe's samples are not
    uniform in their slots"), failing exactly GD6, run alone.
- 2027-01-01: gates-derive GD8 fixed, decision 1079: the probe was
  right and the check could not apply under load. Its floor, its own
  hold and its spin each over its 10% share, rises with load by design.
  At `synchronous = full`, another suite's disk load held its commits
  67 ms each (the kept run: a floor of 667 ms, the first-look
  precondition failing). At load 15 to 20 the spin, following the
  timers' lateness, mixed its slots from 30 to a few hundred ms: 157 to
  295 samples, 61 to 71 effective, against 494 to 599 needed, and no
  verdict by 55 s. GD8 checks the steering, not the disk, so its probe
  (a new `probe` option) and its contender commit at `synchronous =
  off`. It judges whenever its samples suffice, up to the deadline.
  Only at the deadline, still sparse, is it a no-verdict, and only when
  the samples it had and the samples its floors let it take as they
  passed both fall short of the need at ρ's band top then, with those
  numbers printed. Otherwise it fails.
  - Fail-first (`/Users/john/.tmp/agent-459/gd8/evidence.log`, no
    machine load): copies of the built test with the probe's floor
    forced. With 600 ms from the start (case A), the old check failed at
    its first look as a fault ("the probe cannot densify here"); the new
    one waited to the deadline and gave no verdict ("93 effective
    samples of the 305 a verdict needs ... its floors ... let it take at
    most 93"). With 300 ms after the first look (case B), both reached a
    verdict (the old at 53 s, the new at 51 s).
  - Quiet, at load 15 (no quieter machine today): GD8 reached a verdict
    in 3 of 3 runs, in 4.3 to 6.7 s, and in the whole file through the
    runner. The batch caught `densify-never` and `stops-early` in their
    words, each failing exactly GD8.
  - Unverified, seen once: one run of the first version failed "the
    other held the file 0.003 of the time", the contender apparently
    not holding. Its build: GD8's first version, uncommitted on
    9fd98ad46 in agent-459's scratch tree (the contender and probe
    already at `synchronous = off`, the first-look decline still in).
    Its output, GD8 alone, run 2 of 3:
    `/Users/john/.tmp/agent-459/gd8/sighting-held-0.003.out`. Not seen
    in the runs since (three alone, two copies, the whole file, the
    batch). The message now gives the holds said, ρ and the time. If it
    recurs on the landed build (871eed4f8 or later), it is its own
    ticket at once.
- 2027-01-01: RL1's asking loop bounded by what it saw committed. In
  T425-C1's Cluster suite (load 17) `store-law-mutants.mjs` missed
  mutant `registry-ignored`: RL1 failed, but on the check's 60 s
  timeout, not its words "once B's scope closed" (kept in
  `/Users/john/.tmp/agent-459/l457d/cluster-test.log`). The loop RL1's
  fix added asks until the runner holds the shard, so under the mutant
  it asked until the limit. It now fails, in its own words, at the
  second commit of the runner's seen without the shard, its lock row
  not the runner's (the provider's `acquired` hook, called as each take
  commits; the first may be of an acquire answered early and committed
  late). The check was wrong, not the code.
  - The fail-first is the kept miss above. With the fix, the batch
    catches `registry-ignored` in its words, failing exactly RL1, and
    `time-rule-only` as before; RL1 to RL5 passed alone 3 of 3.
- 2027-01-01: lock-ops's other one-answer controls fixed as LO20's
  were. In T425-C1's Cluster suite (load 17) LO3 failed "the control:
  shard 5 not taken", its first acquire answering `[]` (kept in
  `/Users/john/.tmp/agent-459/l457d/cluster-test.log`). Every control
  that read one acquire's answer for a free shard (LO2, LO3, LO5 and
  its take again, LO6, LO7, LO11, LO12, LO13, LO14, LO15, LO16's three,
  LO23 and LO24) now asks through `heldByR` until the runner holds it,
  the helper taking any runner and moved above the first check. The
  acquires whose answer is the property (LO1, LO2's held file, and the
  ones that time the acquire) are left as they are. The checks were
  wrong, not the code.
  - Fail-first (`/Users/john/.tmp/agent-459/lo3/hold.log`): copies of
    the built test with `blockLocks` holding back the lock writes from
    LO3's first acquire 1.5 s. The old control failed "the control:
    shard 5 not taken", the new one passed. The whole file passed
    through the runner, and `lock-ops-mutants.mjs` still catches
    `release-keeps-generation`, failing exactly LO20.
- 2027-01-01: ticket425's T425-C1 fixed: its judgement was wrong, not
  the code. The run's entity answers an Attach that comes while its run
  is leaving at `max(now, leftAt + bound)`: at once when the Attach
  itself came past the bound (`src/shem-cluster.ts`, by design since
  ticket 425). The check required `due - left <= bound` alone, so a next
  call's Attach delayed by load failed it (1584 to 4617 ms in the kept
  runs). The test hook `fnUnended` now also gives when the Attach was
  handled (`asked`), and the check requires `due - left <= bound` or
  `due === asked`. A due counted from the Attach (mutant
  `attach-clock-restarted`, its edit updated to the new line) is still
  caught, with the other three mutants and the self-test.
  - Fail-first (`/Users/john/.tmp/agent-459/t425/evidence.log`): copies
    of the built test starting the next call 2 s after the run was left.
    The old judgement failed "due within one bound ... (2025 ms)", the
    new one passed.
  - Its other load failure, the next call ending `Unconfirmed` (the
    caller's own bound ended it first), is ticket 491's.
- 2027-01-01: RL1's asking loop (bab602a66) broke Cluster's first step,
  the gen-try gate: it cleared the commits it saw in a `finally` around
  a `yield*`, which an Effect failure or interruption skips. It now
  clears them in `Effect.ensuring`. The gate passes, RL1 passes alone,
  and `store-law-mutants.mjs` and `runner-life-mutants.mjs` still catch
  their mutants.
- 2027-01-01: ticket31's misses, on this ticket's first list, were a
  code fault, not a missing gate: a run again after its caller heard the
  end was never stopped. Fixed in ticket 477.
- 2027-01-01: another wall bound for this list, from ticket 477's
  Cluster npm test (load 18 to 27): lock-ops LO3 failed "another runner
  took shard 5 8225 ms after its last renewal, past the lease" (kept in
  `/Users/john/.shem-test-failures/test-2027-01-01T12-06-49-818Z-tGwBPB/lock-ops.log`).
  Its bound is the lease plus a fixed 2 s for SQLite's whole-second
  times, against the wall clock between the check's own reads. It
  passed alone after. To do, as RL1 and LO20 were judged: by the lease
  actually lapsing and the shard being taken (the lock row's times and
  the taker's commit), not by the wall clock. Unverified: whether the
  6.2 s past the renewal were spent before the other runner asked.
- 2027-01-01: LO3 is judged by the lease lapsing and the shard being
  taken, not by the wall clock. It reads the shard's last renewal from
  its lock row (`acquired_at`). It then requires that every acquire of
  the other runner asked once the lease had lapsed (the renewal plus
  the lease and SQLite's whole second) takes the shard as it commits
  (the provider's `acquired` hook), and that no refresh renews the row
  meanwhile. It asks until the row is the other runner's, with no sleep
  between the acquires. A take before the lapse is not judged: the
  file, held past the busy timeout so the delete fails, is held past
  the lease too. Two mutants in `lock-ops-mutants.mjs`, each failing
  exactly LO3: `refresh-renews-released` ("shard 5's lock, released,
  was renewed by a refresh") and `lease-never-lapses` ("past the lease,
  did not take it").
  - Fail-first (`/Users/john/.tmp/agent-459/lo3b/hold.log` and
    `hold-final.log`): copies of the built test with every lock write
    held back 3 s as the other runner begins. The old bound failed 3 of
    3 ("took shard 5 9881 ms after its last renewal, past the lease");
    the new judgement passed 3 of 3, the take committed about 10 s
    after the renewal for an acquire asked at about 7 s.
- 2027-01-01: no check caught a take before the holder's lease lapsed,
  LO3's safety half. RL1's `time-rule-only` covers only a holder alive
  in this process, and no mutant edited the take's time clause. New
  LO26 is deterministic: a lock row of a holder with no identity row
  (judged by time alone), renewed now, is not taken by any acquire
  that commits within the lease (each commit heard through the
  `acquired` hook, judged against the row's write). Its control: the
  same row, set past the lease, is taken. The new mutant
  `take-before-lapse` (the time clause made `< 0`) fails exactly LO26
  ("within its lease"). lock-ops' manifest count is now 26.
- 2027-01-01: store-busy SB-4 fixed: its control was wrong, not the
  code. Its first acquire's answer had to be the shard, but an acquire
  answers what its commit took within half an interval, and the rest
  at the next acquire. full443-f2's `[]` was a commit that the loaded
  process stretched past that. The control now asks until the runner
  holds the shard (`heldBy`, as lock-ops' `heldByR`). In the
  fail-first, another process held the file's write lock for 1.5 s as
  the control's first acquire ran. The old control failed 3 of 3 in the
  suite's words (`[]` for `default:1`), and the new one passed 3 of 3.
  SB-4 had no mutant. New `store-busy-mutants.mjs` has one,
  `write-never-lapses` (a waiting write never lapses). It first failed
  SB-4 on the control about the write of no shard, which landed once
  the lock was let go, so the claim is now judged first. The mutant
  then fails exactly SB-4 on the claim it breaks, the wait's bound
  ("past the lease and one back-off": the fenced writes were refused
  9 s after the lock was taken, only as they landed).
- 2027-01-01: ticket32 T32-15 fixed: its check was wrong, not the
  code. It retried at once after the first attach heard the end, and
  required the outcome, with a retention of 1 s. A loaded process that
  started the retry more than 1 s after the record's deadline was
  stamped made the retry one past the retention, and its
  `ReceiptNotFound` was right. The retry is now judged by the record's
  own deadline, read once the first attach heard the end. A retry begun
  before the deadline must hear the outcome. One begun past it, or with
  the deadline unreadable, gives no verdict (decision 1170), not a
  miss. No bound is changed. In the fail-first the retry was held
  R + 200 ms: the old check failed 3 of 3 in every world, in the suite's
  words (`Success(7) / Failure(... ReceiptNotFound ...)`), and the new
  one gave no verdict 3 of 3 ("the retry began 201 ms past its record's
  deadline"). Unheld, it passed in every world through the runner. New
  `ticket32-mutants.mjs` plants `ended-not-attached` (an attach to a
  stamped end finds no record, its deadline ahead or not). The batch
  catches it, failing exactly T32-15 Cluster ("the retry within the
  retention").
- 2027-01-01: close-frozen's CB1 fixed: its check was wrong, not the
  code. The mutant `refusal-skips-then` breaks a path CB1 reached only
  when a borrower's pause happened to end past the close's deadline, so
  its catch depended on timing (ticket 393). CB1 now makes the path
  certain with a handshake. Urgent work the check asks itself (a
  runner health write that matches no row, in the runner's context) is
  lent the connection as a statement of the close pauses for the
  stopped holder's lock. Its pause is held, through the new test hook
  `borrowerPause`, until the provider's own step "deadline passed"
  (`closeStep`, as the deadline's timer fires). Its wait to give the
  connection back is then asked past the deadline and refused, and must
  still give the lender its own back. A control requires at least one
  borrower to have given the connection back past the deadline (the
  provider's trace "borrower gives back past the deadline"). Outside a
  test the hooks are absent and the code path is as before.
  - Fail-first (`/Users/john/.tmp/agent-459/cb1/evidence.log` and
    `evidence-6000.log`): the built test as before and as fixed, against
    a copy of the built provider with `refusal-skips-then` applied. At
    the 2 s deadline the old test missed the mutant 1 of 5 times (the
    path reached 0 times in that run), the new one caught it 5 of 5. At
    a 6 s deadline, past a statement's 5 s busy limit, the old test
    missed it 3 of 3 (the path never reached), the new one caught it 3
    of 3.
  - CB1 alone through the runner passed 3 of 3 at load 30 (1 borrower
    and 1 urgent write each). `close-frozen-mutants.mjs` caught all five
    mutants, each failing exactly its check.
  - Closes ticket 393, the same miss.
  - In its own Cluster suite (load 19) the first version's control
    failed, a no-verdict: the deadline's timer fired 560 ms late, while
    statements were already refused past the deadline by the clock
    (`closePast`), so the held borrower resumed after the close had
    ended, and the control counted before it resumed. The provider now
    says "deadline passed" once, as the deadline is first found past,
    by `closePast` or its timer, whichever comes first; and the control
    awaits the check's own urgent writes before it counts. Rerun on that
    tree (`cb1/evidence2.log`, `evidence2-6000.log`): the old test
    caught the mutant 5 of 5 at 2 s and 0 of 3 at 6 s, the new one 5 of
    5 and 3 of 3; CB1 alone 3 of 3; the batch exact.
  - In its second Cluster suite (load 15 to 21) the control failed
    again: "no borrower lent the connection gave it back past the
    deadline (2 urgent write(s) of the check's asked)". The close kept
    its claim (it ended at about 2.5 s); the path was not set up. The
    host's steps took the whole 2 s deadline, so no plain grant came
    before it, and the check's borrower was asked only after it (kept:
    `/Users/john/.tmp/agent-459/cb1-miss2/close-frozen.log`). Fixed by
    order: a new provider test hook, `closeStartPause(by)`, awaited by
    the host's close before it sets its deadline. CB1 holds it, makes a
    lender (a plain write in the runner's context, which waits on the
    stopped holder's lock), asks its urgent write on the next plain
    grant, and lets the close go on at the borrower's first pause,
    lent. Each ask is logged with its time and outcome.
  - Fail-first (`/Users/john/.tmp/agent-459/cb1b/ff.log`): the loop
    stalled through the host's 2 s deadline, the suite's condition.
    The old setup failed 3 of 3 in the suite's words, the new one
    passed 3 of 3, each borrower lent before the deadline was set.
  - `refusal-skips-then`'s words moved from "the close did not end
    within" to "a lender of the connection did not end within". The
    claim the mutant breaks is that a lender gets back the connection
    it lent: a refusal that skips its continuation leaves the lender
    hanging, whoever the lender is. The lender had been a statement of
    the close, so the close hung; it is now CB1's own write, a statement
    in the runner's context that must end within the close's bound
    like the close's own, and CB1 judges it there. All five mutants are
    caught, each failing exactly its check.
- 2027-01-01: agent-459: a new item, from CB1's final Cluster suite
  (load about 38): frozen-writer FW1 failed its fixed renewal bound,
  `BOUND = 1_000 + 3_000` ms after the holder lets the lock go. Its
  message, built once the wait gave up, says every shard was by then
  renewed by both runners ("0 of 300 shard(s) not renewed ()"), so the
  renewals came, later than the wall bound. CB1's change does not reach
  it. frozen-writer sets neither `borrowerPause` nor `closeStartPause`,
  and no close deadline was set during the window: p's close set it at
  15:51:14.698, after the wait ended. So the borrower's path ran as
  before. Alone, it passed. To do: judge FW1's renewal by progress (each
  runner's renewals against the gates' probe), not a 4 s wall. The kept
  folder that would have shown who held the connection had been deleted
  by the runner (ticket 515).
- 2027-01-01: agent-459: SQ4 (sqlite-one-writer) is fixed: the check
  was wrong. Its claim is that no transaction or Store write of the two
  runners' loop fails or stalls. It judged the stall by the loop's whole
  time, a fixed 20 s, and a process the suite's load starved ran the
  loop slowly with no stall at all ("took 23146 ms" in full443-f2). SQ4
  now runs the gates' probe on its file, so the file's occupancy `ρ`
  over the loop is known, and judges the time the file was idle while
  the loop still had work, `(1 - ρ) × T`. The loop is the file's only
  load, its commits one after another on the one connection, so the
  thread stopped, or a turn not handed on, is idle time. Idle time past
  the fixed 20 s is a stall. The verdict reads `ρ`'s 2σ band: all of it
  under the bound passes, all of it over fails ("stalled: "). A band
  across the bound runs the loop again, up to five rounds, then gives
  no verdict, which fails. The loop is cut off once the band's low end
  passes the bound. A loop shorter than the bound cannot have stalled
  past it, so passes whatever its samples.
  - Fail-first (`/Users/john/.tmp/agent-459/sq4/ff-duty95.out`): the
    test process was stopped 95 ms of each 100 ms while it ran SQ4
    (SIGSTOP and SIGCONT, a starved process without loading the
    machine). The old check failed 3 of 3 in the suite's words ("took
    22702 ms", 46015, 52150). The new one passed 3 of 3: the file was
    idle 2.7 to 6.8 s of loops of 24 to 39 s, `ρ` 0.80 to 0.89 over 176
    to 202 samples. At 90 ms of 100 the old check passed 3 of 3.
  - New mutant `handover-stalls` (`store-law-mutants.mjs`): each time a
    holder lets the connection go, the thread stops 500 ms before the
    next is given it, as a synchronous wait did. SQ4 fails "stalled: "
    (its probe found `ρ` 0.19), with SQ2, whose event loop it stops.
  - Tried first: the gates' gate, `base + k × L`, with k the loop's 800
    commits. It counts each commit's wait behind the load, and here the
    loop is the load (`ρ` 0.94), so it took the gate to about 195 s and
    gave no verdict once at `ρ` 0.97. An outside process holding the
    lock most of the time (190 ms of each 200) did not slow the loop
    past 4 s, so it was no fail-first.
- 2027-01-01: agent-459: FW1 (frozen-writer) is fixed: the check was
  wrong. Its renewal claim was a fixed 4 s (the refresh interval and the
  lease's margin) from the holder's release, judged by when the check's
  own polls looked. A file busy after the freeze, as a loaded disk is,
  renews every lock later, and that is no fault. The claim now:
  - each runner's first refresh once the file is free (the first commit
    that renews any lock of its) renews every lock it held, in one
    commit ("renewed only" otherwise);
  - that commit comes within the lease from the release, by the file's
    own time (the `acquired_at` it wrote, at most a second early), past
    which a lock is lost whatever the load ("not renewed within the
    lease");
  - no runner says its lease lapsed after the release either.
  The wait looks until both runners have renewed, and once more when
  the lease has passed by the check's clock, so a look that comes late
  still sees a renewal made in time.
  - Fail-first (`/Users/john/.tmp/agent-459/fw1-ff-busy.out`): a second
    writer took the file's lock as the holder let it go and held it 6 s,
    within the lease. The old check failed 3 of 3 in the suite's words
    ("not held again: 300 of 300 shard(s) not renewed", and 150 of 300
    once). The new one passed 3 of 3, every lock renewed at each
    runner's first refresh, by 5.5 to 5.9 s. Starving c, or the test
    process, of CPU after the release did not delay the renewal: the
    refresh the freeze held commits as the lock frees.
  - New mutants (`frozen-writer-mutants.mjs`): `refresh-renews-half` (a
    refresh renews half the locks it holds: "renewed only") and
    `refresh-stuck` (an operation of 5 s or more, the refresh the freeze
    held, keeps its mark, so no refresh is made again: "not renewed
    within the lease"). With `lapse-by-time`, each fails exactly FW1,
    and the self-test stays not caught.
- 2027-01-01: agent-459: two new items, from 505's Cluster suite (load
  26 to 35). Each passed alone on 505's tree after the suite, and
  neither is in the path 505 changes:
  - commit-off-loop CO-2: "the event loop stopped for 1521 ms while the
    commit was held", against a fixed 1 s gap.
  - store-busy SB-4, its Stalled half: "the write of no shard was
    refused 6399 ms after the lock was taken, not at the lease (6000
    ms)", against a fixed lease + 100 ms. 505's tree predates the SB-4
    fix (5a343fae3), but that fix changed the control and the Fenced
    half, not this bound, which main still has (`store-busy.ts`).
- 2027-01-01: agent-459: SQ4's landing (9747927ef) broke Cluster's LP1
  on main (a19f's report): `sqlite-one-writer` imported the gates'
  probe but was not in the manifest's liveness phase, and SQ4's rows
  did not include `liveness-phase-check.mjs`. It is now marked, and
  LP1 and its two mutants pass.
- 2027-01-01: agent-459: store-busy SB-4's Stalled half is fixed: the
  check was wrong. It judged the refusal of the write of no shard by
  the wall clock, at most the lease plus 100 ms from the lock being
  taken. The store looks again every `BUSY_PAUSE` (2 ms) and refuses
  the write at its first look past the lease, so a later refusal is
  the process's turns coming late, not the write waiting on. The claim
  is now judged by the event loop: not before the lease, by the clock
  (kept), and no longer, by at most two of a 10 ms interval's turns
  running past the lease while the write still waited. A write waiting
  on past its lease lets turn after turn run.
  - Fail-first (`/Users/john/.tmp/agent-459/t457sb/ff2/`): the test
    process was stopped once, for 600 ms from 150 ms before the lease
    (SIGSTOP, SIGCONT). The old check failed 3 of 3 in the suite's
    words ("refused 6266 ms after the lock was taken, not at the
    lease", 6274, 6125); the new one passed 3 of 3. A duty cycle of 90
    ms in each 100 passed both, under the old 100 ms.
  - New mutant `stall-late` (`store-busy-mutants.mjs`): the write of no
    shard refused 300 ms past its lease. It fails exactly SB-4 ("turns
    of the event loop ran past the lease").
- 2027-01-01: agent-459: commit-off-loop CO-2's loop gap is fixed: the
  check was wrong. Its claim is that a commit held in the worker does
  not stop the event loop. It judged that by a fixed 1 s gap, which a
  loaded machine stopping the whole process also makes ("stopped for
  1521 ms" in 505's suite, with the port answering on time). Held on
  the loop, the commit stops it for the whole hold (the worker's
  synchronous wait of `HOLD`, 3 s), a gap of `HOLD` or more. So CO-2
  now judges the gap against the hold, not a wall. Its three claims
  (the port's answer, the timer, the gap) are all judged and all said
  in one failure. The port's and the timer's 1 s bounds are unchanged.
  - Fail-first (`/Users/john/.tmp/agent-459/t457co/ff/`): the test
    process and its HTTP probe were stopped together once, for 1,500
    ms, 800 ms into the hold. The old check failed 3 of 3 in the
    suite's words ("stopped for 1517 ms", 1504, 1509); the new one
    passed 3 of 3, the port and the timer on time.
  - New mutant `commit-on-loop-gap` (`commit-off-loop-mutants.mjs`, the
    commit on the loop, as `commit-on-loop-http`): caught by CO-2's
    gap claim ("as long as the hold"), with the same exact set.
- 2027-01-01: agent-459: closed. pre-read's PR4, the ninth item, was
  already fixed by ticket 167 (72615d63f): PR4 says each commit and
  read as it makes it (`# PR4 ...`), so the runner's 3 s silence
  deadline measures one commit's stall, never the length of its 21
  states on a saturated disk. No bound was raised. With CO-2 and SB-4's
  Stalled half, every item on this ticket's list is fixed, each judged
  by the storage's probe, by progress or by order, fail-first, with a
  mutant of its claim.
