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
| a receipt's retention | a deadline by shard, swept by its holder |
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
in any order. Within one stream toward its caller the receiver puts
them back in order (decision 462, which superseded 307's drop of an
element that arrived after its end): each element carries its index in
its stream (a function call's, in its run) and each end how many
elements came before it. The actor's host, and the `ShemCall` entity
of a call from Effect code or a receipt, keep an element that arrives
above a gap until the gap is filled (a `ShemCall` stores it at its
index, the indices above the gap in its record), drop one they have
already, and hold an end, persisted, until every element it counts is
in; a poll gives elements only up to the first gap, and the end only
once it is made. An end nobody counts (an interruption the receiver
makes itself, a lost run's, decision 411, or a fence) is heard at once,
and nothing is heard after the end. A function run's sends to its
caller go through one chain; a send given up (the provider stopping,
or an interruption) abandons the rest, so no end is saved without an
element it counts, and the run's `Run`, unanswered, runs again
(`test/stream-gave-up.ts`). An actor's outbox keeps the same rule per
destination: a send given up holds the later ones in the outbox, so an
end never goes before an element it counts, and, unless the provider
stops (the next runner restores the actor and sends its outbox again),
the actor sends itself a persisted `Wake`, which sends what was held
again, in order, and is answered once it is handed over
(`test/outbox-gave-up.ts`; before, the end went on and its caller held
it until the actor was next restored, for ever if nothing came for it).
A call's record is opened by its caller before the invocation is sent,
so a `ShemCall` that finds no record has been collected and drops what
comes, however late (ticket 16: an element opened the record, and a
list of the last 64 collected calls guarded only against those). Each
actor runs one turn at a time over its own state.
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

A call triggered at a time answers its timer's reference (ticket 71),
its id the persisted message's (`t-` and a random UUID). Shem keeps its
own record of each such timer in the shared store (`~timer/<id>`),
written before the timer is handed to the cluster, since Cluster's
message storage is not read. The entity the timer reaches takes the
record out as the first copy arrives. A cancel (`cancelTimer`, `POST
.../timers/<id>/cancel`) is a persisted `CancelTimer` to the same
entity, handled one message at a time with the timer's copies: it
answers `true` only if the record is still there, marking it cancelled,
and every copy that comes after is dropped before the actor is even
restored. The record goes 15 minutes after its persisted copy arrives
(each runner sweeps once a minute). This made the protocol 2.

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
`node dist/src/main.js --sqlite cluster.db --port 34431 --http 8431`;
with `SHEM_CLUSTER_INSPECT_TOKEN` set, its inspection routes answer
behind `Http.bearer` of that token, and 403 without it).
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
  One made by another fiber than the transaction's is answered only once
  the transaction commits (or once made again, if it rolls back): from
  decision 426 it was answered at once, so an actor's reply or element
  could leave before its write was durable, and a runner killed before
  the commit lost a write its caller had already acted on. A fiber's own
  write inside its transaction is answered at once, as the fiber goes on
  with the transaction that makes it durable.
  A `Store` write waits for another process's write lock without
  blocking the event loop: each is tried with no busy timeout and again
  every 2 ms, the store's writes in order behind it, the store reading
  them meanwhile. The lock is taken in turn with other processes: a
  process waiting for it says so in a file beside the database
  (`<file>-shem-turn`), and a process that has just let the lock go
  leaves it to the waiter, for up to 50 ms, before its next write.
  SQLite gives the lock to whoever asks first once it is free, and the
  process letting it go asked first for its next queued write. In
  ticket 27 under load, a write that waited over 1 s saw 12 others take
  the lock meanwhile, two in three of them by a process taking it back
  as it let it go. A store write waited 20 s. The SQL client's
  statements wait the same way. With the 5 s busy timeout
  a write behind another runner's lock stopped the whole runner, and one
  that waited it out threw "database is locked", which a function call's
  caller heard as its answer (ticket 27 under load). Nothing that
  depends on a write leaves before it is made (an output gate, as on
  memory and SQLite): an entity's replies and sends wait for its writes,
  and every send waits for the writes its own gate made before it (its
  entity's writes and the waiting writes its turns read; the
  provider's own, `base`, for a send from outside any entity). It
  waits for no other entity's: before ticket 305 every send waited for
  every write in flight in the process, so a write of one actor held
  behind the file's lock held the sends of every actor on that runner.
  `test/output-gate.ts`'s CG-9 holds one actor's write and times
  another's call, with the mutant `gate-process-wide`
  (`test/output-gate-mutants.mjs`). An entry point
  that writes before it sends (`Actor.create` its creation mark,
  `submit` its call's records) sends only once its write is made, and
  fails, sending nothing, if the write is refused, at once or late, as
  on memory: a refusal of the provider's own write was only a defect,
  and the send went all the same. `test/output-gate.ts` checks this
  over a store that holds a chosen write (CG-5). Writes that waited
  together are made in one transaction, one commit for them all, a
  refused one refused alone: each commit's fsync held the file's write
  lock 200 to 600 ms on a loaded disk, and two in three of the store's
  writes came one after another from its queue. A write of an
  actor or call waits no longer than its runner's lease of the shard:
  once that lapses here it could no longer land safely, so it is
  refused (`Fenced`) and the entity stops; a write of no shard (the
  provider's own records) waits no longer than a lease either, the
  longest of the runners' in the process (15 s by default), and is then
  refused (`Stalled`): a process that cannot write for a lease has lost
  its shards anyway, and behind a file held for ever such a write waited
  for ever. A turn whose write is refused, at once or late, ends its
  message's handler, so the cluster delivers the message again until a
  run of it is saved, and its caller hears that run, as on memory and
  SQLite (decision 481); past `ShemProvider.RefusedTurnWait`, by default
  the runners' lease, its caller hears `Unavailable` (`StoreRefused`,
  `ran: true`) while the message is still tried, and a later message
  waits behind it (`test/output-gate.ts` CU, on memory, SQLite and
  Cluster alike). Cluster's redelivery is Effect Cluster's restart of
  the entity, after `defaultRetryPolicy`'s delay (500 ms, then 1.5
  times longer, at most 10 s). CU reads each retry's delay from the
  code that runs (`test/cu-bounds.ts`) and checks, after the fact, that
  no retry came before it; its mutants are in
  `test/output-gate-mutants.mjs`. The wait is measured from the first refusal its
  current host sees; a move to another runner starts it again. The
  store's reads show its waiting writes (`waiting(id)` says which), and
  each entity has its own gate, so a turn that reads a value another
  gate's write still waits to make waits for that write before it
  writes or sends anything, and is refused, writing nothing, if that write is
  (`test/output-gate.ts` CG-6). A lease renewal is looked at again once
  its last write is made, and one the store refuses leaves the lease's
  value as it was, so it is renewed again, not taken for lost (CG-7);
  a caller's read wakes no actor on a room mark still waiting, and a
  resume wakes no actor whose snapshot is still waiting. The same refused
  turn runs alike on memory, SQLite and Cluster (CP). The store's own
  tables, made as it starts, wait for the file as a write of no shard
  does: made at once with the busy timeout, a store started while another
  runner held the lock longer died "database is locked" before its
  first call (ticket 27 under load, 2 copies of 8;
  `test/store-busy.ts` SB-9). The message storage's collector never waits
  for the lock: a sweep begins with no busy timeout, and one that meets
  another process's lock is left to the next sweep (with the busy
  timeout, a sweep stopped the whole runner for up to 5 s).
  The SQL client's writes waiting for the process's connection are
  made the same way. A write transaction that has taken the file's
  write lock (its `BEGIN IMMEDIATE`) opens a group, and each write
  handed the connection after it while the group is open runs in a
  savepoint of its own inside the one `BEGIN IMMEDIATE ... COMMIT`, on
  the same connection, in the order asked: it sees what each earlier
  one wrote. A member that fails rolls back its own savepoint, alone.
  Every member is answered once the group commits (with the commit's
  failure, if that fails), a refusal too: a member can be refused for
  an earlier member's row (a constraint, as Effect Cluster's message
  saves meet one for a message saved before), and answered at once, the
  refusal stood though that row was lost with a group a runner died in
  before its commit. A statement waiting between its tries for another
  process's lock that is handed the connection joins the group at its
  next try. A group
  ends after 32 members, after 100 ms, or when the next work waiting is
  not a write: a plain read never runs inside it. A `Store` write made
  in a member that rolls back is made again. Effect's own
  `withTransaction` makes a nested transaction a savepoint only within
  one fiber's transaction (`makeWithTransaction`), and each fiber's
  transaction takes the connection alone (`transactionAcquirer`, a
  semaphore, in `effect/sql/SqlClient`). So eight transactions queued
  behind another process's lock took eight commits, each its own turn
  of the lock: under load a runner's connection made one write in about
  2 s, half of them its lease's.
  Effect Cluster's read of a runner's unprocessed messages is one write
  transaction, its `SELECT` and the `UPDATE` claiming what it found
  together, even when it finds nothing; each runner's read loop makes
  one every poll (500 ms), and on a busy file each waited behind the
  writes queued for the connection (the loop polled once in 5 to 15 s
  under load). The provider makes it only once a plain read, with the
  same conditions and no write, finds a message. A plain read (a
  `SELECT` outside a transaction) is lent the connection while a
  statement waits between tries for another process's lock, as a
  refresh is, never while a transaction is open on it, so it reads only
  what is committed. An empty answer misses only a message committed
  after the plain read, which the next poll finds. The read loop's reads
  (the plain read, and the transaction claiming what it found) take the
  connection ahead of the other work waiting, after urgent work: one
  read delivers every message its runner's shards hold, a write only its
  own. Behind the process's writes, a read that found messages waited
  1.4 s at the median and 12.3 s at the 90th percentile under load before
  its claim began. A runner's loop makes one read at a time, so between
  two holders of other work at most one read of each of this process's
  runners on the file goes first. Urgent work (a refresh, a heartbeat)
  waiting for another process's lock lends the connection to plain reads
  between its tries, and to nothing else. Before, it held the connection
  from every read: the loop's plain read waited 1.1 s at the median, and
  in 69% of its waits over 300 ms a lease transaction was waiting for the
  lock.
  Opening the file switches it to WAL. SQLite does not let that switch
  wait out the busy timeout while another process holds the file's
  write lock, as another runner does while switching a new file. So the
  switch is made again, for up to 5 s, rather than failing "database is
  locked" (runners started at once on a new file). Every connection
  then sets `synchronous = FULL` (decision 464) and `fullfsync = 1`
  (decision 479), so a commit is on stable storage before it is
  answered: synced, and on macOS with `F_FULLFSYNC`, which flushes the
  drive's cache too where a plain fsync does not (elsewhere the pragma
  has no effect). FULL is SQLite's default and fullfsync is off by
  default; both are set explicitly so that no build default or preload
  changes them. The flush is the price of the guarantee on macOS:
  measured on one Mac (`node:sqlite`, WAL, `synchronous = FULL`, 100
  commits), a commit took 14.2 ms with `fullfsync` and 0.05 ms without
  (34.8 ms and 0.50 ms with a rollback journal), so the SQLite-heavy
  suites' manifest times and deadlines were measured again with it.
  `test/synchronous.ts` checks that each connection reports it: the SQL
  client's, the `Store`'s, the collector's and a host's (SY1 to SY4;
  each fails when the provider sets `NORMAL`). SY5 checks a host's again
  with SQLite's default for a new connection made `NORMAL`, as a preload
  could make it, so it fails when the provider leaves the pragma out.
  `node:sqlite` has no option or environment variable for that default,
  and SQLite's is compile-time, so the test swaps in a `DatabaseSync`
  whose connections start at `NORMAL`. Each case also checks that the
  connection reports `fullfsync = 1`, which is off by default, so
  leaving it out fails every case.
  The worker starts from its source, `(sqliteWorker)()` evaluated, not
  from a file beside the code: a bundled app has none, and a worker
  that cannot start fails the store's open at once, naming it. Before,
  the console's bundle of a host exited 13 on an unsettled await, its
  open never settling (ticket 464, decision 1066, `test/worker-start.ts`).
  The connection runs with `cache_spill = off`, so a transaction's pages
  stay in memory until its commit. A statement larger than the cache
  (2 MB) spilled them to the WAL during the statement, a synchronous call
  the loop waits for: beside 16 `F_FULLFSYNC` committers a 40 MB actor
  save kept the loop waiting 60 s. A transaction's memory is about what
  it saves, and the collector deletes 1000 messages to a transaction
  (ticket 473, decision 1071, `test/no-spill.ts`).
  The file's writing connection runs in a worker thread of the process
  (`src/sqlite-worker.ts`, ticket 443), so a commit's WAL write and
  flush never stop the event loop. `node:sqlite` is synchronous, and on
  the loop each commit stopped it while the disk was busy with other
  processes' flushes: beside 16 processes committing with `F_FULLFSYNC`,
  a test's loop stopped 3.2 to 6.2 s on 1.2 s of CPU, and its runner's
  HTTP port answered nothing for over 3 s. A statement, a `BEGIN` or a
  read is still a synchronous call: the loop waits for the worker's
  answer, and in WAL mode those make no IO to speak of. It waits at
  most `CONN_WAIT` (60 s); a call not answered by then ends the
  connection: the worker is stopped, its port closed, and that call
  and every later one fail at once, naming the file and that its
  connection is gone. Kept open, each later call waited its own 60 s
  again (240 s in one saturated run), and the late answer could be
  read as the next call's (ticket 474, decision 1074,
  `test/conn-gone.ts`). The runner on such a file stops: it keeps no
  shard, and its locks, its registration and its identity are deleted
  through a fresh writing connection of its own, tried again while the
  file is busy. Another runner then takes its shards within seconds
  (578 ms in one run), though its process lives on. Kept, a live
  process's runner kept its shards while it lived, as a runner's life
  is its process's (ticket 123), and their entities were unreachable
  (ticket 478, decision 1078, `test/gone-runner.ts`). A `ROLLBACK` that
  fails (after a failed commit, in a group's commit, a write made alone
  or a store batch, or a transaction's own) discards the connection:
  its worker is stopped, dropping its transaction, and a fresh
  connection is opened on the file, with the same pragmas, in its
  place; meanwhile the file is busy to the process, as during a commit.
  A connection discarded so is not gone: its runners go on, on the
  fresh one. Swallowed, as before, the transaction stayed open: the
  next statement was answered ok inside it, never committed, and the
  next `BEGIN` was refused as nested (ticket 488, decision 1080,
  `test/rollback-failed.ts`). A failed
  commit is rolled back as its failure is answered, before anything else
  may use the connection, and its turn is let go by the commit itself,
  so a caller interrupted while its commit is made leaves no transaction
  open behind it (ticket 554, decision 1184,
  `test/interrupted-commit.ts`). A commit is
  made off the loop, and a store write is answered once its commit has
  landed, so a write never completes synchronously. While a commit of
  the process is being made, the file is busy to the process's other
  work, which waits for it as it waits for another process's lock. The
  `Store`'s reads use a read-only connection of their own on the loop:
  it sees what is committed, and the store's overlay adds the writes
  not yet committed (those waiting, those being committed, and those
  made in a transaction still open). A database in memory has no file
  and no IO, so it keeps one connection on the loop.
  With commits off the loop, work no longer runs back to back within
  one turn of the loop, and five rules keep what that had given. A
  refresh of the shard locks answers from what the refreshes before it
  confirmed: its own commit lands after its answer. Urgent work's
  commit is never held open for work handed the connection after it
  (`test/lock-ops.ts` LO7). The store's writes wait for a commit of the
  process by being told when it lands, not by retrying on a timer,
  which starved them behind the SQL client's commits. A write issued to
  go with the next one (`SOON`, a function run's mark as it takes) is
  left for the transaction of the work queued on the connection, or
  made once nothing is queued (`test/turn-one-commit.ts`). And a call
  from Effect code takes its next input element only once the one
  before has been handed to its call's entity: taken at once, an input
  that never waits ran thousands of elements ahead, and its actor's
  answers queued behind them all.
  `test/commit-off-loop.ts` holds a commit 3 s in the worker, as a busy
  disk would. Meanwhile the loop keeps ticking, a timer fires on time,
  and a host's HTTP port answers within 1 s (CO-1, CO-2). Its mutant
  makes the connection on the loop again, and both fail.
  Every writer to the file keeps the store's rule for a held lock: a
  write is tried at once and, each time it meets the lock, again 2 ms
  later with the loop running, waiting in the file's turn, until it is
  made. It never fails on busy. With commits in a worker, a runner holds
  the lock while its own process's code runs, so the tests' own writes
  to the file (a row set by hand, another process holding the lock)
  meet it as another process's would. They make them through
  `writerForTesting` and `whenFreeForTesting` (`test/writes.ts`, for
  children too), never with a busy timeout of their own: a deploys
  check's writer had failed "database is locked" beside its runner.
  CO-3 checks that such a write waits with the loop running and is made
  once the commit is, and CO-4 that one inside an open transaction is
  refused, not retried. Mutants `busy-refused`, `busy-blocks` and
  `transaction-retried` are caught.
  `shardingDefaults`
  makes the cluster notice a runner gone in about fifteen seconds (its
  shard locks expire after 15 s, refreshed each second). Pass `sharding`
  to change any setting but the runner's addresses, which `runner` gives.
  The message storage keeps a message once processed (its id is how one
  sent again is dropped); each runner deletes those processed more than
  `retention` ago (default `"1 hour"`, any `Duration.Input`), with their
  replies, and never one not yet processed. A message's age is its id's
  snowflake time; each collection takes the time it collects at as a
  parameter, so `test/ticket10.ts` runs one at a time it chooses, with no
  clock in its assertions (decision 639). A collection while the
  runner's SQL client has a transaction open on the connection is not
  made and deletes nothing: started inside it, it would roll back the
  runner's own transaction.
- Lock refreshes on a busy file. Effect Cluster gives a refresh of the
  runner's shard locks, and the check that a shard is still held before
  a reply is saved, the refresh interval (1 s) to finish, and one that
  overruns drops every shard the runner holds. A refresh is two
  statements, each waiting for another process's write lock: with eight
  three-runner tests beside busy loops and disk hogs, refreshes took
  0.9 s at the median, 7.2 s at the 90th percentile and 9.9 s at most,
  and runners dropped their shards over and over. So the SQL client's
  statements wait for the lock without blocking the event loop (with no
  busy timeout, tried again after a pause, for up to 5 s, outside a
  transaction; the `Store`'s writes wait so too, see above), and the
  runner's storage answers a refresh at once from what its last
  successful refresh confirmed, while that provably holds: from when the
  refresh's transaction began (holding the write lock) on the monotonic
  clock, the lease less 3 s (whole-second timestamps). Answered at once,
  a refresh cannot overrun the deadline Effect Cluster gives it (the
  refresh interval, 1 s) however long the event loop stalls: waited for
  half a second, it lost to that deadline whenever an fsync stalled the
  loop past it, and the overrun marked lock storage unhealthy, which
  released every shard (`test/lock-ops.ts` LO11, LO12). An acquire's
  shards are confirmed so too: confirmed from when it was asked, an
  acquire that waited behind a forced release's delete on a busy file
  took its shards and was answered nothing, and no runner held them for
  up to 55 s (LO13, LO14). The answer can only leave
  shards out, never add one. Under the time rule (below: where runners
  cannot be judged by process), a runner keeps its shards while some
  refresh succeeds within 12 s; one that cannot refresh for that long
  lets them go (a failover, spurious if it was only slow), and its
  store refuses their writes from then on. Its generation of each is
  then dead: once its storage answers again and it takes a shard back,
  the generation moves on, even though it took the last. Its heartbeat
  and registration are writes like its refreshes, so while its storage
  stays stalled it ages out of the runners (a lease after its last
  heartbeat), and the others take its shards over, though it still
  answers their health checks. A refresh and a heartbeat never wait
  behind the runner's other work on the file. They take its one
  connection next, ahead of every statement waiting for it (the message
  storage's, the other lock operations'), and wait only for what holds
  it. A statement that holds it while it waits between tries for
  another process's lock lends it to them meanwhile (never once a
  transaction is open). Work lent the connection that waits between its
  own tries gives it back once the lender's pause is over, so what a
  statement lends never keeps it past its own 5 s deadline (a release
  that lent it held the connection 31 s and 40 s under load). They
  never starve other work: once one lets the
  connection go, other work waiting takes it first, and each runner has
  at most one refresh and one heartbeat at a time. Queued behind the
  message storage's statements on a busy file, each waiting up to 5 s,
  a runner whose event loop never stopped for more than 4.5 s kept no
  heartbeat for 22 s and lost its shards. The other lock operations go
  the same
  way, each a statement of the provider's own, made in the background
  with no deadline, one at a time in the order asked: Effect Cluster
  gave each release its own second, counting the wait for the file's
  connection, and a runner handing 150 shards to a joining one on a busy
  file retried them for 80 s with none ending, while its refreshes
  queued behind them lapsed. A release is forgotten at once (no longer
  renewed, its writes refused), made with the releases asked meanwhile
  in one statement, even across acquires asked in between (split at
  each, they went one commit per acquire), and answered once made or
  after half a second; a delete that fails leaves a row nothing renews,
  free within the lease. An acquire takes no shard released since it
  was asked, releases again one released while it ran, and is answered
  with what it took within half a second, or by the next acquire if
  later, but never with a shard released after it was asked. An
  acquire's transaction also clears what the shard's last holder read
  and had not processed, so the new holder reads it again (ticket 456,
  decision 1061, provisional). Effect Cluster's own reset of those
  reads runs after the take, under a timeout of the lock interval with
  its failure ignored, and on a busy file it was lost: a call whose
  `Run` a killed runner had read went unanswered for ten minutes
  (`test/reset-missed.ts`). The
  liveness probe succeeds while a heartbeat ended within the lease less
  3 s; before the runner's first heartbeat or registration has ended, it
  succeeds until that bound has passed since the first was asked
  (ticket 423, decision 1037: it failed from the first probe). A lease
  no longer than 3 s and the interval together is refused.
- A shard's lease on one node is its runner's life (ticket 123,
  decision 819, provisional). A runner holds a shard until it releases
  it or its process ends. A slow file makes it slower, never makes it
  fail over: every lock operation is a write waiting for the file's one
  write lock, and judged by its renewals' times a runner was taken as
  gone when the file was only busy (15 s under the suite's load), and
  its shards moved again and again. Each runner records its identity
  in the file (`shem_runner`: its process id, that process's start
  time, and the machine and process-id namespace). Another runner
  judges it:
  - in the same process, alive exactly while its lease keeping is
    (two runners of one process are told apart by no lock of the
    operating system);
  - in another process of the same namespace, dead exactly when no
    process has its id, or the process with its id started at another
    time (the id reused); a stopped process (SIGSTOP, a pause) is
    alive. The start time is read (`ps`, or `/proc` on Linux) only when
    the row judged is past the lease by time: a live holder refreshing
    in time is judged with no read;
  - with no identity (a runner of an earlier version, a platform that
    cannot say) or of another namespace (two containers on one volume),
    by the time rule, as before. While any registered runner of the
    file is so, every runner of it keeps the time rule for itself too.

  An acquire takes another runner's shard only if that runner is dead,
  or cannot be judged and its lock is past the lease. The runners
  present (`getRunners`), the rows `unregister` sweeps and the runners'
  health (Effect Cluster's ping) are judged the same way, so a slow
  runner neither drops out of the assignments nor is pinged out. A
  runner that dies has its shards taken within the assignments' and
  acquire loop's intervals of its death (LL2: 1.6 s, bound 6 s), not a
  lease. Safety never rests on the judgement: fencing (below) refuses
  every write of a runner wrongly judged dead (`test/fencing.ts`, with
  the takeover forced). The limits, stated: a hung process (alive, its
  work stopped) keeps its shards until it is restarted, its callers
  hearing `Unavailable` at their mid-call bound; on macOS a start time
  has whole seconds, so a process id reused within the second its
  runner's process started is judged that runner, alive, until that
  process ends (a cost in liveness, never in safety); a runner of
  another namespace, or with no identity, falls back to the time rule.
  `test/runner-life.ts` RL1 to RL5 and `test/lease-lapse.ts` LL1 and
  LL2 check it, with the mutants `time-rule-only`, `registry-ignored`,
  `dead-ignored`, `start-time-always`, `present-by-time` and
  `timed-never-kept` (`test/store-law-mutants.mjs`).
- Fencing: one owner of an entity at a time. A runner that stalls past
  its lease (a blocked event loop, a paused process) while another runner
  takes its shards over still holds their entities in memory, and Effect
  Cluster's shard lock has no fencing token: it resumed mid-turn and saved
  over the new owner's turns (`test/fencing.ts` lost a turn so). Each
  shard has a generation and the runner that last took it (`shem_fence`,
  one row a shard). An entity's activation takes the shard's generation
  in one transaction that first finds the shard's lock this runner's
  (moving it on if another runner took the last, or this runner's
  generation lapsed or was released since), and every write it
  makes to Shem's store is a compare-and-set on that generation; a take
  that fails fails the activation, never running it unfenced. The
  runner keeps the generation it took while it holds the shard: later
  activations there take it with no write, until its lease lapses here,
  the shard is released, its lock is found another's, or it is
  confirmed again only after its last confirmation lapsed (another
  runner may have taken it meanwhile); the next take then makes the
  transaction again. Each take was a write, made in Effect Cluster's
  message read loop as it built the entity, and on a busy file the loop
  polled once in 5 to 15 s. An acquire takes the generation of each
  shard it takes in its own transaction, which commits anyway, so the
  first activation there writes nothing either (each take was a commit
  of its own, 290 ms holding the file's write lock under load). A stale
  runner's write is refused and throws `Fenced`, which ends its turn
  before it sends anything (a turn's sends go once its snapshot is
  saved) and has Effect Cluster restart the entity, dropping its
  memory; rebuilt, it finds the lock another's and writes nothing.
  Effect Cluster fences the turn's reply itself: it confirms the shard's
  lock in storage before saving a persisted reply, and a runner that
  lost it leaves the message to the owner.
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
  actors and functions through any runner with the whole client API; an
  `Idempotency-Key` header not empty makes the call one per (actor,
  method, key) within the callee's window, as on every provider: each
  actor keeps the calls it ended in its table of calls by key, in its
  snapshot, bounded by `ShemProvider.CallTableBounds` (decisions 714,
  780 and 801: `test/same-key.ts`, CSK1 to CSK10, the watermark among
  them; its mutants `test/same-key-mutants.mjs`).

A function call with a key you give is one call per key too (decision
868, provisional, ticket 118 F2): each shard of a function's table,
one per (function, calling scope), is an entity of its own,
`ShemFnTable`, whose state is the store record `~fntable/<shard>`. A
call claims its key there first: a new key is marked running at the
call's `ShemFn` entity (an unsafe function's start recorded with it)
and runs; a key running elsewhere attaches to that run (`Attach`,
`Detach` and `Heard`), which sends the newcomer what it has emitted,
then the rest and its end; a kept key is answered from the table. A
run's end is recorded (`Ended`) before it is sent; a refused record
makes every caller hear `Unconfirmed`. A run every caller left records
nothing. `test/function-table.ts`, CFT1 to CFT12 (CFT8, a run again
sending under a count refused, is RC1), and its mutants
`test/function-table-mutants.mjs` (the installed core's
`executeCall` report among them). A run's own call one per key with its
own key, directly or through `ShemProvider.remote`, ends `CallCycle` as
on memory (ticket 283): `test/self-attach.ts`, SA-CL1 and SA-CL2, with
core's four edits in `test/self-attach-mutants.mjs`. A run one per key
runs with its host's services, never its caller's, registered or not
(ticket 297): `test/kept-services.ts`, KS-CL1, with mutants
`caller-context-restored` and `host-actors-dropped` (core's edits, in the
installed core) and `registered-without-host` in
`test/kept-services-mutants.mjs`. Its kept run also calls an actor
hosted beside it.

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

Deploy new code by replacing runners one at a time (ticket 13, decision
409; the guide's Deploys): an actor moves with its shard to a runner of the
new code, its state, open invocations and streams going on there. Your code
may differ between runners while they roll; Shem's may not. The store
holds one record, `~protocol`, with a mark for each live runner under an
id of its own. Each mark holds the Shem Cluster protocol the runner
speaks (`PROTOCOL`) and a count the runner moves on every second. Every
change to the record is the store's atomic compare and set
(`Store.swap`), made on the record as it was read, and made again from a
fresh read if another runner changed it first.

- A runner joins only a record with no live mark of another protocol,
  in one swap. Of two runners of different protocols started at once,
  the second swap fails, and that runner reads the first one's mark and
  refuses to start: its Layer dies with `ProtocolMismatch`, whose message
  names both versions and the fix (stop every runner, then start the new
  version) (C9).
- A mark is live while its count moves, as the reader sees it by its own
  monotonic clock, so no clock is compared across machines. A mark of
  another protocol that is seen to move is refused at once (C7). One not
  yet seen to move is watched until it moves, or until it has not moved
  for a lease (10 s). Its runner then counts as gone, and the swap that
  joins removes the mark (C12). Each renewal also removes the marks it
  has seen unmoved for a lease.
- A runner that stops removes only its own mark, so a sibling still
  running keeps another protocol out (C10).
- A runner whose mark was removed (it stalled past a lease and was taken
  as gone) finds this at its next renewal. If no other protocol is in
  the record, it joins again. If another protocol's runner has started
  since, it stops sending and writing, and says so (C12).
- A store without `swap` cannot hold the record atomically, so the
  runner does not start, and says why (C11). The memory and SQLite stores
  of Shem and of this provider have it.
- A swap the store refuses three times, 200 ms apart, keeps the runner
  from starting, since a runner of another version could not see it, and
  its Layer dies saying so (C8). A renewal refused later is reported and
  tried again at the next.

A new Shem Cluster protocol is a boundary (decision 570; protocol 3 is
the first to carry it; protocol 4 adds the input bound's records and
messages, decision 797; protocol 5 the callee's table, decision 804;
protocol 6 a function call's scope and first send, decision 815;
protocol 7 a function's table of calls by key, its `ShemFnTable` entity
and `ShemFn`'s `Attach`, `Detach` and `Heard`, decision 868),
and work in flight across it may be lost, by
name:

- Every persisted message carries the protocol it was sent at (`p`).
  Its receiver drops one of another protocol, or one with none (sent
  before protocol 3), unread, with a warning naming the entity, the
  message and both protocols. If the message carries a call someone
  waits for, that caller ends `Unavailable` with the reason
  `ProtocolRefused` (PB5). The outer shapes of the persisted messages
  are frozen, so Effect Cluster, which drops a message whose outer shape
  does not decode without a word, never meets one of Shem's own (PB1).
- The first runner of a new protocol, once the guard has joined beside
  no live runner of another, drops the working records the earlier
  protocol left (a call's head, elements and read marks, a timer's
  record, a function call's input and run count, leases), each named,
  then a line of their counts by kind, and records the protocol that
  wrote the store (`~protocol-records`). A runner that dies halfway
  leaves that record unmoved, and the next one finishes (PB2, PB3).
- An actor's snapshot and its creation mark are its state, not work in
  flight, and are kept: a snapshot of the current format loads after
  the boundary (PB2). One of another format (`v`) is not read: the actor
  refuses each call, `Unavailable` `ProtocolRefused`, naming both
  formats, and the snapshot is left as it is (PB4).

Protocol 5 (ticket 118, decision 804) marks an invoke that is one per
key with its scope and first send, and keeps an actor's ended calls by
key in its snapshot's table. A snapshot of an earlier protocol loads, but the
calls it kept by key (its `kept`) are not read: a key given before the
upgrade runs again after it, and nothing yet names that loss (ticket
161).

To lose nothing, let work drain before upgrading Shem.
`test/protocol-boundary.ts` checks each (PB1 to PB5).

`test/deploys.ts` checks
deploys of each kind with work in flight, and the protocol guard;
`test/deploys-rolling.ts` runs a runner of the old code
(`test/deploys-runner.ts`) beside one of the new, kills the old one,
and checks every actor's state, open invocations and streams (one streamed
to Effect code, opened by its caller) after its shards move (on a
failure it prints when the old runner was killed, when the new one held
every shard, and when each stream ended); and
`test/properties-deploys.ts` runs the deploy property's every case.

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
Before the suite, `npm test` checks that each copy of Shem's test code
that has to stay in step is still Shem's byte for byte
(`test/copies-in-step.mjs`, with a control and its mutants): today the
unhappy-path table, `test/unhappy-table.ts`, which is Shem's
`test/properties/unhappy-table.ts`.

`test/console-runner.ts` is not in the manifest. It is a throwaway
server for the console's tests (code/shem-console, ticket 221). It
runs one runner on a SQLite file in its own temporary folder, takes its
ports from `test/ports.ts`, and serves the client API on HTTP. The
inspection routes sit behind the bearer token in `CONSOLE_TOKEN`. It
makes `CONSOLE_COUNTERS` counters (3 by default), then prints
`ready {"url", "types", "keys"}`. The console's fixture
(`test/fixture/cluster.ts` there) bundles it, starts it tethered to
the test that owns it, and stops it with its process tree. Cluster
serves no events stream, so the console's Events screen polls this
server.

`npm test` runs the Effect Cluster checks that ran in Shem's core suite
before the provider moved here, under the same names (`test/providers.ts`,
`test/cluster-parity.ts` and the Cluster halves of `test/adversarial*.ts`;
the memory halves stayed in core), and `test/limits.ts`, for the limits
lifted: elements reach an Effect caller as they are yielded, a receipt
outlives the provider that took it, and a receiving function gets its
elements through its own entity. `test/ticket<N>.ts` holds the checks of
tickets fixed here (`code/shem-tickets`): the whole client API through a
runner's HTTP port (5), sends a store without ids would have left (6), a
receipt never submitted (7), finished work collected (10), a receipt's
record deleted after its retention and `ReceiptNotFound` after (32), a receipt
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
whose end is made but not saved when its runner stops (in process, and
`audit4-end-kill.ts` over three runner processes); no run mark left after
an actor interrupts a call; a caller stopped before its interruption is
saved (in process), and one killed with its calls waiting
(`audit4-killed.ts`); and an element that reaches a call over a minute
before its `Run` (`audit4-orphan.ts`). `test/audit5-stall.ts` holds
the fifth audit's: a caller process stopped (`SIGSTOP`) past its lease
and resumed hears interruption, its invocation interrupted too, never
run to its end, and nothing of the call kept; the caller is stopped
only outside the file's write lock (probed from the test's own
connection; `A5_FORCE_HOLD=1` makes the caller hold it, and the probe
retry). `test/frozen-writer.ts` FW1 checks the limit that probe keeps
out (Limits, below). `test/audit6-stall.ts`
holds the sixth audit's: a caller process stopped past its lease
(outside the file's write lock too, `test/stop-outside-lock.ts`) after
its call ended (a function the test lets answer once the caller,
held from polling, has had every poll it sent answered, by number, so
no poll carries the end to it; ticket 185: a sampled count of waiting
polls read zero while one was on its way, and
`test/audit6-stall-mutants.mjs` miscounts the polls sent) hears
the end when it resumes, not interruption, and the record is collected
once it has; one killed instead leaves the record, end and all, kept
until the hold is over, then collected. Tests shorten the hold, and how
long a poll waits for news, through the provider's internal test hook
(`testing`, under `Symbol.for("shem/internal/system")`, not API):
`test/audit4-killed.ts` sets a 3 s hold, and `test/audit4.ts` a 2 s
one for its caller whose `Done` never arrives. A call in those
three-runner checks that has not ended within its deadline prints its
state (`test/ticket27-diagnose.ts`: its messages and replies, run
marks, the shard's holder, the runners' logs).

In ticket 27's check every runner also logs each write naming a
run's element as it is answered (`test/ticket27-answers.ts`, from the
provider's test hooks `answered` and `stored`). That covers the SQL
client's statements, with how each ran (alone, in a transaction, as a
group commit's member) and its transaction's end, and the forwarders'
snapshot writes. Once the killed runner is dead, every snapshot write
it promised durable must be in the file: its last promised value, or
one written after it. A call that heard a gap lists, for each element
it missed, every write naming it, with its path, its answer, its time
from the kill and whether its row is in the file. Mutants show both:
a snapshot answered before it is made fails the first check, and a
message answered but never saved is named in the gap's list.

Those checks (ticket 27, its end, 28, 30, 31 and audit 4's end kill)
print two results each. Safety, over everything heard, is checked
whatever the run did, even when a gate is missed or the run is cut
off: every answer one run's elements, each once, in order, and a
result only that run's. A call heard through an actor that forwards
the function's stream is judged the same way since decision 462
(`forwardedSafety`, in `test/forwarded-safety.ts`; tickets 27, 30 and
31): its elements one run's, never two, that run's first ones, each
once, in order, with no gap, and a result only after all of them. A
result with elements missing fails, and the check says why each is
missing from the file (its message to the forwarder never saved, never
processed, or processed and not forwarded, by the reply ids, which are
time-ordered snowflakes). A call that did not end with its run's
result need not be complete. `test/forwarded-order.ts` holds the
forwarder's delivery of element 2 at the transport and sends it after
element 3, then after the run's end: the forwarder puts them back in
order, its caller hears 1 to 6 and the result, and both checks keep
both (before 462, the element sent after the end was dropped). A
third case holds the forwarder's send of element 2 toward its caller
and sends it after the end's: the caller's record holds the end until
element 2 comes, and its caller hears 1 to 6 and the result. Under
load a runner killed after saving that send's message, before the
call's runner heard of it, left it to that runner's next read of its
storage, and the end, sent again by the forwarder's next runner, came
first: on main, which drops an element its end overtook, this case
fails the contract's check as ticket 27's load round did (element 2
processed by the forwarder before its run's end, and not heard), and
with the record's hold of the end taken out it fails too. The
contract's check refuses an element delivered again under a new index
(its end counting it), which its caller hears twice, and another run's
element spliced in; a weakened check that ignores duplicates keeps the
first, so that control is what the check catches. An element toward
its caller without its index is a defect, logged and not stored.
Under load, lease lapses made Effect Cluster deliver elements so: in
one round 2 of 8 copies had elements processed after their run's end.

Liveness (a first element, every call's end, the shards shared, runs
settled) is gated by bounds derived from the
run's own storage (`test/gates.ts`). The probe is two child
processes, so what it does never depends on where a sample fell
(ticket 603, decision 1410). The sampler asks for the test's file's
write lock once in each 200 ms slot of the run, at a time uniform over
the slot (stratified sampling), on a clock of its own. It asks with no
busy timeout and lets the lock go at once, a rollback with nothing
written: a pure ask, which changes nothing it measures. So the
fraction of samples finding the lock held is an unbiased estimate of
its occupancy over the probe's slots, whatever the holders' rhythm,
with a variance at most simple random sampling's. The committer makes
the probe's own commits, which measure a commit's wait, on a schedule
of its own: one at a time uniform in each of its slots. The occupancy
is every holder's, the probe's own commits included: a runner's commit
waits on the probe's holds as on any writer's, so ρ means them too,
and the sampler finds them held where they are, as it finds the
others'. By order, with the probe's commits held 60 ms, as disk load
holds them (GD11), z was −0.0, +0.4, −0.9, +0.4, +1.7 and −0.0.

Before ticket 603 one process committed on the sample that found the
lock free. Its hold after that sample, in the rest of the sample's
slot, was where none of that slot's samples could fall, and ρ read
0.04 to 0.09 low by order (z −1.6 to −4.3). Counting that hold as held
(`r`, ticket 596, decision 1408) over-corrected, about +0.013 by order
and +0.04 under disk load: a writer moved by the probe's hold was
counted where it would have been and where it was. The one process
also had to treat a sample due during its own commit, or while it was
asking, as a case of its own. A gate reads ρ over the whole run so
far, since a step of a few seconds has too few samples. A sample whose
state at its time is not known is not counted; the probe says how
many.

- Each sample's timer is set early, by a margin taken from the
  timers' measured lateness (the 0.9 quantile of the last 100
  firings, `1 − PROBE_SHARE`, plus 1 ms, at least 3 ms), and the
  probe waits out the rest on the clock, spinning at most the share of
  its slot. So at most a tenth of the samples come late, as the spin
  takes at most a tenth of a core. The latest lateness, as before,
  let one pause set the margin for the next 100 firings: the floor
  rose with it, and the slots, so the pause stayed among the last 100
  for about 100 s, and the cap, then a quarter of a slot, rose with
  the slots. On an idle machine one 373 ms pause held the spin at
  250 ms of each 1 s slot, 25% of a core, and gave no verdict (ticket
  608, decision 1414). A timer set for the
  time itself fired 1.2 ms late at the median, and the system fires
  timers due close together at once. So on a file held from another
  process's timers, asks bunched at that process's wakeups, and ρ read
  high in GD6. A sample whose timer still fired after its time is not
  counted. Such samples are not like the others: with 63% of them
  dropped, GD6 read ρ low. Hence a margin that follows the lateness,
  rather than a fixed 3 ms.

A probe can have too few samples to place the bound. The per-commit
bound, `min(E, W_MAX)`, is taken at both ends of ρ's 2σ band. If the
band is wider than twice its low end, and than 100 ms (about a free
machine's own scatter), the probe is too sparse. At ρ 0.93, 20 s of
samples put the bound anywhere from 1.6 to 10 s a commit, while 4
minutes (about 1,200 samples) hold it within a factor of 2.

While the probe is too sparse, each gate is read at its ceiling,
`base + (k + hops) × W_MAX`, with no estimate to narrow it (`gateOf`,
ticket 593, decision 1404). A run that finishes every step within those
gates passes, as "liveness by its own progress", with the band; one cut
off at a gate fails (GD7). A sparse run is never a silently wide gate
and never a no-verdict. The ceiling has a cost: early in a run, or
under load, when the probe has not yet placed the bound, a slow step
that finishes within its ceiling passes, where a known estimate would
have failed it. A step that hangs still fails, at its ceiling. Before
ticket 593 a sparse run gave no verdict and failed, and ticket27-end
failed that way alone at ρ 0.88. Load pushes ρ towards 1, which needs
more samples. Before ticket 603 load also raised the probe's shortest
slot, its own holds over its share, so a loaded run could stay sparse
however long it ran. Before ticket 608 one pause of the sampler's
could set it for the rest of the run, as above.

A check that reads a gate as its control waits for the probe's samples
to give a verdict first, judged by their arrival, not by a window
(`untilDense`): it waits while samples keep coming, and gives up only
when none has come for one slot and the lease. Then it fails with "no
verdict: probe starved" and the count (GD4, and `gates-hang.ts`'s
control).

So a probe too sparse for a verdict densifies as it runs (ticket
313). Once a slot it halves its slot while too sparse, and doubles it
back, up to 200 ms, once it is not. It samples until its estimate is
tight enough to judge the bound, rather than a fixed count, the run's
hang deadline its only outer limit. Each sample weighs its slot's
length, so ρ stays unbiased over slots of unequal length, its band
taken over the effective number of samples, `(Σw)² / Σw²`. A run
still sparse at its end is judged by its own progress, as above.

The probe's own cost is measured as it runs and bounded, so the probe
cannot move what it measures by more than `PROBE_SHARE`, a tenth (a
tenth of the factor of 2 the verdict needs). The sampler spins its
last `EARLY` ms to each sample's time, a share `EARLY / s` of a core
at slots of `s`, so `s ≥ EARLY / PROBE_SHARE`; it says its spin, and
the verdict says its share of a core. Its ask holds the lock
for a rollback of nothing. The committer's commits, one in each of its
slots of `F`, hold the lock `H / F` of the time, `H` its own hold,
which raises a commit's expected wait by `H / (F (1 − ρ))`. So
`F ≥ H / (PROBE_SHARE (1 − ρ))` (with `1 − ρ` at least 0.05), and at
least the sampler's slot; it starts at 200 ms, until its hold is
measured. Before ticket 603 the commits were the samples', so the
probe's own hold set the samples' shortest slot too: under CPU load
its holds of about 100 ms held it at 1 s, and GD8 gave no verdict.
The liveness verdict says the probe's own share of the lock's time,
what it moved E by, and its shortest slot, so a run where the probe
weighed on the file says so. GD8 shows it on a file held 80% of the
time, where its 1 s slots would need about 145 s. Its window is derived
from the effective number of samples, `(Σw)² / Σw²`: the samples
taken before it densifies weigh up to `200 / floor` times one at its
floor, and ρ is read at the top of its 2σ band. GD1 to GD7 keep fixed
slots, to check the estimator itself. `test/gates-derive-mutants.mjs`
holds a probe that never densifies and one that stops sampling 3 s
in: each gives no verdict and fails GD8.
Each of the committer's commits writes one row, at `synchronous =
FULL` as the runners do, asking for the write lock with no busy
timeout and again every 2 ms. It says it is waiting, as the provider's
writes do, so it gets its turn. A sample that finds the lock held
counts as held, and the fraction held is the lock's occupancy ρ. The
file's commits, by every process, are counted from its
write-ahead log, X a second. The lock's service time is the time it is
held per commit, `h = ρ / X`, and `C = 1 / h` the file's capacity in
commits a second. A commit's expected wait is
`E = max(h / (1 − ρ), M) + Q`: one server's queue wait at occupancy ρ,
or M, the probe's commits' mean wait, if longer, after Q, the runners' writes'
mean wait for their process's connection, which each runner accounts
for (`accountLoops`): the probe, a process of its own, never waits
behind a runner's queue. The runners also account for each read of
their message read loops in a file beside the test's (`accountLoops`).
A message handed to a runner through its read loop waits for the
loop's next read to begin, and for that read, which claims it, to end.
That is the iteration `I`:
the mean wait from a moment at random to the next read's start
(`Σc² / 2Σc` over the gaps c between one loop's reads), plus the mean
read that found messages. Under load such a read took 4.3 s at the
median: it waits for the connection behind the process's other writes,
then for the lock, as no single commit does. Each gate is

```text
gate = base + k × min(max(E, in flight), W_MAX) + hops × min(I, W_MAX)
```

where `base` is the bound on a free machine (10 s to every call's
first element, 55 s to a call's end: its run, the 15 s lease and a run
again take about 25 s; 90 s to the shards shared; 30 s to settle),
a probe in flight counts for its time so far, `k` is how many
commits the step waits on one after another, and `hops` how many
messages it waits on, each delivered through its receiver's read loop.
Both are counted from the traced path of an actor's method forwarding a
function's elements (each message saved by its sender and claimed by
its receiver's read loop, each turn's store write: `FIRST_PATH`, whose
claims are its hops): 8 commits and 4 hops to a first element; 19 and
9 to a call's end through a runner's death (two first elements, the
acquire, the call claimed again, its end and its reply); 6 commits to
the shards shared; 4 to settle; 29 and 9 for the whole run (`GD4`). On
a free machine E is a few milliseconds, and I about half the 500 ms
poll. `W_MAX` is the slowest storage
accepted, the 15 s lease (decision 430: a commit slower than that
loses a runner's shards whatever the code does), so each gate has a
ceiling,
`base + (k + hops) × W_MAX`. A step that misses its gate is a liveness failure,
printed with ρ, h, C, E and I. Once E reaches the lease the storage is
saturated: more is asked of the file than it can commit, and the run
fails its liveness saying "storage saturated", even if every step met
its gate. Before (decision 445), the per-commit bound was the worst
probe latency seen: SQLite's busy handler is not fair, and on a file
whose lock was held 98% of the time one probe waited 85 s, so every
gate stood at its ceiling and the run read as a hang
(`test/gates-derive.ts` GD1 to GD3). Decision 446 found three more
faults. The probe's own one-row hold stood for the service time, and
under load it was a third of the runners' (135 to 208 ms against 412).
Its asks, timed from its own commits, fell in step with another
process's holds. Its pause, doubling to 50 ms, missed the gaps. And
k = 5 had missed every claim and two store writes on the path.
GD2 checks the probe against the occupancy the file actually had,
timed by the other process and the probe themselves:
`|ρ − held| ≤ 4 √(held (1 − held) / n)` over about 240 samples (50 ms
slots for 12 s), which fails a correct probe at most about once in
16,000 runs. A probe reading ρ halved or doubled fails it. Its fixed
band before, 0.25 < ρ < 0.55, failed 2 runs of 5 with a correct
probe. About 40 samples cannot hold ρ to ±0.15 reliably, and the test
never measured the occupancy it compared against. GD6 holds the file
for the middle half of each of the probe's slots, timed from the
probe's own slot clock, and checks ρ the same way. A sampler at a fixed
time in each slot reads 0.99 there on a file held half the time, and
fails. GD2's bound, E, is checked against what the holder's account
implies: E at the top of the held fraction's 4σ band, from the file's
time per commit. A fixed 1 s failed a correct probe under disk load,
E 1.3 to 1.9 s at ρ 0.86. GD12 is GD8 with the sampler's thread
stopped once for 400 ms, by order, as a pause under load stops it: it
must still densify and give a verdict, its spin within its share
(`margin-max`, the latest lateness as the margin, fails it with no
verdict, its floors at 1000 ms and its spin 24% of a core).
GD8 reads the probe's verdict once each time round its loop and judges
that reading: a verdict at the band's edge can be gone the next
instant, since `derive` reads the commits' rate over the time elapsed
and the commit in flight. Read again after the loop, one such verdict
at 7.3 s was judged a deadline reached, which is never under 10 s
(ticket 612). GD13 is GD8 with its gauge losing the verdict as soon as
it is given, by order: it must be judged on the verdict it gave
(`verdict-reread`, the second read put back, fails it with no
verdict).
GD8 fails a probe that stops sampling as soon as its slots show it:
they are at most 1 s and each sample falls anywhere in its slot, so a
sampling probe fires, counted or late, at least every two slots plus
its margin (under its share of a slot) and the 100 ms it is read at.
Judged only at the deadline by what its floors allowed, a stopped probe
was a no-verdict whenever its floors were high, and `stops-early` went
uncaught at floors of 81 ms (ticket 620). GD14 runs GD8's body with the
sampler stopped after its 10th firing and its own commits held 8 ms,
floors about 80 ms, and asks that it be judged as stopped
(`quiet-ignored` fails it). `stops-early` stops the probe at its first
steer that finds it sparse, by order: stopped 3 s in instead, GD13's
probe once had its verdict first, at 2.7 s, and GD13 passed (ticket
621's follow-up).
The committer keeps to its slot as it is now: a slot in progress that
ends later than its start plus the new slot, or now if that is later,
is cut there, and the next begins then. Its slot is its own hold over
its share over 1 − ρ, and ρ read near 1 from the first few samples
set slots of 9 to 95 s; a slot kept for its whole length from its
start gave GD11's committer 2 commits in
20 s (ticket 621). GD15 holds the file for the probe's first 1.5 s,
which sets the slot to about 13 s, and asks that over the last 10 s the
committer began at least ⌊10 s / F⌋ − 1 commits at its longest slot
then, F (`slot-kept` fails it), and at most ⌈10 s / f⌉ + 1 at its
shortest, f. The slots stay a partition of the time: a slot cut short
is ended, and a commit not yet come in it is drawn again uniform over
what is left of it. Begun again from now instead, as ticket 621 first
did, a slot whose commit had come gave a second at once, 16 and 17
commits in 10 s at slots of 1.4 s (`slot-restarted` fails it,
decision 1427).
GD11 is GD2's file with the probe's own
commits held 60 ms each, by order, and 20 s of 25 ms slots: ρ is the
held fraction, the other's and the probe's own (at least 0.02 of the
window), within 4σ. Made on the samples, as before ticket 603, those
holds put ρ about 6σ low there (`sample-commits` in
`test/gates-derive-mutants.mjs` makes a sample that finds the lock
free commit and hold it 20 ms, and GD11 fails). GD6 also checks that
the probe's commits are not placed by its samples: the share begun
within 1 ms after a sample is what chance gives, 1 ms of each slot,
within 4σ, with a control of commits begun at their samples. GD8's
holder proves its setup before the probe starts: 10 holds said and a
duty of 0.7 to 0.9. A setup not met is a harness error by name, no
verdict, not GD8 failing. Under load GD8 once judged a file its holder
had not yet held (0 holds said at 2 s).
GD3 holds a file 100 ms in every 110 and checks that each of the
probe's commits takes the lock in the first gap its asks cannot miss:
one still open 2 ms, plus the lateness its retry timers were measured
to fire with, plus an ask's own time, after it began asking. The bound
is the gaps and lag measured in the same run; a fixed 500 ms failed a
correct probe under test-all's load. A probe pausing 50 ms between
asks, or asking in SQLite's busy handler, misses such gaps and fails.
GD3 runs until 10 commits are judged, by progress, not for a fixed
10 s: the committer's slot keeps its holds within its share, about
1 s on that file, so 10 s gave 6 to 46 commits.
`test/gates-hang.ts` freezes the
file (another process keeps its write lock) and checks that a gated
step and a gated wait both fail at their 16 s ceiling; with no cap
they never did. Its control reads the gate on the free file once the
probe has completed a commit and has none in flight (ticket 183: read
after a fixed 1 s sleep, it counted the probe child's start as storage
latency under load; `test/gates-hang-mutants.mjs` leaves the probe's
commits unheard). The checks start their calls once
every shard is held by its assigned runner, read from the file's lock
rows (`test/shards.ts`), not after a fixed wait: under
load the child runners had not started within 6 s, and every call ran
on the test's own runner. A child runner whose start fails says why
and exits 70 (`test/child-runner.ts`; `Effect.runFork` alone ended it
exit 0, silent), and the control names each runner holding no shards:
`failed: <cause>`, `not registered`, or `registered` with its
heartbeat's age (ticket 325, `test/ticket325.ts`; a start that waits
past the busy bound for the write lock fails, as every statement
does, decision 1035).
Those checks start their calls once every shard is held by the runner
Effect Cluster's assignment gives it (its hash ring of the runners), so
no shard moves before the kill. `test/shard-move.ts` moves shards
mid-call on purpose: a third runner joins while 32 streaming calls run
(ticket 27's application, its runs slowed to 15 s), and each call is
still heard as one run, each element once, then its end, or as
interruption (the actor's call whose shard moved, its run stopped with
it), never two runs spliced.
`test/fencing.ts` (with `test/fencing-app.ts` and
`test/fencing-runner.ts`) forces split brain: a child runner stalls its
event loop in a ledger's turn, past a 6 s lease, while the test's runner
takes the ledger's shard, applies the turn again and a later one; the
stall ends only when the test opens its gate, once it has seen the later
turn applied (ticket 186: a stall of 20 s, sized from a round of
arithmetic timed at load, ran 9.9 s under a full suite and raced the
takeover; `test/fencing-mutants.mjs` ends the stall without its gate).
Before fencing the stalled runner's save landed over the newer one (the
ledger lost `b1`); now it is refused (`fenced: ...` in its log) and the
ledger holds each tag once. `test/lease-lapse.ts` holds back every
storage write of a child runner (refresh, heartbeat, registration,
acquire, release), on the default leases, while a ledger on its shard
is sent a stamp every 250 ms, each in the ledger once. In LL1 they are
held back 20 s, past the lease, and let through: the runner, alive,
keeps the ledger's shard throughout and after, says no lapse, and the
shard's generation is unmoved. In LL2 they are held back for good and
the runner is killed 5 s later: the other runner's acquire commits the
shard within 6 s of the death (the bound's terms, and the timers and
statement times it assumes, are written beside it), and nothing the
dead runner applied after its death is in the ledger. The test watches
without reading the file, since the runner it times shares its event
loop: the other runner's takes come from the provider's test hook
(`acquired`), the child's releases from its own lock operations on its
output. `test/self-retake.ts` (SR1, ticket 86) keeps a call going on
while its runner loses its shard and takes it back. A runner with no
identity registered beside it makes it keep the time rule (RL4). Its
actor holds a turn back while the client reads nothing (HB-CH1's
setup), and the runner's lock operations are held back until its lock
has lapsed and it has let the shard go. Once it takes the shard back,
the turn is applied once and the client hears every element once, in
order. Its mutant `parked-forgotten` restores the actor without the
turn it kept waiting, and the call stops (`test/self-retake-mutants.mjs`).
`test/lock-ops.ts` checks the lock operations on a file
another process holds: a late acquire answered by the next, the fencing
generation moved on after it as after one in time (LO1); a shard
released while its acquire is in flight ends released (LO2); a release
whose delete fails frees the shard within the lease (LO3); the probe
(LO4); on a free file, each operation made again each time (LO5); and
five releases asked around an acquire in flight made in one delete, two
before they were joined across it (LO6). On a free file with 8 s of
other transactions queued for the connection, each holding it 1 s, a
shard refreshed each second stays held and the probe answers (LO7);
queued behind them, the probe failed at the first refresh. The
connection is lent to urgent work while a transaction's `BEGIN` waits
between tries, never once the transaction is open (LO8). Beside urgent
transactions queued without end, every other statement takes the
connection after at most one of them (LO9). A statement interrupted
between its tries (a timeout) lends the connection no more, and lets
it go only once urgent work lent it has given it back: no urgent work
runs inside a transaction opened after it, and no other work takes the
connection while urgent work still uses it (LO10; interrupted in its
pause, it left the connection lendable, and urgent work ran inside the
next holder's transaction). An activation on a shard its runner still
holds takes the generation with no write: ten takes answer at once
with the file held (LO15). A shard that moved to another runner and
back is taken under a new generation, after the other's, and a write
under the old one is refused (LO16); no take answers from the cache
once the shard was released or its lease lapsed (LO17). A statement
that lends the connection late in its wait gives up at its own
deadline, 5 s from its start: the urgent transaction lent it gives it
back between its own tries (LO18; it kept it to its own deadline, and
the lender waited 7.5 s). An empty message read answers at once while
a write waits for another process's lock; the plain read lent the
connection sees nothing of that write, never runs inside a transaction
open on the connection, and the store still reads its own waiting
writes (LO19; it waited behind the write). `test/pre-read.ts` checks
the plain read against Effect Cluster's own read over every class of
table state (processed or not, last read never, long ago or just now,
on a shard asked for or not, each kind of reply, delivered at no time,
before, at or after now; one, two and three messages, some sharing a
request): it finds a message exactly when Effect Cluster's read does
(PR1), and the storage made with it answers the same (PR2). Its tables
are in memory, behind the client's one connection, so no disk's syncs
bound it (PR3; ticket 150: on a file it ran past its deadline while the
suite loaded the disk; `test/pre-read-mutants.mjs`, in `npm test`,
puts them on a file and PR3 catches it). On a file, as the provider
runs it (WAL, synced commits), both reads see the rows another
connection committed, as another process's would be, and agree, over
21 states, each one transaction (PR4; the mutant `file-stale-state`
asks the storage after no rows were committed and PR4 catches it). PR4
says each step as it makes it, each a commit or a read, with its time,
so its silence is one commit's stall, not its 21 states' length on a
slow disk (ticket 167, decision 1097). The
file store itself, its WAL, syncs, lock and turn, is checked by
`sqlite-one-writer`, `synchronous`, `lock-ops`, `lock-turn`,
`store-busy` and `group-commit`. After an
acquire, the first take of each shard it took answers with the file
held, the generation moved on after another runner's and again after a
release (LO20). A message read that finds a message claims it ahead of
six writes queued on the connection, each waiting for another
process's lock: its claim commits after the one write holding the
connection, before the other five (LO21; it waited behind all six).
Urgent work waiting for another process's lock lends the connection to
an empty message read, which answers at once, but not to a write, which
lands after the urgent work (LO22; the read waited 1.3 s).
`test/release-flood.ts` has a runner holding all 300 shards hand half
to a joining runner while each of its releases costs 1.5 s more: held
as assigned in about 5 s, below the 12 s bound, its releases in 2 or 3
commits; made one by one, they missed it. `test/sqlite-one-writer.ts`'s
SQ6 holds the file's write lock from another process for 1.5 s: the SQL
client's statements wait without stopping the event loop, in the order
made, a transaction's together. `test/store-busy.ts` holds it for 3 s
while the `Store` writes: its writes wait in order with the event loop
ticking, read meanwhile (SB-1); a fenced write that waited is still
refused once the shard's generation moved on (SB-2); one waiting past
its runner's lease, behind a write of no shard, fails `Fenced` within
the lease and lands nothing, and the write of no shard fails `Stalled`
at the lease, landing nothing (SB-4); a call to a runner answers its
real result once the lock is let go (SB-3); and the message storage's
collector never waits for the lock, its sweeps failing at once and made
again, and collects once the lock is let go (SB-5). Twenty-four writes
that waited together behind it are made in one commit once it is let
go, counted from the file's write-ahead log, in order, a fenced one
refused alone (SB-6; each was its own commit, 23 of them). Swaps that
waited beside them are made in the same commit, in order, each compared
with what the writes before it left, and while they wait a read answers
a swapped entry as it was before its swap, never a value its comparison
has not chosen yet (SB-8; it answered the last swap's value).
`test/group-commit.ts` queues the SQL client's writes behind another
process's lock held 500 ms: eight transactions land in one commit, each
seeing those before it (GC1; eight commits before); one of eight
failing in its own effect and one failing on a constraint are each
rolled back alone and answered with their failure, the other six
committing together (GC2); a statement outside a transaction joins the
group, one failing answered alone, and a `Store` write made in a member
that rolls back is made again (GC3); a plain read queued behind a
member ends the group and sees only what was committed (GC4).
`test/group-crash.ts` kills a process making a fixed workload of group
commits at each of its calls into `node:sqlite` in turn (around each
`SAVEPOINT`, `ROLLBACK TO`, `RELEASE` and `COMMIT`, and between a
member's answer and its group's commit), or fails that call as a disk
would. Its workloads queue writes at once, behind another process's
lock (lending the connection to plain reads and urgent transactions),
with members interrupted as they wait and as they are given the
connection, one at a time (groups of one), and as fibers whose next
transaction follows a failed one. Every write answered as made is in
the file, every refused one left nothing, a write refused as a
duplicate of an earlier member's row is refused only once that row is
durable (answered at once, the refusal stood though the row was lost
with the group: killed before the commit, 10 of 48 kill points), no
begin runs inside the open group (a statement handed the connection
between its tries made its next try raw inside it), and after a
failing disk the connection is left in no transaction. Each case fails
on a mutant of the code it guards. A run that is not killed must have
made fewer calls than its kill point; each run says how many it made.
The other process lets its lock go, and each member is interrupted, at
a point the workload reaches in order, never after a delay: once the
workload has made 1 or 2 refused tries of its `BEGIN`, and, for a
member, as it waits in the connection's queue, as it is given the
connection, after its first statement, or as its answer waits for its
group's commit (the provider's test hooks `asked`, `conn`, `statement`
and `grouped`). Each point is a class: four workloads give each of six
members each point once, and the check fails if a class was not met
(ticket 310, decision 1092). Timed, as before, they covered
interleavings by chance, and about 6% of their runs went unkilled.
Even writes queued at once group by the clock, since a group closes
once open 100 ms: with every call slowed 10 ms, as on a starved CPU,
the `group` workload made 53 to 57 calls against 41. So a first run
made under load left later runs unkilled at its last calls, and the
old control, which allowed no unkilled run in a workload it took to be
clock-free, failed then. A child never killed fails the new control.
`test/properties-group-commit.ts` checks that sequences of 1 to 40
writes (transactions that succeed, fail, break a constraint or roll a
nested one back, and statements that succeed or fail; failures first,
in the middle, last, every other or none), queued as a group, answer
and leave the file as `node:sqlite` making them one by one does, and
that they did group (fewer commits than writes). A store
write made while another fiber's SQL transaction is open is answered
only once that commits, as another connection reads the file, or, if
it rolls back, once made again (SB-7; answered at once before).
`test/lock-turn.ts` runs a queue of 30 transactions back to back in
another process, each holding the lock 100 ms. A statement of the SQL
client (LT1) and a `Store` write (LT2), asked meanwhile, each land
within two of its commits. Before the turn, each waited behind the
whole queue: 29 or 30 commits, 3.1 to 3.3 s.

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
once. It waits on the tally's handler and the provider's own account of
what waits, making no call, and is judged by progress, each change
printed, not by a fixed bound: asking the tally in a loop, its calls
went to the wire ahead of the client's element and held it back past 2
minutes in every full run (ticket 308, decision 1096).

## What a callee holds of its input

What a callee holds of one sender's input on one invocation is bounded
too, by `HELD_INPUT_ELEMENTS` (10,000) and `HELD_INPUT_CHARS`
(8,000,000), as on memory and SQLite (ticket 111, decisions 794 and
797). It mirrors the output bound:

- an actor's entity saves how many elements of each call's input it has
  applied, and their characters, under `~applied/<handle>`, with the turn
  that applied them; a function run's entity saves how many its run has
  taken, as it takes each;
- a caller in Effect code takes its next element from its own input
  only once its callee has room: with none, it marks its wait under
  `~inwait/<handle>`, looks again once the mark is written, and waits on
  its call's entity (`AwaitApplied`, a volatile message), which the
  actor or run wakes with a persisted `Applied` message once it has
  applied enough;
- an actor's turn that would leave its callee (an actor or a function
  run) holding more of its input is not applied and waits, as for
  output, and the callee wakes it with `Room`;
- a function run's element to the actor that called it waits while the
  actor holds 10,000 elements (or 8,000,000 characters) of its output
  unapplied: the run marks its wait under `~roomwait/<handle>`, and the
  actor's turns that apply its elements wake it with a persisted
  `FnRoom` message.

The marks of a call go when it ends. `test/input-bound.ts` checks it:
a caller in Effect code (IBC1), a relay between two actors, every stream
bounded both ways (IBC2), an actor feeding a run that does not take
(IBC3), and a run streaming to an actor that does not apply (IBC4).
`test/input-bound-mutants.mjs` removes each part (the caller's wait,
the actor's wait for its callee's input, a run's elements counted as
taken when they arrive, the run's wait for its actor), each caught in
its check's own words, with a self-test.

The marks add no commit of their own (decision 801). A turn's snapshot
and the marks it changes are made in one transaction, and a function
run's mark as it takes joins the file's next write (or is made at the
end of that turn of the event loop if none comes). Made one commit each,
the marks had added a commit an element on every input hop.
`test/turn-one-commit.ts` checks both (TOC1, TOC2), counting through
`node:sqlite`, and `test/turn-one-commit-mutants.mjs` makes each write
alone again, each caught, with a self-test.

A cycle of actors each waiting on the other's stream is ended
`BackpressureCycle` on memory and SQLite (decisions 798 and 800); this
provider detects it only if it can be as exact here, in the store
transaction of the wait (ticket 111), and until then such a cycle waits
for ever. A cycle through a function run waits on every provider.

## Limits

- Every runner hosts the same actor types and functions: an actor's
  entity, or a function call's, runs on whichever runner holds its shard.
- Cluster on SQLite is for one node, as Shem's SQLite host is (decision
  799). A process stopped while it holds the file's write lock (a
  debugger, a frozen VM, `SIGSTOP`, a pause inside a commit) stops every
  other writer on the file, the runners' heartbeats and lock refreshes
  among them: SQLite cannot take the lock back, and the kernel holds it
  until the process resumes or dies. The runners wait: a runner's lease
  is its process's life (decision 819), so each keeps every shard it
  held, says no lapse and moves no generation. Once the process lets
  the lock go, every runner renews its own locks within 4 s at the
  defaults (its next lock refresh, `shardLockRefreshInterval`, 1 s,
  given the lease's margin, 3 s, on a file the freeze left busy). No
  write is lost or doubled. `test/frozen-writer.ts` FW1 checks it,
  with a mutant (a runner whose shards lapse by time though it is
  judged by its process). A runner closed meanwhile does not wait for
  the freeze: its close has one deadline, a lease from its start, held
  in a cell the runner's SQL client and store capture as they are built,
  so every fiber heeds it, Effect Cluster's loops forked long before
  among them. Past it every statement fails at once (as it is asked,
  while it waits for the connection, as it takes it) and every store
  write at its next try, so the close ends within its terms: the
  deadline; past it, each shard's release, bookkeeping only, with no
  statement; one statement in flight as the deadline passes (5 s,
  SQLite's busy timeout); and Effect Cluster's entity termination
  timeout (`entityTerminationTimeout`, 5 s under `shardingDefaults`),
  which its drain waits for an entity's turn still running. CB1 checks
  the per-shard term by itself, since the other terms' slack would hide
  a cost per shard: no shard released past the deadline is in a
  statement. It says what it left
  (its callers' lease keys, its protocol mark), and what it leaves is a
  dead runner's, collected as such (ticket 176, `test/close-frozen.ts`
  CB1, with mutants: a close under no deadline, a deadline heeded only by
  fibers forked after it was set, a refused wait that leaves a lender
  waiting for the connection it lent, and each shard's release past the
  deadline asking its statement again). A turn whose write the close
  refuses (`CloseGaveUp`) is not ended by Shem: it waits for the drain,
  which cuts it off, at once for the requests it interrupts on
  termination and at the termination timeout for the rest, and its
  request is left for replay. Ended by the refusal as a defect, Effect
  Cluster restarted its entity, and a close begun within the restart's
  delay waited out the whole termination timeout (ticket 118
  F2, `test/close-entity.ts` CB2, with a mutant: the refused turn dies
  again). Effect Cluster has no public ending that is neither restarted
  nor answered before its drain: its `ClusterSchema.Abandon` is heeded
  only once the drain has retired the entity, or for a shard the runner
  no longer owns. `ShemCluster.host` sets the deadline first in its close;
  a stack assembled from `ShemCluster.runner` sets it as `runner`'s
  layer closes, after the entity types registered above it. The stalled-caller
  tests (`test/audit5-stall.ts`, `test/audit6-stall.ts`) stop their
  callers only outside the file's write lock, probed from their own
  connection, so the limit does not stand in for the laws they check
  (ticket 159).
- Shem's `Store` is a SQLite file the runners share: one machine, or a
  shared filesystem SQLite trusts. Across machines,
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
  the store needs no atomic increment. A run sends nothing until its
  count is written; a count write refused gives the run up before its
  first send, its `Run` left for the next runner (decision 821, ticket
  170). A receiver keeps the run it
  hears in its turn's own save (an actor) or its record (Effect code),
  one write, so a runner killed at any point hears the same message
  again, not a new run (ticket 31: a separate run mark, `~run/`, written
  first, spliced two runs; marks an earlier version left are not read,
  as no state an earlier version saved is supported).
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
  which back its receipt (as on memory and SQLite), until its retention after the
  end (`ShemProvider.ReceiptRetention`, or what the submission asked with
  `Invocation.withRetention`, up to `ShemProvider.MaxReceiptRetention`): the
  end stamps the deadline and marks it by shard (the SQLite store's `shem_due`
  table, indexed by shard and deadline; a store without it, an in-process heap),
  and each runner sweeps the records due in the shards it holds when the
  earliest deadline marked there comes (one timer, armed again by an earlier
  deadline's end, by shards taken anew, and after each sweep; nothing while
  none is due, decision 638), 200 at a time, reading only those (the marks
  read in one statement for each 500 shards held), each deletion
  fenced as the shard's
  writes are, so a runner that has lost the shard has it refused (ticket 32,
  `test/ticket32.ts`); an attach at or past the deadline fails with
  `ReceiptNotFound`, deleted yet or not. Shem's guarantee is the guide's:
  never deleted before its deadline, and after it within the provider's
  scheduler lateness (decision 509's first point). Cluster's scheduler
  lateness for it, stated as Golem's 2 s is, and checked by
  `test/ticket32.ts` (T32-19, T32-20, T32-21) as a guard against a sweep
  that stalls or is never armed again: a record past its deadline is
  deleted within 1 s of it by the runner that holds its shard; when the
  shard changes hands, within 2 s of the later of its deadline and the
  new runner's taking the shard, which comes at the next refresh of
  assignments (`refreshAssignmentsInterval`, 1 s by default) once the
  previous runner releases it, or, if that runner dies without releasing
  it, within its lease (`shardLockExpiration`, Shem's `DEFAULT_LEASE`,
  15 s by default), the health check that finds it gone
  (`runnerHealthCheckInterval`, 2 s in `shardingDefaults`) and the
  refresh of assignments (1 s) after its death. Records an earlier Shem
  version ended are not migrated: they get no deadline. Shem had no
  release before this change. (Decided by: John.) And the old run
  sequence's one key (`~fnruns`), if an earlier version made it.
- A killed runner's actors resume once its shard locks expire (fifteen
  seconds with `shardingDefaults`).
- After a runner ends, its timers come from the cluster's poll for due
  messages (every 500 ms with `shardingDefaults`), which does not order
  two due within one poll of each other.
- A caller from Effect code polls its `ShemCall` entity; each poll waits
  up to ten seconds for news, so a waiting call holds one open request.
- A call from Effect code that no runner opens within its first-call
  bound ends `Unavailable` (`NotStarted`, `ran: false`), not a wait for
  ever: its shard is held by no runner (none serves its group, or every
  one that did is gone). The bound (`startBoundOf`, 37 s under
  `shardingDefaults`) is twice the time a shard lawfully waits for a new
  owner: the lock's lapse, the runner check, the assignment read and the
  message poll. At the bound the caller saves the call's tombstone where
  its `Open` makes its record, only if there is none (`Store.swap`); the
  `Open` makes the record the same way, so whichever is first decides,
  and an `Open` delivered later, once a runner holds the shard, finds the
  tombstone and opens nothing: the call never runs. A record already
  there means the call started, and its mid-call bound holds instead
  (below).
  `test/start-bound.ts` checks both: FCB1 with a runner that holds no
  shards, then one that holds them all joining (the call never runs, a
  call made then does), and FCB2 the start lag of calls whose runner was
  killed, which start within the bound (about 16 s, 43% of it, on an
  idle machine). FCB3 checks that the bound is only for a start: a call
  that has had an element, its runner then killed so that no runner
  holds its shard past the bound, is not ended `NotStarted`; it ends
  once a runner holds the shard again, within its mid-call bound
  (interrupted, its run lost). With the bound applied after the start,
  FCB3 fails: the call ends `NotStarted` at 37 s after its element.
- A call that has started is bounded by its mid-call bound: once a poll
  of it goes unanswered, its caller waits at most the first-call bound
  plus the 10 s a poll waits for news, 47 s under `shardingDefaults`
  (`midCallBoundOf(settings)`), counted from that poll's send. Past it,
  no runner answering, the caller hears interruption if it has had
  elements, as a caller whose run was lost after an element does on
  every provider, or `Unavailable` (`Unconfirmed`, `ran: true`,
  decision 596: it started, and no runner can say how far it went) if
  it has had none; the call goes on where it runs. `host`'s or `runner`'s
  `midCallBound` sets another for that runner's callers, a duration
  greater than zero and at most 15 minutes, the same as Cloudflare's.
  `test/mid-call-bound.ts` checks both ends (MCB1 with elements at the
  default bound, MCB2 with none at a bound of 6 s set on the runner,
  ending before the first-call bound would have) and the refusal of a
  bad bound (MCB3). A caller learns at once that its call started: a
  poll from a caller that has not heard it (`Poll`'s `open: false`) is
  answered as soon as the call's `Open` makes its record. Runners of
  the previous release ignore the flag, and their polls carry none, so
  the protocol version is unchanged. With the bound removed MCB1 and MCB2
  wait for ever, and with the elements rule removed MCB1 hears
  `Unconfirmed`. A call whose start its caller has not heard is taken
  as started at its first-call bound, once the fence there is refused
  (its record is there): its mid-call bound, counted from its first
  poll's send, ends it when it passes, at once if it has, not when the
  poll then in flight gives up, up to 15 s later (ticket 386,
  `test/ticket386.ts`, every poll held so the start is never heard).
- A turn that never awaits holds its runner's event loop, so the runner
  answers nothing meanwhile, its callers' polls included. Past the
  caller's mid-call bound the caller takes it for gone, as it would a
  runner gone, and hears `Unavailable` naming the bound (ticket 392's
  law, Shem's guide). `test/spin-past-bound.ts` (SPB2) checks it: a
  spin of 70 s ended by the clock (a spin sized by calibrated rounds
  ran short under load), the caller's bound set to 15 s, ends `Unavailable`
  (`Unconfirmed`, `ran: true`) by 55 s of the turn's start, 16.3 s
  measured. Its bound is the later of two paths. With the start heard,
  it is the 10 s a poll waits for news plus the bound. With the start
  not heard, it is the first-call bound and the mid-call bound from the
  first poll's send (ticket 386, above). Two gaps are open:
  - a call of turns each well within the bound, run back to back, is
    taken for gone too (ticket 384; SPB1 in the same file, marked
    known for 384 by its exact words, so its fix flips it);
  - a bound under the 10 s a poll waits for news takes a quiet live
    call for lost (ticket 385).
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
| `test/deploys*.ts` | ticket 13's deploys: each kind, and rolling |
| `test/properties-deploys.ts` | ticket 13's deploy property |
| `test/start-bound*.ts` | the first-call bound, and the start lag |
| `test/console-runner.ts` | a throwaway server for the console's tests |
