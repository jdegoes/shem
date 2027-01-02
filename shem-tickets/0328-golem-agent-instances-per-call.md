---
id: 328
title: "Golem: how many agent instances, and how much memory, one Shem call costs"
state: closed
kind: feature
area: [provider-golem]
assignee: agent-a823b6689371f217e
created: 2026-12-30
updated: 2027-01-01
decisions: [1291]
resolution: decided
closed_by: agent-a823
---

## Problem

On Golem, one Shem call starts several agent instances, and each holds
tens of MiB of the server's memory while it is live. That is Shem's cost
on Golem, not Golem's fault: a design question, not a bug. The
coordinator raised it from ticket 327's repro (2026-12-30). The question
is whether each instance per call is needed.

## The numbers (ticket 327's runs, Golem 1.6.5)

The pool part's `inbox-pool` check starts its calls together. In the
first 20 s of the check, the server logged these distinct agent
instances (ephemeral agents counted by their phantom ids), and its RSS
rose by the amount shown (`rss-1s-<n>.log`, `rss.log`). The logs are in
G76's evidence in the bug folder (`evidence/G76/`). Each instance is
counted once, at its first line naming its agent id in the window.

| Agent type | s294c (failed) | r327c 1 | r327c 2 | r327c 3 |
| --- | --- | --- | --- | --- |
| ShemCreator | 91 | 129 | 129 | 128 |
| ShemHbnote | 90 | 128 | 128 | 127 |
| ShemWaker | 49 | 130 | 130 | 121 |
| ShemHttp | 70 | 80 | 83 | 80 |
| ShemFunction | 64 | 64 | 64 | 64 |
| ShemInbox | 24 | 24 | 24 | 24 |
| Senders | 16 | 16 | 64 | 64 |
| Other | 2 | 2 | 18 | 18 |
| All instances | 406 | 573 | 640 | 626 |
| RSS rise | +33.6 GiB | +38.9 GiB | +42.2 GiB | +41.0 GiB |

"Senders" counts ShemSender and ShemOtherSender. "Other" counts
ShemLog, ShemKeyer, ShemReaper and ShemOtherReaper.

- That is 67 to 85 MiB of RSS per instance. The logs give no RSS per
  type, so this is an average over all of them.
- Per ShemCreator, about one a call (an inference, unverified), it is
  300 to 380 MiB. Each call then costs about one creator, one hbnote,
  one waker, and a share of ShemHttp routers, ShemFunction and
  ShemInbox. That makes roughly 4 instances and about 400 MiB a call,
  the coordinator's figure.
- The memory is released once a check ends: RSS falls back between
  checks.

## Plan

1. For each agent type above, say what it does for one call and whether
   that call needs its own instance. Could an ephemeral router
   (ShemHttp, ShemCreator) be replaced by a call on an existing agent?
   Could the hbnote and waker be shared across calls, or be the same
   agent?
2. Measure RSS per type (one call at a time, on a fresh server) so that
   each choice can be weighed by what it saves.
3. Decide, and log it, before changing anything.

## Plan step 1: what each type does for a call (2027-01-01)

Read from `src/shem-golem.ts`, `src/app.ts` and the decisions at
origin/main 525323ef4 (agent a823, with a research agent's survey,
its key citations checked). "Inference" marks what was not read
directly.

- **The count is of new actors, not of calls.** `ShemHbnote` is the
  check's own test actor (`src/app.ts:448`), not provider cost. Each
  of the check's 64 `fnlatch` calls sets two new notes,
  `<note>-callee` and `<note>-latch`: 128 new actor agents. That
  matches the 128 creators and 128 hbnotes (inference).
- **ShemCreator** (ephemeral, one per new agent made): a sender
  triggers one only to make an actor agent or an inbox not yet known
  to exist (`ensureMade`), never awaited. Decision 500: "`create`
  is per new actor (proportional to live state)". A call to an
  existing actor costs none. The code's own measurement: 307 ms at the
  median with the current creator, 296 ms with no creator, and 317 ms
  with a durable pooled one (`src/shem-golem.ts`, near line 3388).
- **ShemWaker** (durable, per actor agent's timer slot, made on its
  first timer and kept): each new hbnote arms its watch, so about one
  waker per new note (inference). Not per call.
- **ShemHttp** (ephemeral, one per HTTP request): required by Golem,
  per decision 414: "Every HTTP request still creates an ephemeral
  router, because Golem refuses durable HTTP routers". The check's
  own polls (`noteOf` every 250 ms) are requests too, so they add
  routers beyond the calls (inference).
- **ShemFunction, ShemInbox, senders** (durable pools): 64 workers
  (decision 598), 16 inbox pool agents plus 8 worker-claim agents
  (24), 16 senders per component. These are fixed pools, not per
  call. The 64 senders in the later runs are unexplained (one pool of
  16 per component gives 32).
- **ShemLog, ShemKeyer, ShemReapers**: per log name, a test actor per
  key, and deploy tooling. None is made per call.

So one call to an existing actor costs one router (Golem's
requirement) and pooled agents that already exist. A call that makes a
new actor adds that actor, a creator and, once it arms a timer, a
waker. The ticket's "about 4 instances and 400 MiB a call" is for this
check's shape, where every call makes two new actors.

Open, for step 2 and step 3:

- Whether a sender could create the agent itself, with no creator.
  Decision 500 requires the agent that makes actor agents to read no
  variables, and senders read only their id. No recorded reason rules
  it out.
- Whether a new actor's waker could be made lazily or shared across
  actors.
- Step 2 should measure RSS per kind of cost, one at a time on a fresh
  server: a call to an existing actor (a router only), a call that
  makes a new actor (plus the actor, a creator and a waker), and a
  pooled function call.

## Plan step 2: RSS per kind of call (2027-01-01)

Measured by agent a823 at main 671293d74, on a fresh Golem 1.6.5 server
of its own, under the Golem lock (`rss-kinds.mjs`, with the run's
output and server log in
`/Users/john/.tmp/agent-a823-logs/t328/`). Each kind is 20 calls made
one after another, after a warm-up. The server's RSS is read once it
has settled, before and after each kind. The new agent instances are
counted by type from the server's log (types without their `Shem`
prefix in the table). Round 2 (round 1 included what
the warm-up left behind):

| Kind | What a call makes | Per call | New instances | Median |
| --- | --- | --- | --- | --- |
| existing | a router | 2.6 MiB | none | 292 ms |
| fn | a router; pooled run | 9.6 MiB | Function 1 | 536 ms |
| new | a new counter | 194.6 MiB | Counter 20, Waker 20 | 610 ms |
| timer | a new alarm, rung | 289.7 MiB | Alarmrun 20, Waker 40 | 892 ms |

What the numbers say:

- The cost is in durable instances that stay live. A router, which
  ends with its request, costs 2.6 MiB. Each kind's peak was its
  settled end, so nothing of `new` or `timer` was released within
  the 10 s settle.
- A new counter made one counter agent and one waker, about 195 MiB,
  so about 97 MiB an instance (inference: an even split). A timer
  added one more waker, about 95 MiB, which agrees.
- No ShemCreator was logged for `new`. The creator is ephemeral, so
  it may log nothing by name, or ended before the count (unverified).
- The ticket's figure of 67 to 85 MiB an instance, from ticket 327's
  runs, is in the same range.

Open, for step 3:

- Why a new counter, with no timer of its own, makes a waker. The
  actor's own wakers are made on its first timer (`wake`,
  `src/shem-golem.ts`). A call's record has a waker of its own for its
  deadline (`expireAt`, keyed `rc:` and the record's handle), but the
  `existing` kind made none, so that is not obviously it (unread).
- Whether wakers could be shared across actors, or records. At about
  95 MiB each, they are half of a new actor's cost.

## Plan step 3: the waker, and the decision (2027-01-01)

### Which waker a new counter makes

Read from `src/shem-golem.ts` and the run's server log:

- Every waker in the log is keyed by a SHA-256 hash, the form of an
  actor's own waker (`wake`: the actor, its key and the waker's
  index). None is keyed `rc:`, a record's deadline waker.
- An actor answering a call through a router watches its readers
  (Invariant Q, "the writer watches"). `armWatch` arms the watch's
  look as one of the actor's own timers, `ROUTER_SWEEP` (500 ms)
  ahead. An actor's first timer makes its first waker, kept for good
  (G32: a scheduled arrival never meets a deletion).
- So each actor agent ever called through a router has a waker of its
  own. The `existing` kind made none because its counter's waker was
  made in the warm-up.

### The actor-owned waker against a shared queued waker

The alternative weighed: a fixed pool of wakers, each serving many
actors. A pool waker keeps a queue of deadlines, sleeps until the
earliest, and re-arms on each fire or insert.

- **Memory.** The pool costs its P wakers once, about 95 MiB each
  (step 2). It saves about 95 MiB for each actor beyond the first P,
  and more for an actor with several wakers. Ticket 327's
  `inbox-pool` check made 128 new actors, so about 12 GiB saved
  there. The queue's own state is small.
- **How a deadline reaches its actor.** As now: on its deadline the
  waker triggers the actor's `deliver` with a `~tick`, and the actor
  fires what is due from its own timers. Nothing changes on the
  actor's side.
- **An insert while it sleeps.** This decides it. Golem runs one
  invocation of an agent at a time: a waker's `wake` sleeps inside its
  invocation, and the code keeps a record's deadline in a waker, not
  the record, because "readers' looks would queue behind a sleep
  there". An insert is an invocation too, so a pool waker asleep until
  a later deadline takes a sooner insert only when that sleep ends.
  That is the hold the queue was meant to remove. The ways round it
  each give up what the waker exists for:
  - Sleeping in slices of S ms, returning between them so inserts run:
    a sooner deadline waits up to S more, and each pool waker with a
    deadline pending invokes itself every S, each slice an oplog entry.
    It is exact only as S goes to 0, where its cost grows without
    bound.
  - Waking by Golem's schedule instead of a sleep: Golem's scheduler
    looks for due invocations every 2 s, and ran a 100 ms timer up to
    4.1 s late. That lateness is why the waker exists.
  - Cutting the sleep with a Golem promise that the insert completes:
    each fire replaces the promise, and the inserting actor can learn
    the new one only by invoking the waker, which is asleep. Two
    inserts race for one promise, and the loser cannot retry. Whether
    Golem's replay records which of a sleep and a promise won the race
    was not checked.
- **Crash and replay.** Today's waker is stateless (a snapshot of
  nothing). A deploy's move relies on the actor arming again from its
  own state once its wake-up is refused. A pool waker's queue is
  durable state for many actors. Its manual-update snapshot (decision
  669) must carry the queue. A queue lost or misread loses many
  actors' wake-ups at once, unless each actor keeps its own backup
  schedule as now. An actor schedules each wake-up into its own waker
  as well, which a deploy ending the sleep does not lose. Into a pool
  waker, those backups queue behind its sleep too.
- **Decision 670's deploy gate.** A fire waits at `whileGated` while
  the gate is shut, then sends on the waker's code. A pool waker held
  at the gate holds every queued actor's wake-up, as each actor's own
  waker does now. The gate itself needs no change, but one held
  invocation then stands for many actors.

### Decided

Decision 1291, provisional: the actor-owned waker stays. On Golem a
pool waker asleep cannot take a sooner insert, so a shared queue is
not exact. Every way round it buys back the scheduler's lateness
(seconds), a slice's lateness and steady self-invocations, or a
promise race with no retry. It is not the better design here, so it
gets no ticket.

What one call costs stays as measured and documented: a call to an
existing actor costs its router, about 2.6 MiB. A new actor costs its
agent and its waker, about 195 MiB while Golem keeps them live.

Step 2 did not settle whether Golem keeps an idle instance's memory
or releases it under its own limit: each kind's peak was its end,
10 s settled. That decides what the 95 MiB waker really costs, and it
is ticket 571.

Ticket 571 measured it (2027-01-02): any idle agent instance costs
about 78 MiB, and a counter with its waker and its share of the pool's
inboxes 215 MiB. The waker is about one instance's floor, not the 95 MiB
estimated. Nothing was released over 300 s idle.
Golem keeps an idle agent for `active_agents.ttl`, 8 h by default
(G02). Under a 6 GiB limit, new counters failed with an out-of-memory
502 on the ephemeral router before anything was evicted (G60). So a
waker costs its memory for hours. Decision 1291 rests on exactness and
stands; the cost is recorded here for John's review of it.

## Rank

After the open fault tickets. This is design, not a fault, and is not
worked until those are done.

## Log

- 2026-12-30: filed from ticket 327's repro, by the coordinator's
  direction, with the numbers above.
- 2027-01-01: step 1 done (agent a823): the per-call count above was
  of new actors; see "Plan step 1". Steps 2 and 3 are next, after
  ticket 507 (the coordinator's order).
- 2027-01-01: step 2 done (agent a823): RSS per kind, above. Step 3 is
  next: find which waker a new counter makes, then decide and log it
  before changing anything.
- 2027-01-01: step 3 done and closed (agent a823): the waker is the
  actor's own, armed by its router watch. A shared queued waker was
  weighed against it, at the coordinator's request, and is not exact
  on Golem: decision 1291, no change; ticket 571 measures whether Golem
  releases an idle instance's memory.
- 2027-01-02: ticket 571's numbers added under "Decided" (agent a823):
  no release over 300 s idle; near the limit, G60's failures first.
