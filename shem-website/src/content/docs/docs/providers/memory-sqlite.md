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
durable provider for one machine. Several processes may open one
`sqliteStore` file at once (two `shem` commands on one store, or
`shem serve` and a command beside it). The file is in WAL mode, with
`synchronous = full`. A write that meets another process's write lock
is tried again until it is made, instead of failing with "database is
locked", and the event loop runs between tries, so no process freezes
while it waits. A writer can wait as long as the others keep
committing, and its write is made once they pause. A process stopped
while it holds the lock stops the others' writes until it resumes or
exits. A read never waits on a writer. It waits only while another
connection rebuilds the WAL's index after a crash, and then for at most
500 ms, after which it fails with "database is locked". That bound
holds while the WAL stays near 4 MiB: the store checkpoints it at 1000
pages, and its reads are single statements, so no reader starves the
checkpoint. A read after a write has completed sees that write.

The store's connections close with its scope, and closing removes the
`-wal` and `-shm` files beside the file. Build the store in the scope
you use it in, with `Layer.build` or by providing its layer to the code
that uses it. A store handed out of its scope, say by `Effect.provide`
around a read of the service, refuses every call after the scope
closes, saying it "was used after its scope closed". A crash leaves them, and the
next open takes them up, so nothing committed is lost. A store whose
file is gone while its `-wal` or `-shm` file is still there is refused,
naming them, because a fresh file would take up the old entries. If you
meant to delete the store, delete those files too; if not, put the file
back. Replacing the file with a different one while a stale WAL sits
beside it cannot be seen, because SQLite does not tie a WAL to its file.
To reset a store, delete all three files:

```sh
rm .shem/store.db .shem/store.db-wal .shem/store.db-shm
```

## Writing a store

A `Store` reads synchronously and writes as an Effect, so a store over
storage that can be busy waits without blocking the event loop:

```ts
const m = new Map<string, string>()
const store: ShemProvider.Store["Service"] = {
  save: (id, snapshot) => Effect.sync(() => { m.set(id, snapshot) }),
  load: (id) => m.get(id),
  ids: () => [...m.keys()],                       // optional
  remove: (id) => Effect.sync(() => { m.delete(id) }), // optional
  swap: (id, expected, next) => Effect.sync(() => { // optional (Cluster)
    if (m.get(id) !== expected) return false
    if (next === undefined) m.delete(id); else m.set(id, next)
    return true
  })
}
const env = app.pipe(Layer.provideMerge(ShemProvider.persistent),
  Layer.provide(Layer.succeed(ShemProvider.Store, store)))
```

`swap(id, expected, next)` is an atomic compare and set. If the entry is
`expected` (`undefined` meaning absent), it becomes `next` (`undefined`
removes it), and the answer is `true`. Otherwise nothing changes, and
the answer is `false`. It must be atomic against every process sharing
the store. The in-process runtime does not use it. The
[Effect Cluster](/docs/providers/cluster/) provider keeps its record of
the runners' protocols with it, and refuses to run on a store without
it. `memoryStore` and `sqliteStore` have it.

The laws `swap` keeps:

- **Atomic.** The comparison and the change are one step against every
  process sharing the store, so of two swaps from the same `expected`,
  at most one answers `true`.
- **All or nothing.** `true` means the entry is `next`; `false` means
  nothing changed. A swap that fails is neither, and may be tried again.
- **Exact.** The whole entry is compared, and absence is a value of its
  own: `swap(id, undefined, v)` creates only if absent.
- **Read back.** A later `load` gives what the last successful swap made.

A store without `swap` gives up only coordination between processes.
Memory, SQLite and `persistent` run on it as before. The Effect Cluster
provider cannot: it refuses to start, and says why, since without
`swap` it could not keep runners of two Shem versions apart.

What Shem keeps, whatever the store:

- **One write at a time, in order.** A write that completes at once is
  used at once; one that suspends closes an output gate until it ends,
  and the next write waits behind it.
- **Nothing leaves before its write.** While the gate is closed no
  reply, no request or element a turn sends, and no later delivery goes
  out, so a caller never hears of a turn that is not stored.
- **A refused turn runs again.** A write that fails, at once or late,
  by a defect or a typed error, puts the actor back to its last
  snapshot and sends nothing the turn made: no state, sends, timers or
  reply. Its message is delivered again until a run of it is saved, and
  its caller hears that run, as on every provider. The pause between
  tries starts at 200 ms and doubles, at most
  `ShemProvider.RefusedTurnWait` (by default 15 s, the lease Effect
  Cluster uses). A store that keeps refusing holds the caller at most
  that long: then the caller hears `Unavailable` (`StoreRefused`,
  `ran: true`), and the message is still tried, so the call may yet be
  applied.
- **Entry points answer after their write.** `Actor.create`, `submit`,
  `trigger` and `triggerAt` answer once their write is made, and fail if
  it is refused, at once or late. So does the provider itself: a store
  from before, whose entries it moves as it starts, fails its Layer if
  the store refuses a move, whenever it does.
- **A store reads its own writes**, made or still waiting. One whose
  reads show waiting writes says which with `waiting(id)`, so a provider
  that runs turns side by side (Effect Cluster) holds a turn that read
  such a value until the write is made, and refuses it if the write is.

## How Shem maps onto it

| Shem | Memory / SQLite |
| --- | --- |
| an actor | a host in this process |
| one input to an actor | a turn on the host's queue |
| the actor's state and routes | a snapshot each turn (persistent) |
| a function call | run in this process by the executor |
| a timer, a `triggerAt` call | stored, fired after a restart; cancellable |
| a trigger | kept until its actor has applied it (persistent) |
| a receipt | kept in the store; any process over it attaches or cancels it |
| an idle actor | let go after `IdleTime`, restored on its next message |

With `ShemProvider.memory`, timers go with the provider: when its scope
ends, so do they.

A `triggerAt` answers its timer's reference (`t-` and a random UUID),
and `Invocation.cancelTimer` (or `shem timers cancel`) drops a timer
still armed: out of memory, then out of the store, answered
`{ cancelled: true }` once the store has the removal, so no later
process fires it. A timer that has fired (its wire on its way or
applied), one cancelled before and an id never made answer
`{ cancelled: false }`. A removal the store refuses arms the timer again
and fails the cancel. In process on memory, a timer from an earlier
`shem` command is gone with that command (`false`, with the memory
note); with `shem serve --memory`, or a deployment, it is cancellable
until it fires.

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

An actor with no open work (no invocation it serves, no request it
waits on but a sleep, no message for it not yet applied) leaves memory
after `ShemProvider.IdleTime`, 5 minutes unless you provide another, as
an Effect Cluster entity is passivated. On `persistent` its snapshot is
the store's; on `memory` one is kept for it in the process. Its next
message, or a timer it set falling due, restores it as it left it. See
[the providers' overview](/docs/providers/#idle-actors).

## Callers outside

Serve actors and functions over HTTP with `Http.handler`, and call them
from another process with `Http.provider(url)`, or from a shell with
`shem call`:

```ts
const handle = yield* Http.handler(Counter, Price)
```

See [HTTP](/docs/guides/http/) and [Command line](/docs/guides/cli/).

## Lifetime

A provider lives as long as its Layer's scope. When the scope ends, its
running calls are interrupted and it writes nothing more to its store; a
new provider over the same store takes over. The scope's end waits for
each interrupted function run to end, its uninterruptible part
included, and logs one that has not at each `ShemProvider.MidCallBound`
(30 seconds by default; see
[A run asked to stop](/docs/providers/#a-run-asked-to-stop)). Keep the
Layer for as long as its clients, or an `Http.handler` built from it,
are used.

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
