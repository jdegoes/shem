---
id: 32
title: Every provider keeps a receipt's record for ever, so storage grows without bound
state: closed
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: receipt-retention agent
created: 2026-12-11
updated: 2026-12-24
decisions: [391]
resolution: fixed
closed_by: 6810ff9d, 9f9a97fb, 7ebf63e5, 16878e61, d67716d0
---

## Problem

A receipt (from `submit`, or HTTP `POST .../receipts`) can be attached
"any number of times", so every provider keeps the call's record for
ever. On memory, SQLite, Cluster and Cloudflare this is a row or a key;
on Golem it is a whole agent, which Golem keeps in memory for hours when
it is touched. One full run of the Golem tests left 19 receipt agents
(13 `rc-`, 6 `http-`), each holding only its call's end (the Golem
agent's report, decision 412). A long-lived application that submits
calls grows its storage without bound, on every provider.

## Expected

Bounded storage for a program that runs for ever, with the attach
guarantee stated exactly as kept: the same on every provider.

## Plan

A design decision first (John's): a retention after the end (say, as
Cloudflare keeps an end no caller took for 15 minutes, decision 411),
an explicit `forget` on a receipt, or both; then the same on every
provider, with a bookkeeping test that the store returns to its size.

## Done when

The chosen rule is in the guide and on the website, every provider keeps
it, and a test on each shows a submitted call's record gone after the
rule says so.

## ShemTimer today, for its replacement

Written for ticket 67 (an agent, 2026-12-19) so that this ticket can
replace `ShemTimer` (decisions 504 and 509: router-made timers move
into the actor's own snapshot). Lines are those of
`code/shem-golem/src/shem-golem.ts` at main ff022e02.

What it holds: only timed triggers made through the router, that is
`POST /<actor>/<key>/<method>` or `POST /fn/<name>` with `Trigger-At`
(ticket 71). There is one agent per timer, `ShemTimer("t-<uuid>")`,
and nothing else is kept in one. Its state (`TimerStateSchema`, 2977)
is:

- `target`: the actor, its canonical key and the method, or the
  function, as JSON (`timerTargetText`, 2980);
- `call`: the wire to forward. For an actor this is an `invoke`
  with the caller's `Idempotency-Key` and `replyTo: void`. For a
  function it is a `call` with `triggered: true`;
- `at`: the due time in epoch ms;
- `done`: `fired` or `cancelled`.

It is snapshotted after every invocation (2989 to 3022), and the
agent is kept after it fires or is cancelled (decision 503).

Where it is used:

- The definition and its doc comment are at 2962 to 3022:
  - `arm` keeps the first arming;
  - `fire` forwards once through `forwardTimed` (2983): an actor's
    wire goes through `sendWire` now, and a function's run is
    scheduled now on a new `ShemFunction` worker;
  - `cancel` is exclusive with `fire`, because Golem runs one
    invocation at a time;
  - `look` is read-only.
- Made by `keptTimer` (4371 to 4385), called from `timedRoute` (4320)
  for a function (4342) and for an actor's method (4367). It arms the
  timer, then schedules `fire` at `at` as a Golem scheduled invocation.
  If that fails, it reaps the agent and answers 500.
  `timedRoute` runs before the call routes (4471).
- Cancelled by `timedCancel` (4392 to 4413), on `POST
  .../timers/<id>/cancel`. An id is asked only once `isThere` says
  its agent exists, so no agent is made for an id from outside.
- Listed, read-only, by `shem calls` and `GET /?calls` (ticket 67).
  `restCalls`' `want.timers` (1750 to 1761) runs one `workers/find`
  listing of `ShemTimer` agents and calls `look` on each. Those
  neither fired nor cancelled are shown as `timed` calls with their
  time, target and `Shem-Timer` id. `callsRoute` (4118) asks for them
  unless `state=ended` or another kind is asked (4134).
- Checked on a Golem server by scripts/timers.mjs (made, fired,
  cancelled, ids never made) and scripts/calls.mjs (`golem-calls-list`,
  `-cancelled`: the timed calls listed, and gone once cancelled).
- The core's side: `SHEM_TIMER`, `timerRefOf`, `timerCancelPathOf`,
  `freshTimerId` and `TIMER_CANCELLED`/`TIMER_NOT_PENDING` come from
  `shem/provider` (imported at 116).

What it does not hold. None of these are ShemTimer agents, and none
is listed by `shem calls` on Golem:

- An actor's own timers (`Timer.Sleep` in a method, durable). They
  sit in the actor agent's snapshot, `State.timers` (812), added by
  `enqueue` (1208 to 1213). The agent's own `deliver` is scheduled with
  a `~tick`, with a `Waker` agent to trigger it (`wake`, 1134 to
  1144). The due ones run at 1371 to 1380.
  `shem inspect` shows them; they carry no handle.
- A `triggerAt` made inside an agent. For an actor's method it is the
  outbox's `deliver.schedule` (1033); for a function, `triggerFunction`'s
  `run.schedule` (2486 to 2491). `sendWire` with `at` (2927) is the
  same. These are Golem scheduled invocations with no agent of their
  own; Golem's API lists none (ticket 67), so ticket 71's Log holds
  them for this ticket.
- `functionRoute`'s own `at` branch (4014 to 4022), a worker's `run`
  scheduled directly. `timedRoute` answers every `Trigger-At` first, so
  it is reached only by a call `timedRoute` left to the call routes.

## Log

- 2026-12-11: opened from the Golem agent's leak measurements after the
  local server ran out of memory.
- 2026-12-15: option A chosen (research/shem-receipt-retention.md;
  decided by the agent, for John to confirm): a record is kept
  while its invocation runs and for `ShemProvider.ReceiptRetention`
  (24 hours by default; `receiptRetention` on Cloudflare's and Golem's
  `host`) after its end, then deleted; an attach with no record fails
  with `ReceiptNotFound` (404 over HTTP), superseding decision 303's
  interruption. Memory and SQLite keep one store entry per record.
  Golem's `host` requires `cleanup`, read as each agent starts, and the
  reaper's `pool` gives an earlier revision's records their deadline
  after each deploy. Tests: `shem/test/receipt-retention.ts`,
  `shem/test/properties/retention.ts`, `shem-cluster/test/ticket32.ts`,
  `shem-cloudflare/test/ticket32-retention.mjs`,
  `shem-golem/scripts/receipt-retention.mjs`. Opened tickets 34 (one
  record's element count) and 35 (releasing a receipt early).
- 2026-12-15: review round (research/shem-receipt-retention.md, "Review
  and second round"): an attach is decided by the stamped deadline,
  deleted yet or not; `Invocation.withRetention` and the
  `Receipt-Retention` header ask a submission's own retention, capped
  at `ShemProvider.MaxReceiptRetention` (7 days); finding what is due
  costs what is due on every provider (memory's heap, SQLite's indexed
  `shem_receipts`, Cluster's `shem_due` swept per shard and fenced,
  Golem's one look at the deadline). Records an earlier Shem version
  ended are not migrated: they get no deadline. Shem had no release
  before this change (decided by John); every migration path removed.
  A removed type or method recording a failed end (claim 5) waits for
  ticket 13.
- 2026-12-15: Golem follow-ups. A caller in an agent (Effect code
  through `ShemProvider.remote`) is now bounded by a lease, as a
  router's re-attached caller is (`receipt-retention-reader-lease`).
  `names-check` refuses an optional parameter on any agent method,
  because Golem's client refused calls that left the key out: the
  router's re-attach failed with 500. Each router's 500 keeps its cause
  in `Shem<Scope>Log("router")`, at most 64 entries, with a count of
  those dropped (`router-failure-logged`). `cleanup` is read at each
  agent's start, not at module load, because `golem build`
  pre-initializes the module with wizer, with no environment
  (`host-cleanup-read-at-start`). `old-receipt-reattach-interrupted`
  was removed: records an earlier Shem version made are not served
  (decision 617). `golem-server.mjs` keeps a failed run's server log
  and makes its exit the checks' verdict.
- 2026-12-15: A Golem reader stalled past its lease, its record deleted
  meanwhile, made the inbox again with its next look and polled it for
  ever. An inbox asked for a record it does not hold now answers "not
  found" at once and deletes itself, and such a reader ends with
  `ReceiptNotFound` (`receipt-retention-reader-lapsed`).
- 2026-12-16: A reader in a Golem agent stalled with a look under way
  was failed for good at its resume: Golem replays that look, makes the
  deleted inbox again and refuses the changed callee ("RPC target
  activation fingerprint changed during replay"). Readers now reach the
  record only through an ephemeral relay (`ShemReaper.look`, `unread`),
  never replayed nor checked so; `receipt-retention-reader-lapsed` holds
  the inbox so the stall always has a look under way (the `go-no-relay`
  mutant fails it).
- 2026-12-16: Two calls into agents that delete themselves reordered so
  that none is under way when its callee goes: a submission triggers
  its keeper's `keep` before it sends the invocation (the keeper ends,
  and deletes itself, only after it), and a waiter (`ShemCall.invoke`)
  asks for its own and its inbox's deletion after its last read of
  that inbox, not before it.
- 2026-12-16: Invariant R adopted by the coordinator, for John to
  confirm (`research/shem-golem-deletion-safety.md`):
  a deletable agent is deleted only once every durable agent that
  reached it directly has released it; others go through a relay. Its
  two assumptions checked (`deletion-replay` DR-1, DR-2;
  `deploy-init-creates`). Phase 1 built: no empty actor agent is
  made (a sender reads the target's metadata first, through a persisted
  cache, and hands a wire to one not there to its component's reaper,
  `forward`, waiting at most `FIRST_START`); `exists` asks only an
  agent there; `leave` deletes nothing (DR-3, DR-4, with the
  `go-no-presence` and `relay-unbounded` mutants). Phases 2 to 4
  (function agents, inboxes, keepers and settlers, the static gate,
  the property) to follow.
- 2026-12-15: One rule for attached readers on every provider: a caller
  attached before the deadline reads on while it lives, its runtime
  renewing its lease whatever it reads; one whose renewals stop for
  `CALLER_LEASE` is gone, and returning, hears `ReceiptNotFound`.
  Cluster cut a slow caller off at the deadline (null elements, or
  interruption); its callers now renew through `Renew` to the record's
  owner, which the sweep consults (T32-11 to T32-13). Golem's
  `receipt-retention-reader-parked` shows a parked reader keeps its
  record past its lease.
- 2026-12-23: the branch `receipt-retention-merge-safety` is merged to
  main at 5edbf18b, by John's decision (decision 710). Still to come on
  main: fn-cancel-suspended's bound, one full Golem run with every part
  alone, and the live mutants it does not cover (cut-pre-read,
  released-unchecked, pool-deleted's control and three mutants,
  poll-failure-500 and poll-unbounded).
- 2026-12-24: landed and passed on main. The full run full-main-1 (every
  part alone, at eed07085) passed 13 parts; shared failed DR-7 (a hash
  collision of the check's own call, decision 712) and await-dropped-order
  (decision 713, 707's claim narrowed, ticket 127), and old aborted on G32
  (no verdict, decision 702). Rerun alone on 7ebf63e5, shared passed (304
  ok) and old passed (89 ok). The owed live mutants were each caught alone:
  cut-pre-read, poll-unbounded, poll-failure-500 (its text made to compile,
  16878e61), incarnation-unchecked (judged by the words it hits, d67716d0),
  deleted-inbox-interrupted and deleted-pool-call-hangs, with pool-deleted's
  control passing; released-unchecked is offline only (decision 713).
