---
title: Cloudflare
description: Run Shem actors as Durable Objects behind a Worker, with alarms for timers and NDJSON streams for callers outside.
---

The Cloudflare provider runs each Shem actor as a Durable Object, behind a
Worker that serves Shem's HTTP routes. It lives in `shem-cloudflare`
and is tested on Miniflare (workerd, locally).

```ts title="src/worker.ts"
import { host } from "./shem-cloudflare.js"
import { counter, desk, price } from "./app.js"

const { ShemActor, worker } = host({
  actors: [counter, desk], functions: price })
export { ShemActor }
export default worker
```

Bind the Durable Object namespace as `SHEM` with class `ShemActor`.

## How Shem maps onto Cloudflare

| Shem | Cloudflare |
| --- | --- |
| an actor (definition `D`, key `k`) | Durable Object `ShemActor` named `D/k` |
| one input to an actor | a `/deliver` fetch, one at a time per object |
| the actor's state and routes | the object's storage, every wire |
| a request to another actor | a fetch to its object, sent outside the lock |
| a timer (`Timer.Sleep`) | the object's alarm (a stored list of due wires) |
| a function call | run in the caller's function object, answering it |
| a call from outside | the Worker's routes, waiting in the object |
| a function call from outside | `/fn/<name>`, in its own function object |
| one with a key its caller gave | one function object per function |
| a function's table of calls by key | the shard's function object |
| a streaming method, from outside | NDJSON: each element, then the exit |
| a receipt's record | the actor's object, with its snapshot |
| `triggerAt` in a function | the function object's storage and alarm |
| a function's client calls | fetches to the actors' objects, as the Worker's |
| sends not yet gone | stored with the snapshot; an alarm sends them |
| recovery | a function object re-runs the calls it lost |
| function implementations | built once per function object |
| the `functions` Layer | built as the Worker starts, to check it |

## Sends and recovery

Sends happen after the actor's one-wire-at-a-time lock is released, so two
actors calling each other do not deadlock. What a wire sends (its timers,
and its numbered sends to other objects) is stored with its snapshot in one
write, and the object's alarm is set to go off within a second unless it
is due sooner. An object evicted before its sends went sends them from that
alarm, without waiting for another wire, and the receiver applies each
once. An alarm cut short by a write the storage refuses (a due timer it
could not move to the sends, say) comes back within 50 ms, backing off
to 5 seconds while the storage still refuses.

Function calls run outside their caller: each actor's calls run in a
Durable Object of their own, its function object (named `shem.fn/` and a
digest of the actor's name), which keeps a call, and the elements its
caller sends it, until the call's end is delivered. A long call outlives
an eviction of its caller's object; its answer wakes the caller, restored.
A function object evicted mid-call re-runs the call from the start, from
its alarm or when the restored caller asks again (also when the turn
that restored it waits for room): at least once, with the same
idempotency key. A call's runs are numbered, and its answers carry the
number, so the actor hears one run, as on every provider: a later run
after an element ends its request interrupted, and stops. Each function
object builds the `functions` Layer
once, so a stateful service is shared by one actor's calls.

A function's implementation may trigger another function at a time
(`Fn.client(F).triggerAt`, with `F`'s implementation provided to it). The
call is kept in the function object's storage, and its alarm set for its
time, as SQLite keeps it in its store: it runs at its time after an
eviction or a restart, then stays kept until it has ended, so one cut off
mid-run runs again (at least once, with its idempotency key). A run
stopped by its caller, or lost mid-answer, holds its call until it has
ended, its uninterruptible part included, and is logged at each
mid-call bound until then
([A run asked to stop](/docs/providers/#a-run-asked-to-stop)); a lost
one runs again only after that. While the
object lives it runs through the implementation its caller saw (an
intercepted one too); after, through the one the `functions` Layer builds
under its name.

```ts
const plan = Fn.implement(Plan)(({ at, n }) =>
  Fn.client(Note).triggerAt(new Date(at), { n })).pipe(Layer.provide(note))
```

A function's implementation uses the whole client API, as on memory. It
calls and creates actors, the one awaiting it included, by fetches to
their objects, as the Worker reaches them. It calls another function
named with `ShemProvider.remote` through the implementation the
`functions` Layer builds or registers. It streams, sends elements,
submits and attaches receipts, and triggers calls; a call triggered at a
time is a timer of its actor's object, so it fires after an eviction.
Its calls carry its idempotency key and are interrupted when it is. One
whose object is evicted before it answers runs the function call again,
with its key: at least once, as an eviction of the function object does.

```ts
const use = Fn.implement(Use)(({ start }) => Effect.gen(function* () {
  const made = yield* Actor.create(Counter)({ start })
  const receipt = yield* made.next.submit()
  const call = yield* Invocation.attach(Counter)(receipt)
  return yield* Fn.client(Double)(yield* call)
})).pipe(Layer.provide(
  ShemProvider.remote({ actors: [Counter], functions: [Double] })))
```

### A function's table of calls

A function call with a key is one call per key on Cloudflare, as on
memory, SQLite and Cluster, with the
[laws of the idempotency guide](/docs/guides/idempotency/#function-calls)
(decision 1042, provisional). Each shard of a function's table, one per
(function, calling scope), is kept in the one function object that runs
every call of the shard. A Durable Object handles its steps one at a
time and writes its storage atomically, so the key is claimed, attached
to and recorded in one place, each step in one write:

- An actor's calls run in its own function object, as before. A call
  whose key its caller gave (`POST /fn/<name>` with `Idempotency-Key`,
  or a `triggerAt` with a key) runs in one function object per
  function, not in one of its own. So does a call that Effect code in a
  function, or in the Worker, makes with a key it gives: it goes through
  the table too, and runs by the implementation built in that object.
- A call first claims its key. A key new to the shard is marked running
  at the call, and runs; one kept is answered from the table (its
  elements and end, or `Unconfirmed`), and nothing runs.
- A key running at another call attaches to that run: the newcomer is
  given what the run has answered so far, then the rest and its end.
  The run goes on while a call is attached, its own caller gone.
- A call whose object was evicted mid-run claims its key again as it
  runs again: a function safe to repeat runs again, and one declared
  `replay: "unsafe"`, whose start the claim recorded, is `Unconfirmed`.
- The end is recorded before it is sent to anyone. A record the storage
  refuses is not kept: every caller hears `Unconfirmed`, and the key
  runs again later. A run every caller left is interrupted and records
  nothing.

```ts
const Charge = Fn.define("charge", {
  argument: { order: Schema.String },
  result: Schema.String,
  replay: "unsafe"
})
// from Http.provider over the Worker, after any eviction:
yield* Fn.client(Charge)({ order: "o-7" }).pipe(Idempotency.withIdempotencyKey("o-7"))
```

Every keyed outside call of one function goes through one Durable
Object, because all keys an outside caller gives share one scope. That
object is a serialization point per function. It caps the function's
keyed throughput, and it is one hot spot. It serializes steps, not whole
runs: each claim, attach and record, and each call's own storage steps,
go one at a time. Runs go on side by side between those steps, but they
share the object's one thread, memory and request rate. Calls without a
key keep an object each, and an actor's calls go to its own function
object. A keyed run there has its host's services, never its caller's:
its Layer's own, and a client of every function the object built. A
function object hosts no actor, so a function reaches one through its
own Layer (`ShemProvider.remote`). A call's end is stored before its
caller hears it. A call whose end its caller heard therefore never runs
again, even when the object is evicted before the call is forgotten.
The checks are `test/function-table.mjs`, CF-FT1 to CF-FT15, and their
mutants `test/function-table-mutants.mjs`.

## Hosting

`host` takes `actors` and `functions`, and refuses any other key but
`receiptRetention`, `maxReceiptRetention`, `midCallBound`,
`callTableBounds`, `inspection` and `api`. It returns the Durable Object
class `ShemActor` and the `worker` to export.

`callTableBounds` bounds each actor's table of calls by key, and each
shard of a function's, the window in which a key you give is one call (see
[Idempotency](/docs/guides/idempotency/)). Give any of `count`, `bytes`
and `endBytes`; the rest keep their defaults of 1024 calls, 1 MiB and
64 KiB. A bound that is not a whole number of at least 1 is refused,
and so is a key that is none of the three, by name:

```ts
const hosted = host({ actors: [counter], callTableBounds: { count: 4096 } })
```

`inspection` is the [inspection routes'](/docs/guides/http/#inspection-routes)
verifier, or a function of the Worker's `env` giving one, so its secret
is read from `env` (without one they answer 403). `api` gives the
account REST API that lists the namespace's objects for
[`shem actors`](/docs/guides/cli/#live-actors-shem-actors): a function
of `env` answering `{ account, token }` (and `namespace` or `script`
where several Workers have a `ShemActor` class); without it,
`GET /<actor>` answers 501. [`shem inspect`](/docs/guides/cli/#one-actor-shem-inspect)
needs no `api`: `GET /<actor>/<key>` asks the actor's own object, which
reads its storage (snapshot, alarm timers, stored sends) and sends
nothing. [`shem calls`](/docs/guides/cli/#what-is-kept-shem-calls) for
one actor (`GET /?calls&actor=&key=`) also asks only its object (its
receipts, alarm timers and stored sends); for an actor type, a function
or the whole application it asks every object `api` lists, and without
`api` answers 501. [`shem events`](/docs/guides/cli/#as-it-happens-shem-events)
over the Worker (`GET /?events`) answers 501: a Worker has no stream
of its objects' events. Each object writes each event it handles to
its log as a line `shem-event {...}`, and `shem events --wrangler
<worker>` reads them through `wrangler tail <worker> --format json`
(Wrangler may sample a busy Worker's log, so lines can be missing
there). Under `cloudflare-local` those lines are kept off the
command's output, and so are workerd's own diagnostics (its `warning:`
lines, such as NOSENTRY), which go to `.shem/cloudflare-runtime.log` in
the application's home.
[`shem history`](/docs/guides/cli/#turn-by-turn-shem-history)
(`GET /<actor>/<key>/history`) answers 501 (exit 5): an object keeps
its actor's latest snapshot, not a history of its turns.
[`shem cancel`](/docs/guides/cli/#cancelling-a-submitted-call-shem-cancel)
(`POST /<actor>/<key>/<method>/receipts/<handle>/cancel`) asks the
actor's object, which reads the receipt and interrupts a call still
running (one parked on an alarm timer too), answering once it has
ended.

A call triggered at a time (`Trigger-At` on a method's route, on
`POST /call` or on `/fn/<name>`) answers 202 with its timer's reference
as the body and the timer's id (`t-` and a UUID) in `Shem-Timer`.
[`shem timers cancel`](/docs/guides/cli/#cancelling-a-timed-trigger-shem-timers-cancel)
(`POST /<actor>/<key>/<method>/timers/<id>/cancel`, `POST
/fn/<name>/timers/<id>/cancel`) drops one that has not fired. An object
has one alarm, so its timers are Shem's own list in its storage, each
kept with its id, and the alarm is set for the earliest. An actor's
timer is kept in its object, which the cancel reaches. A function's
timer is kept in a function object named by the timer's id; one that
Effect code in a function object triggers is kept in that object, and
the one named by the id records where. The cancel deletes the timer
from the list in one storage write, under the same lock the alarm
holds when it takes due timers out, so exactly one of them has it.
After `{"cancelled":true}` the call never runs, on Cloudflare, after an
eviction or a restart, at-least-once delivery included. The answer is
`{"cancelled":false}` once the alarm has taken the timer (it fired), after
an earlier cancel, or for an id never made; an object keeps no record of
a fired timer, so the answer has no `fired` time. The alarm is left as it
is: if it wakes for a dropped timer, it finds nothing due and is set again
for the earliest timer left. `shem calls` lists each pending timer with
its reference and `shem inspect` with its id; in a function's
implementation `Invocation.cancelTimer(ref)` cancels the same way.

```ts
const hosted = host({ actors: [counter], api: apiFromEnv,
  inspection: (env) => Http.bearer({ token: env.SHEM_INSPECT_TOKEN }) })
// wrangler secret put SHEM_CLOUDFLARE_API_TOKEN   (Workers Scripts Read)
// wrangler secret put SHEM_INSPECT_TOKEN
// vars: CLOUDFLARE_ACCOUNT_ID
```

A listing asks Cloudflare's List Objects for the namespace's object ids
(10,000 a page), then each object that has stored data for the actor it
holds, which wakes it: every object of the application, of every type,
functions' and calls' too. Each actor stores its creation time and its
last turn's time with its name, so the same read answers them.

Its types check that the program is whole: `functions` implements every
function the actors call, and every actor type they create or call is
among `actors`, since every actor type lives in this Worker's one
namespace.

`host` also builds the `functions` Layer once, as the Worker starts (in
the module's global scope), as memory builds it when the program starts.
A Layer that fails, or a `ShemProvider.remote` naming a function or actor
type that nothing here implements, throws there, with the error memory
reports. The Worker does not start, so `wrangler deploy` refuses it. A
Layer that waits on something asynchronous cannot be built there; the
Worker builds it on its first `/fn/` request instead, and answers each
`/fn/` request 500 with its error until it builds. Actor routes and
`POST /call` need no function, so they are served at once, even while a
Layer never finishes building. A `/fn/` request waits on it for at most
30 seconds, then is answered 503, an `Unavailable` `NotStarted` (`ran:
false`: the call did not begin, so it is safe to send again), as every
503 is; the build goes on, and a later request is served once it has
finished.

```ts
// throws as the Worker starts: "the functions Layer failed to build:
// Unavailable: the function missing (not registered: ...)"
host({ actors: [counter], functions: use.pipe(Layer.provide(
  ShemProvider.remote({ functions: [Missing] }))) })
```

:::caution[Calls the types cannot see]
A handler's trigger (`trigger.<call>(…)`) names a declared call, so it is
checked as a request is. A call triggered through the foundation (`Core`'s
`request(id).m(…).trigger()`, with no call to await it) leaves no trace in the
actor's types, and neither does a harness's workspace. Host the actor types
such calls reach yourself: `Workspace.files` beside a harness whose instances
have a workspace.
:::

## Deploying: `shem deploy cloudflare`

An application module that leaves its provider out,
`Cli.app(definitions, implementations)`, needs no entry or config written
by hand: `shem deploy cloudflare` generates the Worker entry
(`hostApp(application)` from `shem-cloudflare/app-host`, which gives
`host`'s `ShemActor` and `worker`), bundles it, starts it once on
Miniflare, writes `wrangler.jsonc` if there is none, and runs `wrangler
deploy`, printing the Worker's URL. Install `shem-cloudflare` and
`wrangler` in the project first.

`hostApp`'s `inspection` option says who may use the inspection routes,
by `shem serve`'s mode: `"open"` (anyone), `"module"` (what the
module's verifier, `Cli.app`'s `inspection`, accepts; 403 without one)
or `"off"` (403). The generated entry leaves it out, so a deployed
Worker's inspection routes answer 403; `--provider cloudflare-local`
gives `serve`'s mode (open bound to loopback).

```ts
// cloudflare-local's entry under `shem serve --host 0.0.0.0`
const { ShemActor, worker } = hostApp(application, { inspection: "module" })
```

```sh
shem deploy cloudflare --yes   # https://counter-app.<subdomain>.workers.dev
```

Files it writes and owns, and files it leaves to you:

| File | Whose |
| --- | --- |
| `.shem/deploy/cloudflare/entry.mjs` | shem's: rewritten on every deploy |
| `.shem/deploy/cloudflare/worker.mjs` | shem's: the bundle, rewritten too |
| `wrangler.jsonc` | yours once written: never rewritten, only checked |

The config it writes binds `SHEM` to `ShemActor` and declares that class
in `exports`, SQLite-backed (`"storage": "sqlite"`; a namespace's storage
type cannot change once it exists, and the Workers Free plan has only
SQLite-backed Durable Objects), with this page's compatibility date and
the flags `nodejs_compat` and `enable_request_signal`. An existing config
may declare the class in `exports` or by a migration. Since every actor
type and function lives in that one class, adding or renaming an actor
type changes nothing in the config. The generated entry verifies no
request, so the deployed routes are open to anyone with the URL, which
`deploy` warns of; deploy an entry of your own with `--entry` to wrap it
in a verifier. A `functions` Layer that fails as the Worker starts is
caught on Miniflare before the upload (exit 3). The flags, output and
exit codes are in the
[command line guide](/docs/guides/cli/#deploying-to-cloudflare-shem-deploy-cloudflare).

## Deployments and rollback: `shem deployments cloudflare`, `shem rollback cloudflare`

Cloudflare keeps each deployment of the Worker, and Wrangler can make an
earlier one current again. `shem deployments cloudflare` lists them,
newest first (`wrangler deployments list`), and `shem rollback
cloudflare [<version>]` rolls back (`wrangler rollback`, with a
message), to the deployment before the current one when no version is
given; it asks first on a terminal, and takes `--yes` off one.

```sh
shem deployments cloudflare
# 5c1e2a90-...  2026-12-16T10:02:11Z  current  add reset
# 0b7d44e1-...  2026-12-15T17:40:03Z           first deploy
shem rollback cloudflare 0b7d44e1 --yes
```

**State is not rolled back.** Only the code goes back: every Durable
Object keeps its storage, and each takes up the earlier code when it
next starts. An actor whose snapshot the earlier code cannot decode,
because its state Schema changed since, is not hosted and answers
`Unavailable`, as after a deploy that changed it; so a rollback past a
change of an actor's state Schema does not bring that actor back.
Cloudflare refuses a rollback across a change of the Durable Object
classes (exit 1); for Shem that is only the first deploy's, since every
actor lives in the one class `ShemActor`. Miniflare keeps no
deployments, so there is no local form. The flags, output and exit
codes are in the
[command line guide](/docs/guides/cli/#deployments-and-rollback-shem-deployments-shem-rollback).

## Callers outside

The Worker answers two forms:

- `POST /call` with `{ actor, key, method, argument }`.
- Shem's `Http.handler` routes, answered by `Http.handler` itself, run
  over the actors' objects: calls (`POST /<actor>/<key>/<method>`),
  creation (`POST /<actor>`), submission and re-attachment
  (`.../<method>/receipts[/<handle>]`), and methods that receive, their
  body NDJSON (`{"argument": ...}`, then `{"element": ...}` lines). See
  [HTTP](/docs/guides/http/).

So Effect code anywhere uses these actors through
`Http.provider(workerUrl)` with the whole client API: calls and streams,
`Actor.create`, `.submit` and `Invocation.attach`, and calls that
receive. The routes answer `Prefer: respond-async`. Either form honors
`Idempotency-Key`, answers non-POST with 405, and answers 400 for a body,
argument or key that does not decode and 404 for an unknown actor, method
or created actor. `POST /call` refuses a method that receives (one JSON
request cannot carry its elements); like a method's route, it triggers
the call with `Prefer: respond-async` and keeps it for its time with a
`Trigger-At` header (202, with `Preference-Applied` and the time
echoed). On every `POST`, a `Trigger-At` that is not an RFC 3339
date-time is 400 before anything else, as [HTTP](/docs/guides/http/)
orders it: before a `/fn/` request waits for the functions Layer, and
before `POST /call`'s body is read.

The routes serve functions too, at `POST /fn/<name>`: every function the
`functions` Layer implements (not one implemented from another definition
than the actors call). Calls, errors, streams and functions that receive
are answered as `Http.handler` answers them; the caller's
`Idempotency-Key` is the call's, and a caller going away interrupts it.
Each call runs in a function object of its own and is kept there as an
actor's function call is: one cut off by an eviction runs again, with
its key, and its caller hears its real end, as a receipt re-attached
would. A caller never hears a wrong answer: it hears exactly one run's
elements, each once, then that run's end; or, where the run it had
elements from was lost and the call ran again (a run again need not
yield the same elements; a model's stream does not), it hears
interruption, and the call is interrupted, so the later run stops at
once and no run goes on unheard. The Worker sends that interruption,
and a caller's going away, again until the object takes it, however
long it refuses; the object takes it by applying it or, if the storage
refuses that write, by keeping it in a small write of its own, applied
as the call would next run or from its alarm, after an eviction too. So
this holds with or without the `enable_request_signal` flag. The caller of an actor's
method whose object is evicted mid-call hears the invocation's real end
too: the actor, restored from its snapshot, goes on with it, and the
caller is given the elements it answered meanwhile, so it hears the one
invocation, each element once; so does an attach to a receipt. The
Worker acknowledges the elements its caller has read (taken from the
call's Channel), every 32 and at once when asked, and an object holds
only those not yet acknowledged (an actor's in its
storage, written with each snapshot; a function call's in its run's
memory). An acknowledgement refused or lost is sent again until the
call ends, and a caller that reconnects acknowledges again what it
already had, so no run waits on a lost one. What is held for a caller
is at most 10,000 elements and at most 8,000,000 characters of their
JSON, except that when nothing is held for a caller, what comes next is
held whole (a function call's next element, or all of an actor's turn's
elements for that caller), so one element longer than that, or a turn
whose elements together exceed it, is held alone: the bound every
provider keeps (see
[What a caller holds](/docs/guides/streaming/#what-a-caller-holds)). A
function call's run, or an actor's turn, that would hold more waits for
the caller to read and acknowledge some: the object asks the caller to,
and the caller, attached or back from a cut, is given every element, in
order.
An actor's turn waits before it is applied, and is applied whole: a
request from outside waits on its request; a turn begun in the object
(its timers, its outbox, a trigger, a kept interruption) is held and
tried again once the caller's acknowledgement makes room, not on a
timer. What a caller sends an invocation whose invoke is waiting (its
elements, its interruption) is applied after the invoke, as on memory. A
caller that stops its invocation (interrupts it, or goes away, its
request aborted) reads nothing more, so it is let go at once, as on
memory and SQLite.

What a callee holds of its input is bounded too, as on every provider
(see
[What a callee holds of its input](/docs/guides/streaming/#what-a-callee-holds-of-its-input)):
at most 10,000 elements of one sender's input on one invocation, and
8,000,000 characters of their JSON, unapplied. A caller in Effect code
takes its next element only while there is room: its object answers
each element once it is applied (an actor's once the turn handling it
is stored; a function object's once the call's run takes it), and the
Worker counts it applied then. An actor's turn that would leave the
actor it requested holding more of its input, or an actor calling it
more of its output, waits as for a caller's output: each element it
sends another actor stays in its outbox until that actor applied it.
An element it sends a function call counts until the run takes it: the
function object reports each taken (`/fntook`), and the actor keeps
what is untaken (`fin:`) with the snapshot of the turn that sent it.
A cycle of parties waiting on each other's streams waits here (decision
800).

A caller cut off is taken as gone by the rule every
provider keeps
([What a caller holds](/docs/guides/streaming/#what-a-caller-holds)):
each Worker request with calls open, and each function object whose
code calls, renews a liveness lease every second (one Durable Object
per lease, one timer however many calls), and each call records its
lease. An object whose caller is cut off reads the lease when it next
loads, and from its alarm while it keeps elements for the caller; once
the lease has gone unrenewed 10 seconds, the call is fenced as on
Effect Cluster: a run is interrupted and its call forgotten, an
invocation is interrupted and its record collected, what was kept for
the caller is deleted in batches of at most 128 keys, each its own
write, and a turn waiting for room for it goes on. A caller that
reconnects within its lease keeps its call however long it was cut
off; one that comes back after the fence hears interruption. An end
answered while no caller is connected is kept in its object's storage
for 15 minutes, longer than a caller keeps reconnecting, so a late
reconnect, or one after another eviction, still hears it; an end a
caller took is not kept. A function call that has ended is forgotten in
writes of bounded size, tried again while the storage refuses them, and
is never run again for that. The Worker's acknowledgements go in one
request per object, sent again while the storage refuses them, and its
`fetch` keeps the request alive (`ctx.waitUntil`) until they are
answered, so pass `ctx` on if you wrap it. Ends an earlier deploy kept
without an expiry mark are collected once, by a scan from the object's
alarm. A caller that cannot reach its object for its mid-call bound,
60 s of time away (`MID_CALL_BOUND`), hears `Unavailable`
(`Unconfirmed`, `ran: true`), or interruption if it has had elements of
the call. The call, which the caller cannot reach to stop, goes on until
the caller's lease lapses, about 10 s later, and is then fenced
(`test/reconnect-bounds.mjs`'s RB-CF3). Past Cluster's own mid-call
bound a call may instead run to its end. Both keep the guarantee: a
call whose caller has gone may run to completion, its answer dropped.
Set another on `host`, at
most 15 minutes, the time an end is kept for a caller away
(`test/mid-call-bound.mjs`):

```ts
const hosted = host({ actors: [counter], midCallBound: "2 minutes" })
```

A turn that never awaits is limited on Cloudflare by the platform, not
by Shem: a Durable Object has 30 s of CPU time per request or message
by default, which `limits.cpu_ms` in the Wrangler configuration raises
to at most 5 minutes, and one that uses more is more likely to be
evicted and reset. Shem does not emulate the limit. An object evicted
for it is a lost object, and its callers are bounded by the mid-call
bound as above.

Each request a caller makes to open its call waits at most the
first-call bound (`START_BOUND`, 60 s) for the object's answer: twice
the 30 s an object may hold off its requests while it starts, after
which Cloudflare resets it. A reconnect waits at most what is left of
the mid-call bound. workerd itself ends no request to an object that
awaits without end, so without the bound such a caller would wait for
ever. Past the first-call bound the request is aborted and the caller
hears
`Unavailable` (`Unconfirmed`, `ran: true`: the Worker cannot tell
whether the object opened the call); the Worker's own `POST /call`
answers it 500 with the same body as `Http.handler`.
`Prefer: respond-async` with a `Trigger-At` header (alone, now)
hands the call to a function object, which keeps it in its storage with
its alarm and answers 202, so `Fn.client(F).triggerAt` through
`Http.provider` runs at its time after its caller has gone, and after a
restart. A time that is none, an argument that does not decode, or a
function that streams or receives is answered 400.

```ts
const env = ShemProvider.remote({ functions: [Price] }).pipe(
  Layer.provideMerge(Http.provider(workerUrl)))
const p = yield* Fn.client(Price)({ item: "tea" })      // POST /fn/price
yield* Fn.client(Price).triggerAt(new Date(at), { item: "tea" }) // kept
```

A submitted invocation's record (its elements and its end) is kept in its
actor's object, written with the snapshot that applies the invocation and
with each one that answers it, so a receipt outlives an eviction; a
re-attachment reads what is kept, then hears the rest. The record is
kept for `host`'s `receiptRetention` after its end (24 hours when left
out: `host({ actors, receiptRetention: "1 hour" })`), or for what its
submission asked (`Invocation.withRetention`, up to `host`'s
`maxReceiptRetention`, 7 days when left out); the object's alarm, which
reads only the marks of records due, deletes it then, with its
elements. An attach at or past the deadline fails with
`ReceiptNotFound`, 404 over HTTP, even before the alarm has run.
Records an earlier Shem version ended are not migrated: they get no
deadline. Shem had no release before this change. (Decided by: John.)

A caller that cancels the body or aborts the request interrupts the
invocation, on both forms, for methods that answer once and streaming ones,
and a re-attached caller its submitted invocation, whose record then keeps
that end (written with the snapshot that applies the interruption), so
every later attach ends interrupted at once.
The runtime delivers the abort under the `enable_request_signal`
compatibility flag, on by default from compatibility date 2026-11-17: the
Worker's request signal fires when its client disconnects, and the
object's when the Worker's fetch of it is aborted. With an earlier date,
add the flag, or a caller's going away leaves the invocation running.

## Workspaces and harnesses

A harness runs here: its model steps are streaming function calls. A
Worker has no shell, so a harness with a workspace uses `Workspace.files`,
whose files are the workspace object's storage. For a real shell, reach a
sandbox with `WorkspaceRemote`; see [Workspaces](/docs/guides/workspaces/).

## Limits

Some of these are platform limits, which stay; the rest are bugs being
fixed. [What differs between providers](/docs/providers/#what-differs-between-providers)
says which.

- A snapshot, or a large wire, is stored in chunks of at most 60,000
  characters; a write the storage still refuses drops the wire, and its
  caller hears interruption. A trigger no caller waits on is kept before
  its turn, as on memory and SQLite, so a turn the storage refuses is
  tried again, and the trigger is applied once.
- A sleep that would end past the start of 2189, as far as Cloudflare's
  alarms reach, never ends.

## Test

```sh
npm install && npm test   # type-check, esbuild bundle, then Miniflare
npm run properties        # the property suites
```

## See also

- [Providers](/docs/providers/)
- [HTTP](/docs/guides/http/)
