---
title: Durability
description: Run on SQLite with ShemProvider.persistent so actors, pending requests, triggers and timers survive a restart, and rejoin calls with receipts.
---

On a durable provider, every actor's state is saved after each turn, along
with the work it has in flight. After a restart, actors come back as they
were and their pending work resumes. This page shows how to run durably,
keep actor ids across restarts, and rejoin an invocation from any process.

```ts
const env = app.pipe(
  Layer.provideMerge(ShemProvider.persistent),
  Layer.provide(ShemProvider.sqliteStore("shem.db")))
```

`app` is the same Layer you would give `ShemProvider.memory`: your hosts,
remotes and function implementations. Nothing in your actors changes.

## What is saved

Each turn's state is snapshotted into the store, together with the actor's
open routes. Because handlers are
pure, the snapshot is all an actor needs to continue.

| Kept in the store | After a restart |
| --- | --- |
| actor state | restored when the actor is first used |
| unfinished requests | re-sent, at least once, with the same idempotency key |
| triggers | applied, if acknowledged but not yet applied |
| timers and `triggerAt` calls | fire at their time |

## Resuming pending work

A new provider over the same store restores actors on first use. Hosting
an actor type resumes its pending work: unfinished requests, to functions
and to actors, are sent again with the same idempotency key, each followed
by the elements its caller had sent that the callee may not hold.

A request to an actor type that is hosted later waits for it.

Because requests are re-sent **at least once**, the functions they reach
may run more than once. Give side effects an idempotency key; see
[Idempotency](/docs/guides/idempotency/).

A function call sent again runs from the start, and a run again need not
yield the same elements (a model's stream does not). So its caller hears
one run only: each element once, then that run's end; or, when a later
run begins after it had an element, interruption, once, never elements
of two runs. The later run is then interrupted at once, as any call its
caller no longer waits on is (a receiving function waits for no more
input, a model's stream stops), and nothing of the call is kept.
Effect Cluster and Cloudflare keep the same rule, the later run
interrupted there too. Golem keeps the rule by never running a call
again: it recovers a cut-off call's agent by replaying its oplog, and
the call goes on.

## Triggers and timers

A `trigger` is kept in the store until its actor has applied it, so one
acknowledged before a restart is applied after it.

Timers (`Timer.Sleep`) and `triggerAt` calls, to actors
(`c.add.triggerAt(...)`) and to functions (`Fn.client(F).triggerAt(...)`),
are kept in the store, so they fire after a restart. A recurring schedule
built from `Timer.Sleep` therefore survives restarts; see
[Patterns](/docs/guides/patterns/).

A function call sent with `triggerAt`, or triggered by an actor, stays in
the store until it has ended. One the process ended before or during runs
after the restart, at least once, with its idempotency key. It runs
through the function's implementation in the new process (built with
`Fn.implement`, registered, or given to a host) and waits until there is
one.

## Keeping an actor's id

An **actor id** is data, and `Actor.idSchema(D)` is its Schema. Encode the
id to save it anywhere, then decode it and pass it to `Actor.fromId` after a
restart:

```ts
const IdJson = Schema.fromJsonString(Actor.idSchema(Harness.Harness))
const saved = Schema.encodeSync(IdJson)(Actor.idOf(h))

// after a restart
const h2 = Actor.fromId(Harness.Harness)(Schema.decodeSync(IdJson)(saved))
```

Ids decoded with `Actor.idSchema` carry their actor type, so a request or
a trigger inside an actor takes one as its `to`. An actor that is found by its
constructor argument needs no saved id: `Actor.client(D)(argument)` names
the same actor again.

## Receipts

A **receipt** lets any process rejoin an invocation. `submit` starts a
call durably and returns its receipt, which is plain data:

```ts
const receipt = yield* c.add.submit({ by: 5 })            // durable; data
const call = yield* Invocation.attach(Counter)(receipt)   // any process
```

`Invocation.attach(D)(receipt)` gives the call back: the Effect, or the
Channel for a streaming method. The actor keeps the elements and the end
it sends the invocation until they are saved, so the receipt hears each
element once and its end, even across a restart.

An attached call is the invocation's call: interrupting it interrupts
the invocation, which ends interrupted, and the receipt keeps that end,
so every later attach ends interrupted at once rather than waiting. An
end the invocation reached first is its end.

A receipt of any of the definition's methods attaches. One rebuilt by hand
attaches only to an invocation of its own method and actor type; another
fails with `ReceiptNotFound`.

### Retention

A receipt's record is kept while its invocation runs and for the
**retention** after its end, then deleted, so a program that submits
for ever keeps bounded storage. The retention is
`ShemProvider.ReceiptRetention`, 24 hours unless you provide another:

```ts
const layer = ShemProvider.host(counter).pipe(
  Layer.provideMerge(ShemProvider.persistent),
  Layer.provide(Layer.succeed(ShemProvider.ReceiptRetention, Duration.days(7))))

const call = yield* Invocation.attach(Counter)(receipt)
yield* call.pipe(Effect.catchTag("ReceiptNotFound", (e) => Effect.log(`gone: ${e.handle}`)))
```

One submission can ask for its own retention with
`Invocation.withRetention`, up to the provider's maximum,
`ShemProvider.MaxReceiptRetention` (7 days unless you provide another):

```ts
// kept an hour after its end, whatever the provider's retention
const receipt = yield* Invocation.withRetention(c.add.submit({ by: 5 }), "1 hour")
```

Cloudflare's and Golem's `host` take them as `receiptRetention` and
`maxReceiptRetention`, since no Layer builds them; over HTTP a
submission's `Receipt-Retention` header carries its own, in whole
milliseconds (any other value is refused, 400). Every provider keeps
these laws:

- **Before the deadline** (the end's time plus the retention), an attach
  is the invocation's call. It hears every element and the end, however
  long it is read after the deadline.
- **At or after the deadline**, an attach fails with
  `Invocation.ReceiptNotFound` (`{ actor, method, handle }`) before any
  element, whether or not the record has been deleted yet: the deadline
  decides. A handle never submitted, and another method's, fail the
  same way.
- **Never early.** A record is never deleted before its deadline, and
  after it within the provider's scheduler lateness, as any timer
  fires: at once on memory and SQLite, within 1 s on Cluster (2 s after
  a shard changes hands), at the object's next alarm on Cloudflare, at
  the record's one look, set for its deadline, on Golem (its scheduler
  looks every 2 s). The lateness is the provider's, not a Shem promise.
- **Readers live, or leave.** A caller attached before the deadline
  reads on while it lives. Its runtime renews its lease regardless of
  how fast it reads. A caller whose renewals stop for `CALLER_LEASE`
  (10 seconds) is gone: its record follows the deadline, and if the
  caller returns, it hears `ReceiptNotFound`. On memory and SQLite the
  caller shares the provider's process and holds what it was given, so
  it is renewed by being alive; on Cloudflare its request holds what it
  was given, and an aborted one holds nothing; on Effect Cluster it
  sends the record's owner a `Renew` every second, which the owner
  writes under its shard's fence, and the sweep holds the record while
  the lease is live (a record survives a shard move while its caller's
  renewals reach the new owner within 4 seconds); on Golem its router or
  agent renews the lease as it polls, and touches while it holds what it
  has not read.
- **Stamped.** The deadline is written into the record when the end is.
  A restart keeps it, and a provider started past it deletes the record
  at once.
- **Asked, capped.** `withRetention(effect, d)` keeps each record
  `effect` submits for `d` after its end, or for the maximum if `d` is
  longer. A provider whose retention exceeds its maximum is refused when
  it is built.
- **Cost by what is due.** Finding the records to delete costs what is
  due, not what is kept: a heap on memory, an index on SQLite and
  Cluster (by shard there), marks keyed by deadline on Cloudflare, one
  timer per record on Golem. On Cluster each runner sweeps only the
  shards it holds, and a runner that has lost a shard has its sweep's
  deletions refused, as any of its writes would be.

Records are one store entry each (on SQLite, rows of an indexed table),
so a submission's write costs one record however many are kept, and an
ended record leaves memory once it is stored.

Records an earlier Shem version ended are not migrated: they get no
deadline. Shem had no release before this change. (Decided by: John.)
Wipe a store or Golem server you used for development or tests before
then.

`Invocation.cancel(D)(receipt)` interrupts a submitted call without
attaching to it, waits for it to end, and answers how it ended:

```ts
const ended = yield* Invocation.cancel(Counter)(receipt)
// { cancelled: true, end: { interrupted: true } }
```

`end` is the call's end as the wire spells it (`{ result }`, `{ error }`,
`{ interrupted: true }` or `{ defect }`), `cancelled` whether this cancel
ended it. The law: once cancel has answered, every attach of the
receipt, and every attachment still waiting, ends as `end` says. A call
still running (before its turn, mid-turn, mid-stream, parked on a
request, across a restart) ends interrupted and its actor serves it no
more; one that had ended keeps its end (`cancelled: false`), so a second
cancel answers what the first left. A handle never submitted, a
receipt rebuilt with another method or actor type, or one whose record
is past its retention, answers
`{ cancelled: false, end: { interrupted: true } }` and interrupts
nothing; its attach fails with `ReceiptNotFound`. Over HTTP it is
[`POST .../receipts/<handle>/cancel`](/docs/guides/http/#cancelling-a-submitted-call),
from a shell
[`shem cancel`](/docs/guides/cli/#cancelling-a-submitted-call-shem-cancel).

## Timed triggers

A call's `triggerAt(at, argument)` answers once the provider keeps the
timer, with the timer's reference: where it is kept and an opaque,
unguessable id the provider made. `Invocation.cancelTimer(ref)` drops it
if it has not fired:

```ts
const t = yield* c.add.triggerAt(at, { by: 1 })
// { actor: { actor: "counter", key: 'arg:{"start":0}' },
//   method: "add", timer: "t-28e6..." }
yield* Invocation.cancelTimer(t)   // { cancelled: true }
yield* Invocation.cancelTimer(t)   // { cancelled: false }
```

The law: after `{ cancelled: true }` the call never runs, on that
provider, after any restart, at-least-once delivery included; after
`{ cancelled: false }` the call ran, runs, or never existed (it fired,
was cancelled before, or the id was never made). Exactly one of a cancel
and the timer's firing has the timer, so a cancel raced against the
firing answers `true` exactly when the call never runs, and a cancel
never stops a call that has begun. Nothing else does either: a
triggered call has no receipt (only a method call's `.submit` makes
one), so a function's triggered or timed call that has begun runs to
its end, on every provider. The id is not the idempotency key:
the same key twice makes two timers. A composite's or an intercepted
client's `triggerAt` runs in the caller's process, and its reference is
cancelled there only. Timers inside an actor (`Timer.Sleep`, a durable
schedule) are its own state, not cancelled from outside. Over HTTP it is
[`POST .../timers/<id>/cancel`](/docs/guides/http/#timed-triggers-cancelled),
from a shell
[`shem timers cancel`](/docs/guides/cli/#cancelling-a-timed-trigger-shem-timers-cancel);
each provider's limits are in
[Providers](/docs/providers/#cancelling-a-timed-trigger).

## Stores

| Layer | Store |
| --- | --- |
| `ShemProvider.sqliteStore(path)` | a SQLite file |
| `ShemProvider.memoryStore` | in memory, for tests |

:::note[Stores without ids]
A `Store` without `ids` cannot list what it holds, so Shem keeps its own
list of the actors in it, one entry per actor. Hosting an actor type
resumes their pending work, as with any store.
:::

## Testing recovery

Under `shem serve` (or `shem dev`), `shem restart --crash` kills the
application's process and starts it again over the same store, so you
can watch a call resume rather than wait for a real crash:

```sh
shem submit nap '{"id":"a"}' run id=a millis:=2000 > receipt.json
shem restart --crash --url $SHEM_URL
# {"restarted":true,"crash":true,"ms":355}
shem attach @receipt.json --url $SHEM_URL
# "marked a"
```

Without `--crash` it stops as a signal stops `serve`: finalizers run.
With it, nothing more runs or is written. On Golem, `shem restart
<actor> <key> --crash -L` passes through to `golem agent
simulate-crash`. See the [command line](/docs/guides/cli/#testing-recovery-shem-restart)
guide for each provider.

## Limits

- Delivery is at least once, and Shem keeps no order between messages.
  Where order matters, let the receiver's state say what comes next.
- A provider lives as long as its Layer's scope. When the scope ends it
  writes nothing more, and a new provider over the same store takes over.

## See also

- [Running a program](/docs/guides/running/)
- [Deploys](/docs/guides/deploys/): new code over the same store, with work in flight
- [Memory and SQLite](/docs/providers/memory-sqlite/)
- [Effect Cluster](/docs/providers/cluster/): the same guarantees across runners
