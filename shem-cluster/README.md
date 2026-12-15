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
  with `SqlMessageStorage` and `SqlRunnerStorage` on `sqliteClient`) and
  Shem's `Store` (`sqliteStore`) in the same file. Both, and the
  collector, use one connection to the file per process, however many
  runners the process has. `node:sqlite` waits for a busy database
  synchronously, and a SQL transaction holds the write lock across fiber
  yields. So a second connection in the process that wrote while such a
  transaction was suspended stopped the thread until its 5 s busy timeout,
  then failed "database is locked". A `Store` write made while a
  transaction is open is made in it, and made again if it rolls back.
  Opening the file switches it to WAL. SQLite does not let that switch
  wait out the busy timeout while another process holds the file's
  write lock, as another runner does while switching a new file. So the
  switch is made again, for up to 5 s, rather than failing "database is
  locked" (runners started at once on a new file).
  `shardingDefaults`
  makes the cluster notice a runner gone within seconds; pass `sharding`
  to change any setting but the runner's addresses, which `runner` gives.
  The message storage keeps a message once processed (its id is how one
  sent again is dropped); each runner deletes those processed more than
  `retention` ago (default `"1 hour"`, any `Duration.Input`), with their
  replies, and never one not yet processed.
- `provider`: the `ShemProvider`, needing `Sharding`, the cluster's
  `MessageStorage` (it asks whether a call's `Run`, or a record's
  `Open`, still waits for its reply) and a `Store`. The store needs no
  atomic increment: each call numbers its own runs, in its own entity,
  one turn at a time. Over Effect's in-process `TestRunner`, which gives
  both, it runs a program in one process, as the tests do:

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

Effect's Node package is released in lockstep with `effect` (each 4.1.x
asks for `effect ^4.1.x`), so 4.1.2 is the one that matches Shem's
`effect` 4.1.2 without a second copy of Effect; 4.2.0 is out but asks for
`effect ^4.2.0`. The SQL client is Effect SQL's (`effect/sql`) on Node's
built-in `node:sqlite` (`sqliteClient`; no native module to build;
tested on Node 26), not `@effect/sql-sqlite-node`, whose client opens a
connection of its own. npm also
installs `@effect/platform-node`'s optional peer `redis`, which nothing
here uses.

## Test

```sh
npm install && npm test   # type-check and build, then the TestRunner suite
npm run properties        # the property suites
npm run e2e               # three runner processes, failover, a restart
```

`npm test` and `npm run properties` run their files side by side
through `test/run.mjs` and Shem's `test/run-file.mjs` (see
`code/README.md`), checked against `test/manifest.json`. `npm test`
first reinstalls `../shem` (`npm run reinstall`, which fails while core
is being built). A file that prints nothing past its deadline is hung:
the suite fails, and the file is killed with every process it started.
Each file that listens takes its ports from the block the runner gave
it (`test/ports.ts`, `SHEM_TEST_PORTS`); a busy port fails the file.
Each deletes the temporary folders it makes (`test/temp.ts`).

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
(30), and a receiver's runner killed right after saving the interruption
it heard, before the later run's stop is sent, still hearing one run or
interruption, the later run stopped by the runner holding the actor
next and the call's input, tombstone and run count collected (31).
`test/audit4*.ts` holds the checks of the fourth audit's findings:
a call sent 5,000 elements (more than an entity's mailbox holds), and
one run again part-way through them; a later run its caller hears as
interruption stopped; a store whose old run sequence is set back; a run
mark an earlier version left, the later run it finds stopped; a run
whose end is made but not saved when its runner stops (in process, and
`audit4-end-kill.ts` over three runner processes); no run mark left after
an actor interrupts a call; a caller stopped before its interruption is
saved (in process), and one killed with its calls waiting
(`audit4-killed.ts`); and an element that reaches a call over a minute
before its `Run` (`audit4-orphan.ts`). `test/audit5-stall.ts` holds
the fifth audit's: a caller process stopped (`SIGSTOP`) past its lease
and resumed hears interruption, its invocation interrupted too, never
run to its end, and nothing of the call kept. `test/audit6-stall.ts`
holds the sixth audit's: a caller process stopped past its lease after
its call ended (a function the test lets answer once the caller's
waiting poll has been answered, so no poll carries the end to it) hears
the end when it resumes, not interruption, and the record is collected
once it has; one killed instead leaves the record, end and all, kept
until the hold is over, then collected. Tests shorten the hold, and how
long a poll waits for news, through the provider's internal test hook
(`testing`, under `Symbol.for("shem/internal/system")`, not API):
`test/audit4-killed.ts` sets a 3 s hold, and `test/audit4.ts` a 2 s
one for its caller whose `Done` never arrives. A call in those
three-runner checks that has not ended within 45 s prints its state
(`test/ticket27-diagnose.ts`: its messages and replies, run marks, the
shard's holder, the runners' logs).

`npm run e2e` (`test/e2e.mjs`) starts three runners of the sample
application on one SQLite file in a temporary directory, drives them over
HTTP, and removes everything after. It runs through the same runner as
the other suites (the manifest's suite `e2e`), so its nine ports come
from the block the runner gives it, each checked free (`test/ports.ts`).
It checks:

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

## What a caller holds

A streaming call's caller holds at most 10,000 unread elements or
8,000,000 characters of their JSON (`shem/internal/bounds.ts`), as on
memory, SQLite and Cloudflare. A function called through this provider
(`call`) runs ahead of its caller within the bound (`runAhead`). An
actor's streaming method waits for its caller:

- the caller (its `awaitEnd`) saves how many elements it has read, and
  their characters, under `~read/<handle>` in the shared store as it
  takes each;
- an actor's entity counts what each turn answers a caller from Effect
  code. A turn that would leave a caller holding more is not applied:
  the actor is restored from a snapshot taken before it, and the message
  waits, parked in the actor's snapshot by its handle, with the later
  messages of its invocation behind it. The actor's other messages go
  on. An interruption skips the queue;
- a parked message is marked under `~roomwait/<handle>` with what the
  caller had been sent and what the turn needs. The caller, once its
  reads make room, sends the entity a persisted `Room` message (one per
  mark, by its token), and the entity tries its waiting messages again,
  in order; any message it handles tries them too;
- a caller that goes away holds nothing: its interruption skips the
  queue, and its record, marked left, saves a read mark that has room
  for anything and wakes the actor.

A caller is let go when the provider takes it as gone: at once when it
interrupts or closes its Channel, or when its runner's lease lapses
(10 s), since its call is then fenced and no read can come after it.

A runner's HTTP port (`http` in `host`) writes each answer's chunk only
once the socket has drained, and `Http.handler` takes an element from
the call only as its body is read, so an HTTP client that does not read
holds the actor back too.

`test/held-bound.ts` makes the checks `code/shem/test/held-bound.ts`
makes on memory and SQLite: a function run waiting once its caller holds
10,000 and interrupted once its caller goes away (HB-C1, HB-C2); an
actor's turn waiting at 10,000 elements while other messages go on and
applied once the caller reads, a whole turn and a single element
admitted where nothing is held, the 8,000,000-character bound, and a
caller that goes away letting the actor go at once (HB-C3 to HB-C6, each
of which timed out before). `test/held-bound-http.ts` (HB-CH1): a client
of the HTTP port that does not read holds an actor's turn back, and
lets it go on as it reads; it failed while the port wrote each chunk at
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
  once, from the first, as on memory and SQLite. Each element sent to a
  call is answered as it comes, so an entity's mailbox (4,096 messages)
  never fills, and kept in Shem's store (`~in/`), in order, until the
  call's `Run` has its reply; the `Run` is answered only once the run's
  end is handed over, so a runner that dies at any point before that,
  even with the end made and not yet saved, leaves the next run all of
  it (ticket 28 kept each element in the message storage until the run
  ended, and a call sent over 4,095 waited for ever; the fourth audit).
  An element that reaches the call before its `Run` is kept for as long
  as the message storage holds the `Run` unanswered, however late the
  `Run` comes; one that comes after the `Run` is answered (the call is
  over) is dropped. A run again need not yield the same elements, so
  each run is numbered and its receiver (an actor that called the
  function, or Effect code) hears one run only: each element once, then
  that run's end; or, when the run it was hearing is lost after it had
  an element and another has begun, interruption (ticket 27, as on
  memory, SQLite and Cloudflare). Hearing that, it stops the later run:
  it sends the call an end, from its turn's outbox, so the call's entity
  interrupts the run and keeps nothing of it once its `Run` is answered.
  A call numbers its own runs, in its own entity, one turn at a time
  (`~fnrun/`, never below the old shared sequence `~fnruns`, which is
  only read), so a run again never repeats an earlier run's number and
  the store needs no atomic increment. A receiver keeps the run it
  hears in its turn's own save (an actor) or its record (Effect code),
  one write, so a runner killed at any point hears the same message
  again, not a new run (ticket 31: a separate run mark, `~run/`, written
  first, spliced two runs; marks an earlier version left are read once,
  then removed).
  Effect code's own calls of a function run in its process, so a
  runner's end does not run them again.
- An entity drops a repeated id only among the last 64 it applied; the
  message storage's primary keys catch the rest for as long as it keeps
  them (`retention`, an hour by default, long past any redelivery).
- What finished is collected: a call's record once its caller has the end
  or interrupts the call (or its provider stopped, once the end comes,
  or then if it had come; or its process was taken as gone, below: at
  once if the call still ran, else after a hold), a function call's
  kept input, run count and tombstone once its `Run` is answered, a
  creation mark once the actor is saved, processed messages after
  `retention`. A call from Effect code opens its record with a
  persisted `Open`, which hands over the invocation and then what the
  caller sends, in order, and watches the caller's lease
  (`~owner/`): a process writes it with its first call, renews it every
  second while it has calls waiting, and removes it when it has none or
  stops. A caller whose word never reached its record (a stop that cut
  it off, or a process killed) leaves its lease unchanged, and ten
  seconds on the record counts it gone (ticket 29 kept that word in the
  caller's memory only, so a process killed left its records for good;
  the fourth audit). No runner can tell a process gone from one only
  stalled that long (a GC pause, blocking work, `SIGSTOP`, a laptop's
  sleep), so the record fences the call. A call still running is treated
  as if its caller had gone away: the invocation is interrupted and the
  record collected. A stalled caller that resumes hears interruption,
  and the invocation was interrupted, or had ended before the
  interruption reached it, as with any caller interrupted then; it never
  hears interruption of an invocation that runs on (the fifth audit: the
  record was only marked left, and the invocation ran to its end while
  its caller heard interruption, inviting a retry that ran it twice). A
  call whose end had come is not interrupted, and its record, end and
  all, is kept 15 minutes from the fence (`fenced`, saved in the record,
  so a runner's restart does not start the hold over), as long as
  Cloudflare keeps an end for a caller away: a stalled caller that
  resumes within that hears the end, as on memory and SQLite, and then
  collects the record; one that never resumes leaves it collected once
  the hold is over (the sixth audit: the record was collected at the
  fence, and a resumed caller heard interruption of an invocation that
  had completed, the hazard the fence is there to prevent). A
  process that finds its lease taken writes it no more; its other calls
  are fenced the same way once their records see it gone, and its new
  calls take a new lease. Actors' records stay, and so do a submitted call's records,
  which back its receipt (as on memory and SQLite), and the old run
  sequence's one key (`~fnruns`), if an earlier version made it.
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
