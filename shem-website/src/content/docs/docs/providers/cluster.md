---
title: Effect Cluster
description: Run Shem actors as Effect Cluster entities on socket runners that share one SQLite file, with failover and every wire applied once.
---

The Effect Cluster provider runs Shem actors as cluster entities on
socket runners that share one SQLite file. Start as many runners as you
like: they share the actors, and when a runner ends, its actors, function
calls and timers move to another. It lives in `shem-cluster`, a
package of its own, so Shem's core carries no Cluster code.

```ts title="src/main.ts"
import { Layer } from "effect"
import { NodeRuntime } from "@effect/platform-node"
import { host } from "./shem-cluster.js"
import { counter, desk, price } from "./app.js"

Layer.launch(host({
  actors: [counter, desk], functions: price,
  sqlite: "cluster.db", runner: { port: 34431 }, http: { port: 8431 }
})).pipe(NodeRuntime.runMain)
```

## How Shem maps onto Effect Cluster

| Shem | Effect Cluster |
| --- | --- |
| an actor (definition `D`, key `k`) | entity `Shem/D` with id `k` |
| one input to an actor | a persisted `Deliver` message, applied once |
| the actor's state and routes | Shem's `Store`, saved after every wire |
| what an input makes it send | an outbox saved with the state, then sent |
| a request to another actor | a `Deliver` to its entity, fire-and-forget |
| a function call | a `ShemFn` entity per call |
| a timer (`Timer.Sleep`) | a persisted `DeliverLater` (Cluster's `DeliverAt`) |
| a function's `triggerAt` | a persisted `RunAt` to its `ShemFn` entity |
| a timed trigger's cancel | a persisted `CancelTimer` to the timer's entity |
| a call from Effect code | a `ShemCall` entity, polled for news |
| a receipt | the `ShemCall`'s record in the store |
| a call from outside | a runner's HTTP port, as `Http.handler` answers |
| failover | the cluster's: shards move, messages are redelivered |

## Each wire applied once

Every wire carries an id. The message storage drops a second message with
the same id, and an entity drops an id it applied lately. What an input
makes an actor send is saved with its state and sent after; a restored
actor sends again what the cluster may not have taken, under the same
ids. Hosting an actor type wakes each stored actor whose outbox still
holds sends, as memory and SQLite restore a type's actors, and so does
a runner taking shards over from one that died, for the actors of those
shards. Over a `Store`
that cannot list its ids, a turn that sends first saves a wake of its own
actor in the message storage, answered once the sends are handed over,
so the next runner wakes it without another message. So a runner killed
at any point loses nothing and sends nothing twice.

From Effect code, a creation and a trigger due now return once the actor
has applied them. A `submit`, and a `triggerAt(at)` or trigger due later,
return once the invocation is saved in the message storage, so a runner
that ends right after still has it delivered; one that a stop cuts off is
interrupted, never answered as if kept. Every other send is tried again,
backing off up to five seconds apart, while the message storage refuses
it.

A function's `triggerAt` (`Fn.client(F).triggerAt`) returns once its
call is saved in the message storage, as a `RunAt` message to the call's
own `ShemFn` entity, delivered at its time. The entity answers it only
once the call has ended, so a runner that ends before then, or while the
call runs, leaves it to the next: it runs at least once, with its
idempotency key, as on SQLite. It runs through the implementation its
caller saw, if that runner made it, else through the runner's own (built
with `Fn.implement`, registered, or given to `host`), and waits until
there is one. At the call's time the runner that set it tells the
entity's runner to read its due messages, so it starts on time rather
than at the next poll.

## Leases on one node

On one node a shard's lease is its runner's life (decision 819,
provisional). A runner holds a shard until it releases it or its
process ends. A slow or busy file makes it slower; it never makes the
runner drop its shards or fail over. Each runner records its process id,
that process's start time and its machine in the file, and the others
judge it by them:

- a runner in the same process is alive while its lease keeping is;
- a runner in another process is dead when no process has its id, or
  the process with that id started at another time. A stopped process
  (a pause, `SIGSTOP`) is alive. The start time is read only for a lock
  past the lease, never for a live holder refreshing in time.

```ts
// c's lock operations held back 20 s, past the 15 s lease (a busy file)
lockOf(shard)   // "c" every moment, and after: no lapse, same generation
// c killed
lockOf(shard)   // "p" 1.6 s after the kill (bound 6 s)
```

The laws (`test/runner-life.ts`, `test/lease-lapse.ts`):

- a live runner keeps its shards however long its lock operations
  stall, under the same fencing generation;
- a dead runner's shards are taken within the assignments' and the
  acquire loop's intervals of its death, not a lease;
- a wrong judgement costs no safety: a runner taken for dead has its
  writes refused by fencing (below).

The limits: a hung process (alive, its work stopped) keeps its shards
until it is restarted, and its callers hear `Unavailable` at their
mid-call bound. On macOS a start time has whole seconds, so a process id
reused within the same second is read as the old runner, alive, until
that process exits (liveness, never safety). A runner in another
process-id namespace (two containers on one volume), or one of an
earlier version, is judged by the time rule as before, and while one is
registered every runner of the file keeps the time rule too.

## One owner at a time

An actor, a call's record and a function call each have one owner at a
time, as on Cloudflare and Golem. A runner whose shards another takes
over (one taken for dead, or by the time rule where runners cannot be
judged by process) may still hold their entities in memory, and Effect
Cluster's shard lock is a lease with no fencing token. Without more, the
stale runner resumed mid-turn and saved over the new owner's turns. So
each shard has a generation, which moves on when a runner other than the
last takes it, or the last takes it back after its lease lapsed.
An entity's activation takes it, in one transaction that first finds the
shard's lock held by this runner, and every write the entity makes to
Shem's store is a compare-and-set on that generation. The runner keeps
the generation it took while it holds the shard, so later activations
there take it with no write; once its lease lapses, the shard is
released, or the shard is confirmed again only after a lapse, the next
take makes the transaction again. An acquire takes the generation of
each shard it takes in its own transaction, so the first activation on
one writes nothing either:

```ts
// a runner c stalls 20 s in a turn of a ledger; runner p takes the
// ledger's shard, applies the turn again (c never answered it) and a later one
await book.add({ tag: "b1" })      // applied by p
// c resumes and saves its turn: refused ("fenced: ..."), c stops the ledger
await book.log()                   // ["a0", "s", "b1"]: each tag once
```

The refused write throws `Fenced`, which ends the stale turn before it
sends anything (a turn's sends go once its snapshot is saved) and has
Effect Cluster restart the entity there, dropping its memory. Effect
Cluster fences the turn's reply itself: it confirms the shard's lock in
storage before saving a persisted reply, and a runner that lost it
leaves the message to the owner. The law: whatever a runner's stall, the
store holds only writes made while their writer owned the entity, so
every turn is applied once, in one order, as if no runner had stalled.

The lease is 15 s, refreshed each second (`shardingDefaults`), so a
runner gone is noticed in about 15 s. Effect Cluster gives each refresh
one interval to finish and drops every shard of a runner whose refresh
overruns; on a busy file a refresh (two statements, each waiting for
another process's write lock) took up to 9.9 s. So a runner's
statements wait for the lock without stopping its event loop, and a
refresh is answered at once from what the last successful one
confirmed, while that provably holds (the lease less 3 s, from when
that refresh's transaction began, holding the write lock), so no stall
of the event loop makes it overrun its deadline. The answer can only
leave shards out. A runner keeps
its shards while some refresh succeeds within 12 s; one that cannot
refresh for that long lets them go, and its writes are refused from
then on. Once its storage answers again it takes them back under a new
generation; while it does not, its heartbeat (a write like a refresh)
ages, and a lease after the last one the other runners take its shards
over, though it still answers their health checks: a runner alive but
cut off from its storage holds its shards from no one. A refresh and a
heartbeat never wait behind the runner's other work on the file: they
take its connection next, ahead of every statement waiting for it, and
wait only for what holds it (behind the message storage's
statements on a busy file, a runner kept no heartbeat for 22 s). A
statement waiting between tries for another process's lock lends the
connection to them, and has it back between their own tries, so it
never waits past its own 5 s for what it lends. Effect Cluster's read
of a runner's unprocessed messages is a write transaction even when it
finds nothing, so the provider makes it only once a plain read with the
same conditions finds a message; that read is lent the connection the
same way, never inside a transaction, and an empty answer misses only
a message committed after it, which the next poll (500 ms) finds.
The read loop's reads, the plain read and the claim of what it found,
take the connection ahead of the runner's other waiting work, after a
refresh or heartbeat: one read delivers every message the runner's
shards hold, while a write delivers only its own (behind the runner's
writes on a busy file, a read waited 12 s before its claim began). A
refresh or heartbeat waiting for another process's lock lends the
connection to plain reads between its tries, and to nothing else.
Acquiring and
releasing go the same way, in the background with no deadline, in the
order asked: a runner handing many shards to a joining one on a busy
file releases them together in one statement, answered within half a
second, so the handover takes seconds rather than retrying each shard
against its own one-second deadline. A release that fails leaves a lock
nothing renews, free within the lease. Fencing makes
any lease safe: a shorter one costs only
spurious failovers, and the lease only says how soon a runner gone is
noticed.

Messages are fire-and-forget sends, so entities never wait on each other:
two actors calling each other do not deadlock. Shem still keeps no order
between messages, and each actor runs one turn at a time over its own
state.

## What is kept

Actors' records stay, as on every provider, and so does a submitted
call's record, which backs its receipt, for its retention after the end
(`ShemProvider.ReceiptRetention`, or what its submission asked with
`Invocation.withRetention`, up to `ShemProvider.MaxReceiptRetention`):
the end stamps the deadline and marks it in an index of deadlines by
shard (a table of the SQLite store, indexed by shard and deadline).
Every half second each runner sweeps the records due in the shards it
holds, reading only those, and deletes each through the shard's fence:
a runner that has lost the shard has the deletion refused, and the
record stays for the shard's new holder. An attach at or past the
deadline, deleted yet or not, and one whose handle was never submitted,
fails with `ReceiptNotFound` at once, as on memory and SQLite.
A caller attached before the deadline reads on while it lives: as long
as it is attached, its runtime sends the record's `ShemCall` a
`Renew` every second, whatever it reads, and the owner keeps the
lease (ten seconds) under its shard's fence. The sweep holds a record
whose lease is live. A caller whose renewals stop for ten seconds is
gone: its record follows the deadline, and if the caller returns, it
hears `ReceiptNotFound`. The lease is in the store, so a record
survives a shard move while its caller's renewals reach the new owner
within four seconds.
Records an earlier Shem version ended are not migrated: they get no
deadline. Shem had no release before this change. (Decided by: John.)
An attached caller
that goes away interrupts the invocation, and the actor writes that end
to the record, after anything it sent it before, so every later attach
ends interrupted at once.
[`shem cancel`](/docs/guides/cli/#cancelling-a-submitted-call-shem-cancel)
(`POST .../receipts/<handle>/cancel`, through any runner's `http` port)
interrupts the call the same way without attaching to it, and answers
once the actor has written its end.

A call triggered at a time (`Trigger-At` on a method's route or on
`/fn/<name>`, or `triggerAt` from Effect code) answers its timer's
reference: a 202 with the reference as the body and the timer's id in
`Shem-Timer`. The id is the persisted message's own (`t-` and a random
UUID): the `DeliverLater`'s, for an actor, and the `RunAt`'s, for a
function, whose `ShemFn` entity it also names.
[`shem timers cancel`](/docs/guides/cli/#cancelling-a-timed-trigger-shem-timers-cancel)
(`POST /<actor>/<key>/<method>/timers/<id>/cancel`, `POST
/fn/<name>/timers/<id>/cancel`, through any runner's `http` port) drops
one that has not fired. Cluster's message storage is not read for it:
the timer waits there, so Shem keeps its own record of each one in the
shared store, written before the timer is handed to the cluster. The
entity a timer reaches takes the record out as the timer's first copy
arrives (the on-time one or the persisted one): from then on the timer
has fired. A cancel is a persisted message to that same entity, which
handles it one message at a time with the timer's copies, so exactly
one of the cancel and the firing finds the record. A cancel that finds
it marks it cancelled and answers `{"cancelled":true}` once the mark is
written. Every copy that arrives later is dropped before anything else,
without even restoring the actor, so after `true` the call never runs,
on any runner, after any restart, a copy delivered again included. The
answer is `{"cancelled":false}` once the timer has fired, after an
earlier cancel, for an id never made, and for a reference with another
actor, key, method or function. No record of a fired timer is kept, so
the answer has no `fired` time. A cancelled timer's record stays until
its persisted copy arrives and 15 minutes after that, past any on-time
copy or delivery again, and then each runner's once-a-minute sweep
removes it. `shem calls` lists a pending timer with its reference (read
from the message storage, as below) and leaves out a cancelled one;
`shem inspect` lists an actor's pending timed calls with their ids, from
Shem's records.

A
call's record is opened by its caller before the
invocation is sent, so a stream element that arrives after the record
was collected, however late, is dropped rather than making a record
that never ends. What finished is collected: a call's record once its
caller has the end or interrupts the call (or its provider stopped,
once the end comes, or then if it had come; or its process was taken as
gone, below, at once), a function call's kept input once the
call is over, an actor's
creation mark once the actor is saved, and each processed message, with
its reply, once it is older than `retention` (an hour by default, long
past any redelivery; the message storage's ids catch a message sent
again for that long). A message not yet processed, such as a call
triggered for later, is never collected.

```ts
ShemCluster.host({ actors: [counter], sqlite: "cluster.db",
  runner: { port: 34431 }, retention: "15 minutes" })
```

A caller from Effect code whose word never reaches its call's record,
because its process was stopped or killed first, is noticed by its
lease: each process keeps one in the store while it has calls waiting,
renewed every second. Once a caller's lease has stayed unchanged for ten
seconds, its records count it gone. No runner can tell a process gone
from one only stalled that long (a GC pause, blocking work, `SIGSTOP`, a
laptop's sleep), so each record then treats a call still running as if
its caller had gone away: the invocation is interrupted, and the record
is collected. A stalled caller that resumes hears interruption, and the
invocation was interrupted too, or had ended before the interruption
reached it, as for any caller interrupted then; it never hears
interruption of an invocation that runs on to its end. A call that had
ended is not interrupted: its record, end and all, is kept for 15
minutes from then (as Cloudflare keeps an end for a caller away), so a
stalled caller that resumes hears the end, as on memory and SQLite, and
one that never resumes leaves the record collected once the 15 minutes
are over. Its other waiting calls go the same way, and its new calls
take a new lease.

### A function's table of calls

A function call with a key you give is one call per key on Cluster, as
on memory and SQLite, with the
[laws of the idempotency guide](/docs/guides/idempotency/#function-calls)
(decision 868, provisional; Shem Cluster protocol 7). Each shard of a
function's table, one per (function, calling scope), is a Cluster entity
of its own, `ShemFnTable`, which handles one message at a time and
writes the shard to the shared store before it answers:

- A call through the table first claims its key there. A key new to the
  shard is marked running at the call's own entity, and runs; one kept
  is answered from the table (its elements and end, or `Unconfirmed`),
  and nothing runs.
- A key running at another call attaches to it: the running call sends
  the newcomer what it has emitted, then the rest and its end. If that
  call has gone (its runner ended mid-run), the key is claimed again:
  a function safe to repeat runs again, and one declared
  `replay: "unsafe"`, whose start the claim recorded, is `Unconfirmed`.
- The end is recorded in the shard before it is sent to anyone. A record
  the store refuses is not kept: every caller hears `Unconfirmed`, and
  the key runs again later. A run every caller left is interrupted and
  records nothing, once it has ended: until then its key stays held
  ([A run asked to stop](/docs/providers/#a-run-asked-to-stop)). A
  call of the key in that time ends `Unavailable` with reason
  `RunUnended`, having run nothing, once the run has gone the mid-call
  bound unended since it was left, as its runner counts it; the
  run is logged at each bound until it ends. The provider's stop waits
  for its runs' ends the same way (ticket 425; checks
  `test/ticket425.ts`).

```ts
const Charge = Fn.define("charge", {
  argument: { order: Schema.String },
  result: Schema.String,
  replay: "unsafe"
})
// on any runner, after any restart:
yield* Fn.client(Charge)({ order: "o-7" }).pipe(Idempotency.withIdempotencyKey("o-7"))
```

A shard's entity lives where Cluster places it, so the table is shared
by every runner of the cluster; the checks are `test/function-table.ts`,
CFT1 to CFT12, and their mutants `test/function-table-mutants.mjs`.

## Hosting

`host` takes:

| Option | Meaning |
| --- | --- |
| `actors` | the actor implementations every runner hosts |
| `functions` | a Layer implementing every function the actors call |
| `sqlite` | the SQLite file all runners share |
| `runner` | this runner's address: `{ port, host?, listenHost? }` |
| `sharding` | Effect Cluster sharding settings, over Shem's defaults |
| `http` | an HTTP port, `{ port, host?, inspection? }`, answering as `Http.handler` does (`inspection`: the [inspection routes](/docs/guides/http/#inspection-routes)' verifier, which list and inspect from the shared store; a timer already handed to Cluster's message storage is not shown by `inspect`, except a call triggered at a time, shown with its timer's id from Shem's own record, and is listed by `shem calls`, read from that storage, a pending timed call with its timer's reference; `GET /?events` answers 501: Cluster has no stream of its events yet; `GET /<actor>/<key>/history` answers 501: its message storage keeps an actor's inputs only until Shem's collector deletes them, an hour, and none of its states) |
| `retention` | how long a processed message is kept, default `"1 hour"` |

Like every Shem options object, it refuses a key it does not read.

Start each runner on its own ports over the same file (here
`src/main.ts`, which runs the package's sample application). Whichever
runner a request reaches, the cluster delivers it to the runner that holds
the actor's shard:

```sh
node dist/src/main.js --sqlite cluster.db --port 34431 --http 8431
node dist/src/main.js --sqlite cluster.db --port 34432 --http 8432
```

`host`'s types check that the program is whole: `functions` implements
every function the actors call, and every actor type they create or call
is among `actors`, since every runner hosts every actor type.

### Rolling deploys

Replace runners one at a time to deploy new code: an actor moves with its
shard to a runner of the new code, its state, open invocations and
streams going on there ([Deploys](/docs/guides/deploys/)). Your own code
may differ between runners while they roll; Shem's may not. To move to
a Shem of another protocol, stop every runner, then start the new
version.

The store keeps one record of the live runners. Each runner has a mark
there with the Shem Cluster protocol it speaks (`ShemCluster.PROTOCOL`)
and a count it moves on every second. Every change to the record is the
store's atomic compare and set, `swap`. So:

- A runner that finds a live runner of another protocol refuses to
  start: its Layer dies with `ShemCluster.ProtocolMismatch`, naming both
  versions. Two runners of different protocols started at the same
  moment cannot both start: the second one's swap fails, and it reads
  the first one's mark.
- A mark is live while its count moves, as each reader sees it by its
  own clock, so the machines' clocks need not agree. A mark that has not
  moved for 10 s belongs to a runner that is gone, and it is removed.
- A runner that stops removes only its own mark.
- A runner taken as gone (stalled for over 10 s) while a runner of
  another protocol started stops sending and writing, and says so.
- A store without `swap`, or one that refuses the record's write three
  times, keeps the runner from starting, and the runner says why.
  `ShemCluster.sqliteStore`, `ShemProvider.sqliteStore` and
  `ShemProvider.memoryStore` have `swap`; a store of your own needs it
  to run under Cluster.

A new Shem Cluster protocol is a boundary
([Upgrading Shem itself](/docs/guides/deploys/#upgrading-shem-itself)):

- Every persisted message carries the protocol it was sent at. A runner
  drops one of another protocol unread, with a warning naming the
  entity, the message and both protocols, and a caller waiting for the
  call it carried hears `Unavailable` (`ProtocolRefused`).
- The first runner of a new protocol drops the working records the
  earlier one left (calls in flight, timers' records, read marks), each
  named, then a line of their counts by kind. A runner that dies halfway
  leaves the rest to the next.
- An actor's snapshot keeps its state across the boundary. One of
  another format is not read: the actor refuses each call
  (`ProtocolRefused`, naming both formats) and the snapshot is left.

## Composing by hand

`host` builds three pieces, also exported:

- `runner(options)`: Effect Cluster's socket runner and Shem's `Store`
  (`sqliteStore`) in the same file, with the collector of processed
  messages (`retention`). `shardingDefaults` makes the cluster notice a
  runner gone in about fifteen seconds (see One owner at a time).
- `sqliteClient(path)` and `sqliteStore(path)`: the SQL client the
  runner's Sharding keeps its messages and shard locks with, and Shem's
  `Store`. Both use one connection to the file per process, which every
  runner of the process shares. A second connection would stall:
  `node:sqlite` waits for a lock synchronously, and a SQL transaction
  holds the lock across fiber yields, so the thread stopped for 5 s, then
  the write failed "database is locked". A `Store` write made during a
  transaction is made in it, and made again if it rolls back; unless
  the transaction is its own fiber's, it is answered only once the
  transaction commits, so nothing depending on it leaves before it is
  durable. A `Store`
  write waits for another process's lock without blocking the event
  loop (tried with no busy timeout, and again every 2 ms), the store's
  writes in order behind it, and nothing that
  depends on it leaves the runner before it is made. Writes that waited
  together are made in one transaction, one commit for them all (a
  refused one refused alone). The SQL client's writes waiting for the
  connection are made so too: once one write transaction holds the
  file's write lock, each write handed the connection after it runs in
  a savepoint of its own inside that transaction, in the order asked,
  seeing what those before it wrote; one that fails rolls back its own
  savepoint alone, and the rest share one commit (at most 32 writes or
  100 ms; a plain read never runs inside it). Each, a refusal too, is
  answered once that commit lands, so no answer goes out on a write a
  crash could still lose. Durable means on stable storage: every
  connection runs at `synchronous = FULL` with `fullfsync = 1`, set
  explicitly when the file is opened, so a commit is synced before it is
  answered, the drive's cache flushed too (on macOS, `F_FULLFSYNC`; a
  plain fsync there leaves it in the cache), whatever SQLite's default in
  the running build or a preload says. On macOS that flush is the price
  of the guarantee: measured on one Mac (`node:sqlite`, WAL, 100
  commits), a commit took 14.2 ms with it and 0.05 ms without. On Linux
  an fsync already reaches stable storage and the pragma costs nothing.
  The flush never stops the runner: the file's writing connection runs
  in a worker thread, and a commit is made off the event loop. Made on
  the loop, a commit on a busy disk stopped it for seconds, and the
  runner's HTTP port answered nothing meanwhile. A store write is
  answered once its commit lands. The store's reads use a read-only
  connection of their own, and its overlay holds the writes not yet
  committed, so a read sees the store's own writes.
  A transaction's pages stay in memory until its commit, so a large
  write, such as an actor with a big state, never writes to disk while
  the runner waits. Its memory is about the size of what it saves.
  **Bundling.** An app that hosts Cluster bundles like any other Node
  app, into one file if you like. The worker starts from its source
  inside Cluster's code, not from a file beside it, so a bundler needs
  no extra entry or copy:

  ```sh
  esbuild app.ts --bundle --platform=node --format=esm --outfile=dist/app.mjs
  ```

  A worker that cannot start fails the store's open at once, with an
  error naming it, never a hang.
  A call the worker does not answer within 60 s, on a disk too busy
  to answer, ends the connection: that call and every later write of
  the store fail at once, naming the file and that its connection is
  gone. None waits its own 60 s again, and none is given the late
  answer of the call that timed out.
  A runner on that file stops. Its shards, its registration and its
  identity are released through a fresh connection, so another runner
  takes its shards within seconds, though its process lives on.
  A rollback that fails, after a commit or a statement failed, discards
  the connection and opens a fresh one on the file: each caller of the
  failed commit hears its failure, and no later write runs inside the
  transaction that could not be rolled back, so a write answered ok is
  in the file.
  A write of an actor
  or call waits no longer than its runner's lease of the shard: once that
  lapses it is refused (`Fenced`) and the entity stops there. A write
  of no shard (the provider's own records) waits no longer than a lease
  either, then is refused (`Stalled`): a process that cannot write for
  a lease has lost its shards anyway. A turn whose write is refused, so,
  is delivered again until a run of it is saved, and its caller hears
  that run, as on memory and SQLite. The store's reads show its writes
  still waiting, and each entity has its own gate, so an entity's turn
  that reads a value another's write still waits to make waits for that
  write before it writes or sends anything, and is refused (and runs
  again) if that write is; the provider's own lease renewals and wake-ups
  do not act on a value still waiting either. A send waits only for the
  writes it follows: its own entity's writes and the waiting writes its
  turns read, or the provider's own for a send from outside any
  entity. A write of actor A held behind the file's lock holds no send
  of actor B: B's calls go on while A's write waits. The
  store's own tables, made as it starts, wait the same way, until the
  file is free, so a runner started while another holds the lock starts
  once it is let go. The
  collector of old messages never waits for the lock: a sweep that meets
  another process's lock is left to the next one.
  Processes take the file's write lock in turn: one waiting for it says
  so in a file beside the database (`<file>-shem-turn`), and one that
  has just let the lock go leaves it to the waiter, for up to 50 ms,
  before its next write. Without this, a process with writes queued
  took the lock back as it let it go, and another process's write
  waited behind its whole queue.
- `provider`: the `ShemProvider`, needing `Sharding` and a `Store`.
- with `http`, a port answering as `Http.handler` does.

Over Effect's in-process `TestRunner`, `provider` runs a program in one
process, as the tests do:

```ts
const env = ShemProvider.host(counter).pipe(
  Layer.provideMerge(ShemCluster.provider),
  Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore))
```

## Callers outside

With `http`, each runner answers Shem's HTTP routes
(`POST /<actor>/<key>/<method>`, NDJSON for streams), so any HTTP client,
or Effect code through `Http.provider(url)`, reaches the actors through any
runner, with the whole client API: creation, receipts and methods that
receive too (see [HTTP](/docs/guides/http/)). It answers
`Prefer: respond-async` too, and serves every function `functions`
implements at `POST /fn/<name>`, a function's `triggerAt` among them
(`Trigger-At`): the call is a persisted `RunAt`, as from the runner's own
provider, so `Fn.client(F).triggerAt` through `Http.provider` is kept by
the cluster until it has ended. An actor method's `triggerAt` is served
the same way, on the method's route with `Trigger-At`: the runner's own
provider keeps it as it keeps `c.add.triggerAt(...)`, so through
`Http.provider` it runs once, at its time, after a runner restart too.
Effect code on the runner
itself gets the hosted actors from the Layer: `Actor.client` of one of them
needs nothing more.

## Limits

Some of these are platform limits, which stay; the rest are bugs being
fixed. [What differs between providers](/docs/providers/#what-differs-between-providers)
says which.

- Every runner hosts the same actor types and functions.
- The runners share one SQLite file: Cluster here is for one node, as
  Shem's SQLite host is. A process stopped while it holds the file's
  write lock (a debugger, a frozen VM, `SIGSTOP`, a pause inside a
  commit) stops every other writer on the file, the runners' heartbeats
  and lock refreshes among them, since SQLite cannot take the lock back.
  The runners wait and keep their shards, as a slow disk only makes
  them slower (see [Leases on one node](#leases-on-one-node)). Once the
  process lets the lock go, every runner renews its own locks within
  4 s at the defaults, and no write is lost or doubled. A runner closed
  meanwhile does not wait for the freeze: its close has one deadline, a
  lease from its start, past which every statement and write of that
  runner (Effect Cluster's own among them) fails at once, so the close
  ends within the lease, one statement in flight (5 s) and Effect
  Cluster's entity termination timeout (`entityTerminationTimeout`, 5 s
  at Shem's defaults), which its drain waits for a turn still running;
  past the deadline a shard's release is bookkeeping only, with no IO.
  It says what it left, and what it leaves is a dead runner's, collected
  as such. A turn whose write the close refuses waits for that drain,
  which cuts it off, so its message is replayed later; it is never
  restarted. A
  runner built from `ShemCluster.host` starts the deadline as its close
  begins; one assembled by hand from `ShemCluster.runner` starts it as
  `runner`'s own layer closes, so entity types registered above it close
  first under no deadline. A platform limit.
- A caller holds at most 10,000 unread elements or 8,000,000
  characters, as on every provider
  ([What a caller holds](/docs/guides/streaming/#what-a-caller-holds)):
  the caller saves what it has read in the shared store, an actor's
  turn that would leave it holding more is undone and its message
  waits, and the caller's reads send the actor a persisted message
  once there is room. A caller whose runner's lease lapses is let go
  with its fenced call. A runner's HTTP port writes the answer only as
  the client takes it, so an HTTP client that does not read holds the
  actor back too.
- A callee holds at most 10,000 elements or 8,000,000 characters of one
  sender's input unapplied, as on memory and SQLite
  ([What a callee holds of its input](/docs/guides/streaming/#what-a-callee-holds-of-its-input)):
  the callee saves what it has applied in the shared store, and a
  sender with no room marks its wait and is woken by a persisted
  message. A function run streaming to an actor waits for it the same
  way.
- A cycle of actors each waiting for room on the other's stream still
  waits for ever here; memory and SQLite end it `BackpressureCycle`,
  and this provider detects it only if it can be as exact here
  (ticket 111). A cycle through a function run waits on every provider.
- An attachment waiting through one runner's HTTP port answers
  `409 {"interrupted": true}` when its call is cancelled through
  another's, and a runner's port answers a request sent on a pooled
  connection as its idle timer runs, never a reset
  ([A reset connection](/docs/guides/http#a-reset-connection)).
- Shem's `Store` is a SQLite file the runners share: one machine, or a
  shared filesystem SQLite trusts.
- A call from Effect code waits at most its first-call bound for a
  runner to open it: 37 s under `shardingDefaults`
  (`ShemCluster.startBoundOf(settings)` for others), twice the time a
  shard lawfully waits for a new owner once its runner is gone. Past it,
  with no runner holding the call's shard, the call ends `Unavailable`
  (`NotStarted`, `ran: false`) and is fenced in the store, so it never
  runs later, when a runner takes the shard on:

  ```ts
  const answer = yield* Actor.client(Counter)({ id: "a" }).get().pipe(
    Effect.catchDefect((d) =>
      d instanceof ShemProvider.Unavailable &&
      d.reason._tag === "NotStarted" && !d.ran
        ? Effect.succeed(-1) // nothing ran: safe to call again later
        : Effect.die(d)))
  ```

  The bound is only for a start. A call that has had an element and
  then loses its runner is not ended `NotStarted` by it
  (`test/start-bound.ts`, FCB3).

- A call that has started waits at most its mid-call bound to reach its
  runner again once a poll of it goes unanswered: 47 s under
  `shardingDefaults` (`ShemCluster.midCallBoundOf(settings)`), the
  first-call bound plus the 10 s a poll waits for news, counted from
  that poll's send. Past it, with no runner holding the call's shard,
  its caller hears interruption if it had elements, or `Unavailable`
  (`Unconfirmed`, `ran: true`) if it had none; the call goes on where it
  runs. Set another per runner, at most 15 minutes
  (`test/mid-call-bound.ts`):

  ```ts
  ShemCluster.host({
    actors, sqlite, runner: { port: 4000 }, midCallBound: "2 minutes"
  })
  ```

- A turn that never awaits holds its runner's event loop, so the runner
  answers no poll, and past the caller's mid-call bound the caller takes
  it for gone: `Unavailable` (`Unconfirmed`, `ran: true`) naming the
  bound (`test/spin-past-bound.ts`: a 70 s spin, the bound set to 15 s,
  heard 16.3 s in). A caller that had not yet heard the call start waits
  out the first-call bound first. Open gaps: a call of turns each within
  the bound, run back to back, is taken for gone too (ticket 384); a
  bound under the 10 s a poll waits for news takes a quiet live call for
  lost (ticket 385); and the loss can come up to 15 s after the
  first-call bound (ticket 386).

- A function call cut off by its runner's end runs again from the start,
  with the same idempotency key (at least once). A function that
  receives, run again, gets its whole input again from the first
  element, each once, as on memory and SQLite: each element is answered
  as it comes, so the entity's mailbox never fills, and kept in Shem's
  store until the call is over, its end handed over. An element that
  arrives before the call's run has begun is kept, however late the run
  begins. Its receiver hears one run only: each element once, then that
  run's end; or, when the run it was hearing is lost after it had an
  element, interruption, rather than elements of two runs (a run again
  need not yield the same elements), and the later run is then stopped.
  Each call numbers its own runs, so a run again never repeats an
  earlier run's number, and the store needs no atomic increment. The
  receiver saves which run it hears with what it heard, in one write,
  so a receiver whose own runner dies hears the same message again, not
  a new run.
- A killed runner's actors resume once its shard locks expire (fifteen
  seconds with `shardingDefaults`).
- A timed trigger's cancel decides from Shem's own record of the timer,
  not from Cluster's message storage, where the timer itself waits: a
  cancelled timer stays there until its time and is dropped when it
  arrives. Over a `Store` that cannot list its ids, a cancelled timer's
  record is never swept, one small record per cancelled timer. Runners
  of Shem Cluster protocol 1 knew no such record, so this release is
  protocol 2: stop every runner of an older Shem before starting it.
- Shem Cluster protocol 5 keeps each actor's ended calls by key in its
  snapshot, in its table of calls by key. A runner of 5 does not run
  beside one of 4. An actor's snapshot from an earlier protocol loads, but the
  calls it kept by key are not carried over, so a call whose key was
  given before the upgrade runs again after it (ticket 161).
- Shem Cluster protocol 7 keeps a function's calls by key in a table of
  its own, an entity per shard (decision 868). A runner of 7 does not
  run beside one of 6; a function call with a key that was running
  across the upgrade runs again.

:::note[Dependencies]
The package pins `effect` and `@effect/platform-node` at 4.1.2, the
release Shem is built on. Its SQL client is Effect SQL's on Node's
built-in `node:sqlite`.
:::

## See also

- [Providers](/docs/providers/)
- [Durability](/docs/guides/durability/)
