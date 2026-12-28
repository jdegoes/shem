---
id: 111
title: "Core: turns parked behind a waiting turn have no bound on any provider"
state: open
kind: bug
area: [core, provider-memory, provider-sqlite, provider-cloudflare, provider-cluster, provider-golem]
assignee: unassigned
created: 2026-12-19
updated: 2026-12-27
decisions: [391, 794, 797, 798, 799, 800, 801, 803, 828]
resolution: null
closed_by: null
---

## Problem

When an actor's turn waits for room (a caller's back-pressure, see
`internal/bounds.ts`), the inbound wires that arrive behind it are parked
in the actor's state until it can go on. What a single call holds is
bounded (`HELD_ELEMENTS`, `HELD_CHARS`), but the number of parked wires
is not: every provider parks them the same way (memory's `roomWaits`,
Golem's caller-room `park`), so the actor's state can grow without bound
while one turn waits.

Found by ticket 32's agent on 2026-12-19 while it bounded the input an
actor keeps for a call before its worker names the input slot (decision
591). It is the same on every provider, so it is not a difference between
providers (decision 391), but it is growth without a bound.

## Fix

Bound the parked wires per actor on every provider, and decide what a
sender hears once the bound is reached: back-pressure through the sender's
own room (an awaiting sender waits), or a named refusal for a trigger. Add
a property over every provider (a flood of turns behind one waiting turn:
the actor's state stays within the bound, nothing is lost or reordered) and
a mutant that removes the bound.

## Ruling (John, 2026-12-25)

"We do need backpressure. I might separate input and output limit. But
everything needs to be doubly-back-pressured. If this cannot be done,
involve me in finding a solution." So: design (a), every sender on every
provider back-pressured in both directions, the input limits their own
constants (`HELD_INPUT_ELEMENTS`, `HELD_INPUT_CHARS`), decision 794.

## Stage 1: core, memory and SQLite (2026-12-25)

What was parked behind a waiting turn was, nearly all of it, the input
its caller kept sending: nothing held a sender back. Now:

- `internal/bounds.ts`: the input bound and its law beside the output
  one; `hasInputRoom`.
- `internal/forms.ts`: a caller in Effect code takes its next element
  from its input only while its invocation has room, the port telling it
  of each element applied (`InvocationPort.start`'s `applied`). A port
  says it does with `applies: true`; one that does not (Cloudflare's and
  Golem's, and Cluster's own channel, until their stages) is unchanged.
- `internal/local.ts` (memory, SQLite): an element a client sent is
  applied once the turn handling it is saved, or once dropped; a stream
  between actors (an actor's input to a request it made, a callee's
  output to an actor calling it) is counted from the turn that sends on
  it until its receiver applies each element (`streams`, `counted`), and
  a turn that would leave it past the bound waits as for a client's
  output (`roomFor`, `roomNeeded`). A function run's element counts as
  applied once the run takes it (`CallInput.took`, `execute.ts`).
- Memory's room waits retried every message behind a turn on each read,
  each parking again: quadratic, minutes with 10,000 behind. Now the
  first is tried, and the next only once it is applied
  (`RoomWait.trying`).
- `Http.provider` puts an element in its request's body only as fetch
  reads it; `Http.handler` already read a body only as its call took it.
- `TestRuntime` tells each element applied once its queue delivered it.
- Check `test/input-bound.ts` (IB1 to IB9: an echo, a relay of four
  streams, a function run that holds back, a function through the
  provider, and HTTP both ways; by count on memory, by characters on
  SQLite), and `test/input-bound-mutants.mjs` (four mutants, each caught
  by name, and a self-test).

Left for the next stages: Effect Cluster (its Effect-code caller sends
through `ShemCall`'s persisted `Send`, unbounded; actor streams through the
outbox; a function's input through `Input`), Cloudflare (`/feed` answers once
the turn is stored, a ready acknowledgement; a function object's `/fn`
answers once stored, not taken; actor streams through the outbox) and
Golem (the callee's applied count relayed to the sender as `room` is
today). The survey of each is in this session's record.

## Cycles of waits (coordinator, for John, 2026-12-25)

A stage-1 law said two parties that each wait on the other's full stream
wait for ever, documented. John has said hangs are horrendous, and a
documented hang is still a hang. Of the options sent (detect the wait-for
cycle; bound any one wait; let one direction spill, which breaks the
ruling), the coordinator chose detection, provisionally, pending John:
on every provider, the wait that closes a cycle ends with a typed
`BackpressureCycle` naming the chain; generation-checked probes with one
re-check on the distributed providers, Golem's fire-and-forget; no bound
on a single wait for now. Conditions: a probe delayed on a distributed
provider has its delay derived from what it waits on, written down, not
guessed; per-pair message order on Golem and Cloudflare is verified from
source (file and line) before it is relied on.

Sources read: Chandy, Misra and Haas, "Distributed Deadlock Detection",
ACM TOCS 1(2), 1983, pp. 144 to 151 (FIFO between each pair, p. 144; a
process that accepts its own probe is deadlocked, p. 149; only an idle
process forwards probes, and one that runs again clears what it
depended on, pp. 149 and 150); PostgreSQL 13.3.4 Deadlocks (one of the
transactions is aborted, which one is not predictable) and
`deadlock_timeout` (the check is costly, so it runs after a wait of 1 s
by default).

A function run is the one party whose wait Shem cannot see whole: its
element to its actor may wait while another fiber of the run would still
take input. Of the three ways sent ((1) a run is blocked whenever its
element waits and its input holds elements it has not taken; (2) actor
cycles only; (3) as (1), confirmed over a window), (3) was accepted,
provisionally, pending John, who is asked whether he prefers (2), which
never ends a live call but hangs through runs. Its conditions: the run's
edge counts only if it took nothing across the whole window from the
probe to the re-check, and any take starts it again; the guide states the
law plainly; the self-test has a slow taker within the window, not ended,
and one slower, ended, documented as the known cost. Decision 798.

## Stage 2: Effect Cluster, and cycles on memory and SQLite (2026-12-25)

- Effect Cluster keeps the input bound (decision 797, protocol 4): an
  actor's entity saves what it applied of each call's input
  (`~applied/<handle>`) with its turn, and a function run's entity what
  its run took; a caller in Effect code with no room marks its wait
  (`~inwait/<handle>`), looks again once the mark is written, and waits
  on its call's entity (`AwaitApplied`), woken by a persisted `Applied`;
  an actor's turn waits for room on its input to an actor or a run
  (`sentIn`, keys under `IN`) as for output, woken by `Room`; and a
  run's element to the actor calling it waits on the actor's saved read
  mark (`~roomwait/<handle>` naming the run), woken by `FnRoom`. The new
  messages are added to their entities (`ADDED` in
  `test/protocol-boundary.ts`: the frozen shapes of protocol 3 stay).
  Checks `test/input-bound.ts` (IBC1 to IBC4) and
  `test/input-bound-mutants.mjs` (four mutants, a self-test).
- Memory and SQLite end a cycle of waits (decision 798, provisional):
  `internal/local.ts` follows the waits (`cycleFrom`: a parked turn waits
  on each receiver of a stream it lacks room on; a run whose element to
  its actor waits to be applied waits on that actor). A cycle of actors
  ends at once; one through a run once every run on it took nothing over
  a window of twice the longest pause between takes it has shown since
  it began, the window derived from the run's own pace, not a guess, and
  begun again at any take. The call whose stream the closing wait is on
  ends `Unavailable` `BackpressureCycle` (its `chain` naming each party,
  `ran: true`) for its caller, ahead of what waits behind it, and its
  callee is let go. Checks `test/backpressure-cycle.ts` (BC1 to BC6:
  actors on memory and SQLite, a sequential run, an acyclic chain, a
  slow taker within its window, one past it) and
  `test/backpressure-cycle-mutants.mjs` (a waiter that never finds
  itself, a dead end taken for a cycle, a run's take ignored; a
  self-test).

Left: cycles on Effect Cluster, Cloudflare and Golem, and the input bound
on Cloudflare and Golem.

## Stage 2's commits (2026-12-25)

The coordinator ruled audit5-stall a change-only failure: it failed in
both of stage 2's full Cluster runs and passed in main's like-for-like
run (10fcd8fb, same worktree, same lock). Starvation does not clear it,
since stage 2 may add to it: every Cluster commit is a synchronous fsync
on the event loop (ticket 113).

Measured (a scratch harness, kept at
`/Users/john/.tmp/agent-a823-logs/t111/measure-t111.mjs` and run from
`code/shem-cluster`, counting every `node:sqlite` statement in the
process; a commit is a `COMMIT`, or a write made outside a transaction).
One runner on one SQLite file, elements of 200 characters, each read
back, the difference between 120 and 20 elements, three rounds each,
alone. Commits an element:

| Path | main 10fcd8fb | stage 2 d0fe6d0d | fixed |
| --- | --- | --- | --- |
| caller in Effect code to an actor | 16.3 | 17.3 | 16.3 |
| through a relay actor | 26.4 | 29.6 | 26.4 |
| actor feeding a function run | 24.4 | 27.6 | 22.9 |
| function run streaming to an actor | 16.3 | 16.2 | 14.5 |

Bytes bound into writes an element moved by under 5% (caller 8,115 to
8,276; relay 17,300 to 18,120; feeding a run 16,975 to 17,520; the
run's output 19,140 to 16,730).

Cause, from the writes by key: every store write was its own commit
(`pump` batches only writes already queued together), and stage 2 added
a `~applied/` mark to each turn that applies input, a `~read/` mark to
an actor's turn reading a request of its own, and a run's `~applied/`
mark as it takes. Fix (decision 801): a turn's writes are issued
together (`TOGETHER`: the file's pump held while `save` issues them,
then made in one transaction), and a run's mark as it takes is made with
the file's next write (`SOON`, at the latest at the end of that turn of
the event loop). The run's first take may still be made alone, as
nothing else writes then. Checked by `test/turn-one-commit.ts` (TOC1,
TOC2) and its mutants.

### audit5-stall's cause (2026-12-25)

With the fix (42a79bc0), audit5-stall still failed in both full Cluster
runs under the lock (17:35 to 17:56), with the host's own heartbeat
error (`no heartbeat of localhost:<host> ended within 12000 ms`). Of the
60 full-suite logs on this machine that ran it, those labelled base or
main (two pathological runs left out) passed 8 and failed 8, so one
main run cannot judge it. Traced alone, with a preloaded `node:sqlite`
tracer in the host and the caller
(`/Users/john/.tmp/agent-a823-logs/t111/trace.mjs`; traces in
`/Users/john/.tmp/agent-a823-logs/t111/a5trace-*/`):

- Passing runs: the test's SIGSTOP landed between the caller's writes
  (its last statement an autocommit that had ended, no transaction
  open), and the host's heartbeat committed every second through the
  stop.
- With the caller made to take the file's write lock (`BEGIN
  IMMEDIATE`, as a commit under way holds it) once the host's `~call/`
  record is in the file, and stop itself there: 2 of 2 failed with the
  suite's signature, "lease lapsed ... confirmed none of 300 shard(s)
  within 12000 ms", then "did not hear interruption (done)". In one, the
  host made 14,301 statements during the 14 s stop, every one refused
  "database is locked" (9,205 `BEGIN IMMEDIATE`, its heartbeat's
  transaction among them; 5,096 store writes), and its first heartbeat
  landed 1 ms after the caller resumed.

So a process stopped while it holds the file's write lock freezes every
other writer of the file, and after the lease less its margin (12 s)
every other runner drops its shards. Idle, the caller writes about
twice a second for 5 to 8 ms each, so a stop lands mid-write about 1%
of the time; under suite load commits take hundreds of milliseconds
(ticket 113), and the test's stop lands mid-write far more often
(inferred, not measured under load). This is main's, not ticket 111's.
mid-call-bound, ticket27 and ticket31, which failed in both runs with
the same heartbeat errors and no SIGSTOP, are ticket 113's fsync
starvation. The coordinator ruled so. John's decision 799 makes it a stated
limit of one SQLite file, not engineered around; the test's
determinism, the limit and the recovery after resume are ticket 159.

## Cycles through a run: the window rule removed (decision 800, 2026-12-25)

John's decision 800 keeps detection only where it is exact and cheap:
cycles of actors' turns on memory and SQLite. Decision 798's window
for function runs is removed from `internal/local.ts`: the run party
(`RUN`), `runEmits`, `runTakes`, `took` and the timed re-check. A run
is now no party of the wait-for graph, like a caller in Effect code, so
a cycle through one waits. In `test/backpressure-cycle.ts`, BC3 now
checks that a cycle through a run is not ended, and BC5 and BC6 (the
window's slow taker and its known cost) are gone. In the mutants,
window-ignored is replaced by run-as-party: a run counted a party, so
the cycle through it is ended, which BC3 catches. The self-test is now
dead-end-as-cycle judged by BC1. The guide, the website's streaming
guide and provider pages, and the Cluster README say a cycle through
a run waits. Cluster's
detection is built only if it is as exact there; on Cloudflare and
Golem a cycle waits and is documented as waiting (the coordinator
accepted that assessment).

## Stage 3: Cloudflare (decision 803, 2026-12-26)

Cloudflare keeps the input bound (references are to
`code/shem-cloudflare/src/shem-cloudflare.ts`):

- The Worker's port (`portOf`), which every caller in Effect code and
  `Http.handler`'s request bodies go through, says it keeps the bound
  (`applies`, `size`) and tells each element applied once its object
  answers it. `/feed` already answered once the turn handling the
  element was stored. `/fn`, asked with `taken`, still answers once the
  element is stored, and its answer's body now ends once the call's run
  takes it (`fnReceiveTaking`, `takes`). What the caller sends after,
  its interruption among them, waits only for the store, never for a
  run that may take nothing more.
- A stream between actors is counted by the sending actor's object from
  the snapshot of the turn that sends on it until its receiver applied
  each element (`streamKeyOf`, `streams`). An element to an actor
  counts while it is in the outbox (`out:`), which an actor leaves once
  it stored the turn applying it. An element to a function call counts
  until the function object reports the run took it (`/fntook`,
  `reportTook`); its record (`fin:<handle>:<seq>`) is kept with the
  snapshot, deleted by the report, by the call's end heard, or by this
  actor interrupting the call. A turn that would leave a stream past
  its bound waits for room as for a caller's output (`roomNeeded`,
  `hasRoom`).
- A function run's element to the actor calling it already waited
  until that actor applied it (`fnAnswer`, `hold`). Effect code calling
  a function (`Fn.client`) runs it in its own isolate, its run pulling
  its input, so it is bounded as on memory.
- Checks `test/input-bound.mjs` (IBCF1 to IBCF5: an echo, a relay of
  four streams, an actor feeding a run that holds back, a client over
  HTTP to a function the Worker serves, and that client going away,
  which interrupts the run without the request-signal flag; elements
  of 1,000,000 characters, 8 of which fill a stream) and
  `test/input-bound-mutants.mjs` (five mutants, each caught by name,
  and a control).

Left: the input bound on Golem; cycle detection on Effect Cluster only
if it is exact there.

## Stage 4: Golem, callers outside an actor (decision 828, 2026-12-26)

Every sender outside an actor keeps the bound on Golem: a function
worker's port and the router, to an actor, a function call or a
re-attachment (`src/input-meter.ts`; the Golem README says how).
`scripts/input-bound.mjs` (the shared part), IB-G1 to IB-G4, checks
HTTP and a worker, to an actor and to a function call. Its five mutants
are in `scripts/input-bound-mutants.mjs`. Next: an actor's own calls,
both what it sends and what it is sent, with an `~applied` wire
between actors.

### IB-G3's hang: the check's callee waited for an end of input (2026-12-27)

ibg8's IB-G3 ran out its 5 minutes with all 30 elements sent and taken
(state kept in `/Users/john/.tmp/agent-a823-logs/t111/ibg3-hang/`).
The sender then waited for `ibslow`'s answer, and `ibslow` kept reading
its input slot for more. It answered only at its input's end. By
Shem's semantics no caller sends one ("A caller sends no end of input,
so a receiving callee decides when it has heard enough", the guide's
Defining). So the hang was in the check's test app, not in the
provider or in Golem. `ibslow` now takes `n` and answers once it has
taken that many. IB-G3 and IB-G4 pass 30 and check both the answer and
the tally. IB-G3, as ibg8 ran it, is the check that fails without the
fix.

Every package's test apps and checks (core, Effect Cluster,
Cloudflare, Golem) were searched for another callee that waits for its
input's end: `Pull.isDoneCause` on an input, the reducing `Stream.run*`
and `Channel.run*` over an input, and the comments "until the input
ends". `ibslow` was the only one:

- Every other receiving callee ends on an element it is sent.
  - On "." (`upper`, `upperwho`, `insink`, `a4recv`, `t28recv`).
  - On 0 (`hrtotal`, `pacedin`, `total`).
  - On its first element (`whohears`, `a4once`).
  - On an `{ op: "end" }` element (`hbreader`).
- `Fn.fold` decides by its step.
- `robustness.ts`'s `sum` reads forever on purpose: X7 checks that the
  end of what a caller pipes in never reaches it.
- The other `isDoneCause` reads are on a call's output, not on its input:
  `hbreader`'s `tryread` and `ibfeed`'s end.

### IB-G1 to IB-G4 pass; the mutants' sets (2026-12-27)

`ib-all`, the first run of IB-G1, IB-G3 and IB-G4 in one session,
failed all three. Each failure was a bug in the check's test app, not
in the provider:

- **IB-G1.** `ibecho`'s turn reads the test gate's log
  (`ShemLog.recentJson`), and its card did not grant that. Golem
  denied the read, and the agent failed for good. Traced components
  now grant it (`src/cards.ts`). `npm run cards -- --traced-check`
  (test.sh's setup) checks that a traced component grants it, that an
  untraced one grants no test-only method, and that a mutant granting
  it untraced is refused.
- **IB-G3 and IB-G4.** `ibslow`'s pull was under an `Effect.orDie`,
  which made the pull's `Done`, its answer, a defect. The run died
  having taken all 30. The `orDie` is gone. No other pull in code/ is
  under one.
- **IB-G1, again (`ib-all2`).** The check opened its gate with a plain
  `ShemLog.record`, which the log refuses (decision 566: its methods
  take the envelope), so the gate never opened. It now sends the
  envelope (`scripts/envelope.mjs`). The offline `envelope-gate.mjs`
  flagged it, and ib runs now run every offline gate first.

Both crashes ended their callers with a bare interrupted end and no
defect report. They are recorded in ticket 177 as two more cases of
its part 2.

`ib-all4` then passed all three, and `router-unbounded` failed IB-G1
alone.

The mutants' sets are recorded in one Golem session per run, each
mutant redeployed into it and isolated from the others. Between
mutants the source is restored and checked byte-equal to HEAD's. Each
check uses a run number of its own, so no run reuses an agent id. After
the last mutant the control runs again on the clean source, and a
failed control means no set from that session is trusted.

- **`ib-mut3`: a count alone passed a mutant.** Three mutants failed
  their own check alone. `router-fn-unbounded` (the router's bound to
  a function call removed) passed IB-G4. Without its bound the router
  still sent only about one element in 4 s, since each element costs a
  log record and an input push. IB-G4 read 7 untaken and took that
  for the bound. IB-G1, G2 and G3 had the same hole: each passed on a
  count, and none required the sender to say it waits. A sender held
  at the bound now records each wait (traced only) in a log its first
  element names. Each check ends on the first of two states: that wait
  with the bound held passes, and more than the bound held fails. The
  deadline only ever fails. The control was stopped by golem-server's
  hang watch, because the driver kept each check's output in files and
  printed nothing for 8 minutes. The driver now tees it.
- **`ib-mut4`: which state is past is a race.** IB-G2 to IB-G4 each
  read two states against the bound. ib-mut3 read `port-not-applies`
  with the pulls past and the parked within, and ib-mut4 read it with
  both past. So a check that named the first state it found said one
  thing or the other by timing. A read past the bound now fails in one
  wording, "past the bound", naming every state with its value and its
  most, and each mutant's expected words were replaced, not added to.
  ib-mut4 was stopped between mutants, its sets unused.
- **`ib-mut5`** records the five sets now in
  `scripts/input-bound-mutants.mjs`.
- **Before the verdict, from ib-mut5's control.** IB-G1's end
  deadline counted only each element's way to the actor: 315 s, while
  its 10 echoes took 260 to 265 s in three runs. It is now derived
  term by term from IB-G1 run alone, traced, with every oplog kept:
  the 3 elements not yet sent, each its way in (`GIVE`), and the 10
  echoes, each its way back through the router, the same transfer of
  one element (`GIVE` too). That is three times 13 `GIVE`, 409.5 s.
  Alone, the 10 echoes took 56 s, at most 7.0 s apart; the inbox had
  the 7 parked echoes within 1.8 s of the gate's opening; each actor
  turn took under 0.2 s; and no element waited on the waker's 8 s
  wakes. No term explains the 26 s an echo of the runs with all four
  checks: ticket 278. And IB-G1 was silent 5 minutes without its
  trace, against test.sh's 8-minute progress deadline for the script,
  so the script now says each state it waits on as that state changes.
  Neither change touches what a mutant fails on (the bound's states),
  so the sets stand.
- **The verdict f111c (2026-12-27) held on DR-6 alone.** Setup and
  latency passed, and so did all four input-bound checks in the shared
  part. DR-6 said that its input slot's close and release did not come
  within 60 s, yet pool-3-1's oplog, read from the live server, had
  both 1.7 s after the slot's claim. DR-6 read that shared pool inbox's
  oplog from entry 1 on each look, twice, with `until`'s bare 60 s. The
  oplog was then 15,145 entries and 84 MB, about 60 MB of it IB-G1's
  ten 1 MB echoes. DR-6 passed in six earlier verdicts, none with
  IB-G1. Each closing-gates check now looks from the pool inbox's last
  oplog index when it found its slot (`inputSlot`). Its two waits are
  derived term by term: `CLOSE_BY` is two invocation starts
  (`FIRST_START` each) plus three times the measured 1.7 s; `FREED_BY`
  is the `held` read's start plus three times the gate's measured 1 ms.
  The mutant `actor-release-dropped` and a control after IB-G1 were
  recorded in one locked session (dr6b). The mutant failed DR-6
  alone, "not within 125.1 s", and its exact set is now recorded. The
  control, after IB-G1, passed DR-6 to DR-8 in 19 s. Each element
  sitting in the oplog four times is ticket 280.
