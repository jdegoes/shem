---
title: Memory and SQLite
description: Run Shem in one process with ShemProvider.memory for tests, or ShemProvider.persistent over a SQLite store for durable actors on one machine.
---

The memory and SQLite providers run a Shem program inside one process.
They come with Shem's core, need no extra package, and run full Effect
programs: clients, `create`, `trigger`, `submit` and receiving methods.
The same program runs on either.

```ts
// tests and development: nothing survives the process
const testEnv = app.pipe(Layer.provideMerge(ShemProvider.memory))

// durable: actors survive restarts
const env = app.pipe(
  Layer.provideMerge(ShemProvider.persistent),
  Layer.provide(ShemProvider.sqliteStore("shem.db")))
```

`app` is your Layer of hosts, remotes and function implementations; see
[Running a program](/docs/guides/running/).

## The Layers

| Layer | What it is |
| --- | --- |
| `ShemProvider.memory` | the in-memory provider, in one process |
| `ShemProvider.persistent` | the same runtime, with actor state in a `Store` |
| `ShemProvider.memoryStore` | a store in this process, for restart tests |
| `ShemProvider.sqliteStore(path)` | a SQLite file, over `node:sqlite` |

`persistent` requires a `Store`. With `memoryStore` it is useful in tests
that restart a provider within one process; with `sqliteStore` it is the
durable provider for one machine.

## Writing a store

A `Store` reads synchronously and writes as an Effect, so a store over
storage that can be busy waits without blocking the event loop:

```ts
const m = new Map<string, string>()
const store: ShemProvider.Store["Service"] = {
  save: (id, snapshot) => Effect.sync(() => { m.set(id, snapshot) }),
  load: (id) => m.get(id),
  ids: () => [...m.keys()],                       // optional
  remove: (id) => Effect.sync(() => { m.delete(id) })  // optional
}
const env = app.pipe(Layer.provideMerge(ShemProvider.persistent),
  Layer.provide(Layer.succeed(ShemProvider.Store, store)))
```

What Shem keeps, whatever the store:

- **One write at a time, in order.** A write that completes at once is
  used at once; one that suspends closes an output gate until it ends,
  and the next write waits behind it.
- **Nothing leaves before its write.** While the gate is closed no
  reply, no request or element a turn sends, and no later delivery goes
  out, so a caller never hears of a turn that is not stored.
- **A refused write refuses its turn.** A write that fails, at once or
  late, by a defect or a typed error, puts the actor back to its last
  snapshot, sends nothing the turn made, and its caller hears
  interruption.
- **Entry points answer after their write.** `Actor.create`, `submit`,
  `trigger` and `triggerAt` answer once their write is made, and fail if
  it is refused.
- **A store reads its own writes**, made or still waiting.

## How Shem maps onto it

| Shem | Memory / SQLite |
| --- | --- |
| an actor | a host in this process |
| one input to an actor | a turn on the host's queue |
| the actor's state and routes | a snapshot each turn (persistent) |
| a function call | run in this process by the executor |
| a timer, a `triggerAt` call | stored, fired after a restart (persistent) |
| a trigger | kept until its actor has applied it (persistent) |
| a receipt | kept in the store, attachable from any process over it |

With `ShemProvider.memory`, timers go with the provider: when its scope
ends, so do they.

A streaming call's caller holds at most 10,000 unread elements or
8,000,000 characters before its producer waits, as on Cloudflare and
Effect Cluster: an actor's turn that would leave it holding more is not
applied (the actor goes back to what it was, or, with a store, to its
last snapshot) and its message waits until the caller reads; see
[What a caller holds](/docs/guides/streaming/#what-a-caller-holds).

## Durability

On `persistent`, a new provider over the same store restores actors on
first use, and hosting an actor type resumes its pending work: unfinished
requests are re-sent at least once, with the same idempotency key. A
function call sent again runs from the start, and its caller hears one
run only: each element once and that run's end, or, when a later run
begins after it had an element, interruption, once. The caller then ends
the later run as it ends any call it no longer waits on: the run is
interrupted at once (a receiving function waits for no more input, a
model's stream stops), and nothing of the call is kept. See
[Durability](/docs/guides/durability/) for receipts, saved actor ids and
what is kept.

## Callers outside

Serve actors and functions over HTTP with `Http.handler`, and call them
from another process with `Http.provider(url)`, or from a shell with
`shem run`:

```ts
const handle = yield* Http.handler(Counter, Price)
```

See [HTTP](/docs/guides/http/) and [Command line](/docs/guides/cli/).

## Lifetime

A provider lives as long as its Layer's scope. When the scope ends, its
running calls are interrupted and it writes nothing more to its store; a
new provider over the same store takes over. Keep the Layer for as long
as its clients, or an `Http.handler` built from it, are used.

## Limits

One, a platform limit, which stays;
[What differs between providers](/docs/providers/#what-differs-between-providers)
lists every difference.

- One process. For several processes sharing actors, use
  [Effect Cluster](/docs/providers/cluster/).

:::tip[Tests]
Start with `ShemProvider.memory` and `Model.scripted` for harnesses. When
a test needs a restart, use `persistent` over `memoryStore` and build a
second provider over the same store.
:::
