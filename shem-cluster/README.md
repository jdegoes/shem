# Shem on Effect Cluster

The Effect Cluster provider for Shem: actors as cluster entities, on
socket runners that share one SQLite file. It is a package of its own
(decision 247), so Shem's core carries no Cluster code and Golem or
Cloudflare applications never bring it in. Like the other providers, it
imports `shem`, `shem/provider` and, for its options checks,
`shem/internal/function` and `shem/internal/options`.

## How Shem maps onto Effect Cluster

| Shem | Effect Cluster |
| --- | --- |
| an actor (definition `D`, key `k`) | entity `Shem/D` with id `k` |
| one input to an actor | a persisted `Deliver` message, applied once |
| the actor's state and routes | Shem's `Store`, saved after every wire |
| what an input makes it send | an outbox saved with the state, then sent |
| a request to another actor | a `Deliver` to its entity, fire-and-forget |
| a function call | a `ShemFn` entity per call (`Run`, `Input`) |
| a timer (`Timer.Sleep`) | a persisted `DeliverLater` (Cluster's `DeliverAt`) |
| a function's `triggerAt` | a persisted `RunAt` to its `ShemFn` entity |
| a call from Effect code | a `ShemCall` entity, polled for news |
| a streaming method, from Effect | elements as the `ShemCall` gets them |
| a receipt | the `ShemCall`'s record in the store |
| a call from outside | a runner's HTTP port, as `Http.handler` answers |
| failover | the cluster's: shards move, messages are redelivered |

A wire is applied once. Each carries an id: the message storage drops a
second message with the same id (its primary key), and an entity drops
an id it applied lately (a runner that ends after saving, but before the
cluster recorded its answer, gets the message again). What an input makes
an actor send is saved with its state and sent after; a restored actor
sends again what the cluster may not have taken, under the same ids.
An actor is restored when a message reaches it, and hosting an actor
type wakes each stored actor of it whose outbox still holds sends (a
runner stopped or killed between a turn's save and its sends), as memory
and SQLite restore a type's stored actors when it is hosted. A runner
that takes shards over from one that died (it checks once a second)
wakes the stored actors of those shards whose outboxes hold sends, too
(ticket 30: the runners still alive had hosted their types long before,
so an actor whose runner died after answering the message that made its
turn, before its sends went, waited with them unsent, and its caller
for ever, when nothing more came for it). A wake is
answered only once those sends are handed over, so a runner stopped
during it leaves it for the next. So a runner
killed at any point loses nothing and sends nothing twice. Over a `Store`
without `ids`, which cannot list its actors, a turn that sends first saves
a wake of its own actor in the message storage, answered once the sends
are handed over, so the next runner wakes that actor without another
message.

This process hands its sends to one entity over one after another, but
Shem keeps no order between messages (decision 293): after a runner's
end a wire may arrive after later ones, and timers to one actor may end
in any order. A stream element that so arrives after its stream's end is
dropped (decision 307): the actor no longer holds the request, and a
`ShemCall` that holds the end stores nothing more. A call's record is
opened by its caller before the invocation is sent, so a `ShemCall`
that finds no record has been collected and drops what comes, however
late (ticket 16: an element opened the record, and a list of the last 64
collected calls guarded only against those). Each actor runs one
turn at a time over its own state.
Messages are discarded sends, so entities never wait on each other: two
actors calling each other do not deadlock. A creation, and a trigger due
now, from Effect code return once the actor has applied them; a `submit`,
and a `triggerAt(at)` or trigger due later, return once the invocation is
saved in the message storage, so a runner that ends right after still
has it delivered. One whose message a stop cuts off, or the message
storage refuses, is interrupted: it never answers as if kept. Every other
send (what an actor's turn or a function call sends, a call from Effect
code, the replies and elements back to it, a wake) is tried again,
backing off up to 5 seconds apart, while the message storage refuses it
and the provider runs.

The runner that sets a timer also sends it on time, and the actor fires
each timer once, whichever copy arrives first.

A function's `triggerAt` from Effect code (`Fn.client(F).triggerAt`) is
the provider's `triggerFunction`: a persisted `RunAt` message to the
call's own `ShemFn` entity, delivered at its time (Cluster's
`DeliverAt`), saved before `triggerAt` returns. The entity answers it
only once the call has ended, so a runner ending before its time, or
while it runs, leaves it to the runner that holds the entity next: it
runs at least once, with its idempotency key (ticket 14: it ran in the
caller's process, and a restart before its time lost it). It runs
through the implementation its caller saw, if this runner made it, else
the runner's own (built over the provider with `Fn.implement`,
registered, or given to `host`), and waits, still kept, until there is
one. At its time the runner that set it sends the entity a `Due`, which
makes the entity's runner read its due messages at once, so the call
starts on time rather than at the next poll.

## Use

```ts
// src/main.ts
import { Layer } from "effect"
import { NodeRuntime } from "@effect/platform-node"
import { host } from "./shem-cluster.js"
import { counter, desk, price } from "./app.js"

Layer.launch(host({
  actors: [counter, desk], functions: price,
  sqlite: "cluster.db", runner: { port: 34431 }, http: { port: 8431 }
})).pipe(NodeRuntime.runMain)
```

Start as many runners as you like on one SQLite file, each on its own
ports (`src/main.ts` runs the sample application:
`node dist/src/main.js --sqlite cluster.db --port 34431 --http 8431`).
They share the actors: whichever runner a request reaches, the cluster
delivers it to the runner that holds the actor's shard.

`host` builds three Layers, also exported for composing by hand:

- `runner(options)`: Effect Cluster's socket runner (`NodeClusterSocket`,
  with `SqlMessageStorage` and `SqlRunnerStorage` on `SqliteClient`) and
  Shem's `Store` (`sqliteStore`) in the same file. `shardingDefaults`
  makes the cluster notice a runner gone within seconds; pass `sharding`
  to change any setting but the runner's addresses, which `runner` gives.
  The message storage keeps a message once processed (its id is how one
  sent again is dropped); each runner deletes those processed more than
  `retention` ago (default `"1 hour"`, any `Duration.Input`), with their
  replies, and never one not yet processed.
- `provider`: the `ShemProvider`, needing `Sharding` and a `Store`. Over
  Effect's in-process `TestRunner` it runs a program in one process, as
  the tests do:

  ```ts
  const env = ShemProvider.host(counter).pipe(
    Layer.provideMerge(ShemCluster.provider),
    Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore))
  ```

- with `http`, a port answering as Shem's `Http.handler` does
  (`POST /<actor>/<key>/<method>`, NDJSON for streams; `POST /<actor>`
  creates; `.../receipts` submits and `.../receipts/<handle>` attaches;
  a method that receives takes NDJSON lines while it answers; every
  function `functions` implements at `POST /fn/<name>`, and a function's
  `triggerAt` there with `Trigger-At`, kept by the cluster, as an actor
  method's `triggerAt` is on its route), so any
  HTTP client, or Effect code through `Http.provider(url)`, reaches the
  actors and functions through any runner with the whole client API.

`host`'s types check the program is whole, as Golem's and Cloudflare's do:
`functions` must implement every function the actors call (and need nothing
more than what the runner gives them: its `Store`, which
`ClaudeAgent.storeSessions` uses, its `Sharding`, and this provider, for
`ShemProvider.registry`; not `ShemProvider.remote({ actors })`, as the
functions are built before the actors are hosted), and every actor type they
create or call must be among `actors`, since every runner hosts every actor
type of the cluster; an actor type listed twice makes the result something
other than a Layer (`src/host-types.ts` holds the checks). The Layer gives
Effect code on the runner the hosted actors (`Actor.client` of one of them
needs nothing more), not the functions, which only the actors use; a stream
whose consumer stops early interrupts the invocation, as on memory.

Shem is a dependency (`"shem": "file:../shem"`, copied by `.npmrc`'s
`install-links`; `npm test` refreshes the copy first). TypeScript and
Node's types are its own development dependencies.

## Dependencies

Pinned exactly, at the release Shem is built on:

| Package | Version | For |
| --- | --- | --- |
| `effect` | 4.1.2 | Effect Cluster (`effect/cluster`), RPC, SQL |
| `@effect/platform-node` | 4.1.2 | `NodeClusterSocket`, `NodeRuntime` |
| `@effect/sql-sqlite-node` | 4.1.2 | `SqliteClient` over `node:sqlite` |

Effect's Node and SQLite packages are released in lockstep with `effect`
(each 4.1.x asks for `effect ^4.1.x`), so 4.1.2 is the one that matches
Shem's `effect` 4.1.2 without a second copy of Effect; 4.2.0 is out but
asks for `effect ^4.2.0`. `@effect/sql-sqlite-node` uses Node's built-in
`node:sqlite` (no native module to build; tested on Node 26). npm also
installs `@effect/platform-node`'s optional peer `redis`, which nothing
here uses.

## Test

```sh
npm install && npm test   # type-check and build, then the TestRunner suite
npm run properties        # the property suites
npm run e2e               # three runner processes, failover, a restart
```

`npm test` runs the Effect Cluster checks that ran in Shem's core suite
before the provider moved here, under the same names (`test/providers.ts`,
`test/cluster-parity.ts` and the Cluster halves of `test/adversarial*.ts`;
the memory halves stayed in core), and `test/limits.ts`, for the limits
lifted: elements reach an Effect caller as they are yielded, a receipt
outlives the provider that took it, and a receiving function gets its
elements through its own entity. `test/ticket<N>.ts` holds the checks of
tickets fixed here (`code/shem-tickets`): the whole client API through a
runner's HTTP port (5), sends a store without ids would have left (6), a
receipt never submitted (7), finished work collected (10), a receipt
whose attach was interrupted ending interrupted at once (20), and a
function's `triggerAt` through a runner's HTTP port kept by the cluster
(21), an actor's `triggerAt` through it kept the same way (25), one run
heard per call run again, over three runner processes with one killed
mid-run or at a run's end (27), a receiving function run again after
its runner is killed partway through its input getting its whole input
(28), a call's record collected whichever way a restart falls against
its end and its caller (29), an actor whose runner is killed after
answering a message, before its sends were saved, still sending them
(30), and a receiver's runner killed between its run mark and the
interruption it heard still hearing one run (31). A call in those
three-runner checks that has not ended within 45 s prints its state
(`test/ticket27-diagnose.ts`: its messages and replies, run marks, the
shard's holder, the runners' logs).

`npm run e2e` (`test/e2e.mjs`) starts three runners of the sample
application on one SQLite file in a temporary directory, drives them over
HTTP, and removes everything after. It checks:

- counter state through all three runners, Effect code calling through
  `Http.provider` (a call and a stream), a function, an actor calling
  another, a timer, a stream (the first element well before the end), a
  self-call, a function that receives (five calls, placed on any
  runner), tied timers each ending once, and an actor driving itself that a stop
  sent meanwhile halts;
- failover: twelve actors with pending timers and six long function
  calls across the cluster, then the runner running the most of those
  calls killed (`SIGKILL`). Every call cut off runs again on another
  runner and answers its caller, every timer fires exactly once (checked
  again three seconds later), and every actor's state is intact;
- a restart of every runner (`SIGTERM`, then all three again): actor
  state survives, and timers pending across the restart fire exactly
  once.

## Limits

- Every runner hosts the same actor types and functions: an actor's
  entity, or a function call's, runs on whichever runner holds its shard.
- Shem's `Store` is synchronous, so it is a SQLite file the runners share:
  one machine, or a shared filesystem SQLite trusts. Across machines,
  `runner`'s pieces take any SQL database for the cluster
  (`NodeClusterSocket.layer({ storage: "sql" })`), but Shem's store would
  need an adapter of its own (not provided).
- A function call cut off by its runner's end runs again from the start,
  with the same idempotency key (at least once, as on SQLite). A
  receiving function run again gets its whole input again, each element
  once, from the first, as on memory and SQLite: an element sent to a
  call is answered only once the call's run has ended, so the message
  storage delivers every one again, in order, to the runner that runs it
  next (ticket 28: answered as it came, a run again got none of the
  elements its first run had been sent, and waited for ever). A run
  again need not yield the same elements, so each run is numbered and
  its receiver (an actor that called the function) hears
  one run only: each element once, then that run's end; or, when the run
  it was hearing is lost after it had an element and another has begun,
  interruption, the call going on unheard (ticket 27, as on memory,
  SQLite and Cloudflare).
  Run numbers come from one sequence in the store, taken in one SQLite
  statement and never reset, so a run again never repeats an earlier
  run's number: not when its runner died between the run's last element
  and its end, nor after the call ended or was interrupted. A receiver
  keeps its run mark (`~run/`) only after it saved what it heard (its
  turn, or its record), and a message is answered only after both, so a
  runner killed between the two hears the same message again (ticket
  31: marked first, it heard a later run's element as a new run's
  first, two runs spliced).
  Effect code's own calls of a function run in its process, so a
  runner's end does not run them again.
- An entity drops a repeated id only among the last 64 it applied; the
  message storage's primary keys catch the rest for as long as it keeps
  them (`retention`, an hour by default, long past any redelivery).
- What finished is collected: a call's record once its caller has the end
  or interrupts the call (or went away, once the end comes, or then if it
  had come), however a restart falls against these (a caller's word that
  a stop cut off goes again as the provider stops: ticket 29, a record
  kept for good), a creation mark once the actor is saved, processed
  messages after `retention`. Actors' records stay, and so do a
  submitted call's records, which back its receipt (as on memory and
  SQLite), and the one key of the run numbers' sequence (`~fnruns`).
- A killed runner's actors resume once its shard locks expire (five
  seconds with `shardingDefaults`).
- After a runner ends, its timers come from the cluster's poll for due
  messages (every 500 ms with `shardingDefaults`), which does not order
  two due within one poll of each other.
- A caller from Effect code polls its `ShemCall` entity; each poll waits
  up to ten seconds for news, so a waiting call holds one open request.
- A method that receives, over HTTP, streams its request's body while
  the answer streams back: a client needs a `fetch` that sends a body as
  it is made (Node's does; a browser's does not over HTTP/1.1).
- A writer waits up to five seconds for SQLite's lock, blocking its
  runner's event loop meanwhile.

## Files

| File | Contents |
| --- | --- |
| `src/shem-cluster.ts` | `provider`, `runner`, `sqliteStore`, `host` |
| `src/app.ts` | the sample application |
| `src/main.ts` | a runner of the sample application |
| `src/host-types.ts` | compile-time checks of `host` |
| `test/run.mjs` | the TestRunner suite, with each file's plan |
| `test/e2e.mjs` | the end-to-end test on three runners |
