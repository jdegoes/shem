---
id: 32
title: Every provider keeps a receipt's record for ever, so storage grows without bound
state: open
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-11
updated: 2026-12-19
decisions: [391]
resolution: null
closed_by: null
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
