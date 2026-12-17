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
ends interrupted.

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
