---
title: Idempotency
description: Every invocation carries an idempotency key; a key you give makes an actor's method call, or a function call, one call, run once; read it in an implementation, and rely on derived keys for replays.
---

Shem delivers each message at least once, and durable providers re-send
unfinished requests after a restart. An **idempotency key** lets the
receiving side recognize a repeat. Every invocation carries one, so a
function with side effects can make them happen once.

```ts
yield* c.next().pipe(Idempotency.withIdempotencyKey("order-7"))
yield* Ch.runDrain(c.watch().pipe(                 // streams too
  Idempotency.withIdempotencyKey("w-1")))

// in an implementation:
const key = yield* Effect.service(Idempotency.IdempotencyKey)
```

## Where keys come from

The key is ambient, the Effect way:

- A caller sets it with `Idempotency.withIdempotencyKey(key)` around a
  call, an Effect or a streaming Channel.
- Without one, the provider mints a fresh key, so every invocation has a
  key.
- An implementation reads the current key from
  `Idempotency.IdempotencyKey`.

An implementation may ignore the key. One that calls an external service
passes it on, for example as that service's own idempotency header.

## The same key is the same call

A key you give makes a call of an actor's method one call, on every
provider (memory, SQLite, Effect Cluster, Cloudflare, Golem). The actor
keeps the call by (method, key) in its table of calls by key, a window
of the calls it ended most recently, written with the turn that ends
each one. `ShemProvider.CallTableBounds` bounds it: 1024 calls and 1 MiB
unless set, and a call whose elements and end pass 64 KiB is kept only
as "ran".

```ts
const c = Actor.client(Counter)({ start: 0 })
yield* c.next().pipe(Idempotency.withIdempotencyKey("order-7"))   // 1
yield* c.next().pipe(Idempotency.withIdempotencyKey("order-7"))   // 1 again
yield* c.next().pipe(Idempotency.withIdempotencyKey("order-8"))   // 2
```

The laws:

- **During the run:** a call with the same key attaches to the first. It
  hears what the call has emitted so far, then the rest, then its end.
  Nothing runs twice.
- **After the end:** within the window, a call with the same key hears
  the kept elements and the kept end, and nothing runs. A call kept as
  "ran" is answered `Unavailable` with reason `Unconfirmed`: it ran, and
  its end is not known. Nothing runs.
- **Past the window:** once evicted, the same key is a new call, and
  runs. A key you give carries no first-send time to compare with the
  window; an actor's own requests do (see [Derived keys](#derived-keys)).
- **Per method:** the same key on another method or another actor is
  another call. A submission (`.submit`) and a call with one key are one
  call.
- **Leaving:** a caller that attaches and leaves does not end the call.
  The call is interrupted only once its first caller and every attached
  one have left.

Only a key you give counts: `Idempotency.withIdempotencyKey`, an
`Idempotency-Key` header that is not empty, or the CLI's
`--idempotency-key`. The key an implementation runs under is passed on
to what it calls, but makes no two of its calls one: an implementation
that calls a method twice makes two calls.

A trigger with a key you give is a call of that key too: fire and
forget (`.trigger`, `Prefer: respond-async`) and a timed call
(`.triggerAt`, `Trigger-At`) when it fires.

```ts
const k = Idempotency.withIdempotencyKey("order-9")
yield* c.next.trigger().pipe(k)     // runs next once
yield* c.next.trigger().pipe(k)     // runs nothing
yield* c.next().pipe(k)             // the trigger's run: its end
```

- **Triggers:** two triggers with one key run the method once; a trigger
  with the key of a call kept runs nothing; a call with a trigger's key
  attaches to its run or hears its kept end.
- **Timers:** two timed calls with one key are two timers (each has its
  own id to cancel), and one call when they fire.

`TestRuntime` keeps the same laws. A key given to `invoke`, or by Effect
code through its `messageClient`, is kept while the actor's table holds
it (`rt.callTableBounds`, the providers' defaults unless set), however
far the runtime's clock moves:

```ts
const rt = new TestRuntime().register(counter)
rt.callTableBounds = { ...rt.callTableBounds, count: 1 }
const next = (k: string) => {
  rt.invoke(id, Counter.methods.next, undefined, k); rt.run()
}
next("k")                    // 1
rt.advance(48 * 3_600_000)
next("k")                    // 1: the kept end, two days on
next("k2")                   // 2: the window now holds k2 only
next("k")                    // 3: evicted, a new call
```

`rt.call(F, input, key?)` calls a function provided with `rt.provide`,
its end in the inbox. With a key, the same key while the call is queued
attaches to it, and after its end hears the kept end; without one, each
call runs.

To set the window on a provider:

```ts
Layer.provide(Layer.succeed(ShemProvider.CallTableBounds,
  { count: 4096, bytes: 8 * 1024 * 1024, endBytes: 64 * 1024 }))
```

A Cloudflare Worker and a Golem component build no Layer, so their
`host` takes the bounds as an option. Any bound left out keeps its
default:

```ts
const { ShemActor, worker } = host({ actors, callTableBounds: { count: 4096 } })
```

## Function calls

A function call with a key you give is one call per key too: an Effect
call (`Fn.client`, `.trigger`, `.triggerAt`), or an HTTP call of
`/fn/<name>` with an `Idempotency-Key`. So is a call an actor makes of a
function while it handles an invocation whose key was given (see
[Derived keys](#derived-keys)). The function's provider keeps a table of
calls by key per function, bounded by `ShemProvider.CallTableBounds` per
shard: one shard per function and calling scope (all keys an outside
caller gave share one; each calling actor has its own). A durable
provider writes each shard to its store. On the memory, SQLite, Effect
Cluster and Cloudflare providers today (on Cluster, an entity per shard,
[below its actors](/docs/providers/cluster/#a-functions-table-of-calls);
on Cloudflare, the function object that runs the shard's calls,
[below its function calls](/docs/providers/cloudflare/#a-functions-table-of-calls));
Golem's table for functions is still to come.

```ts
const Charge = Fn.define("charge", {
  argument: { order: Schema.String },
  result: Schema.String,
  replay: "unsafe"           // provisional name
})
const charge = Fn.client(Charge)
const k = Idempotency.withIdempotencyKey("o-7")
yield* charge({ order: "o-7" }).pipe(k)     // runs
yield* charge({ order: "o-7" }).pipe(k)     // the kept end
```

A run that calls itself with its own key is ended, not left waiting:

```ts
const Again = Fn.define("again", {
  argument: { n: Schema.Number },
  result: Schema.String
})
const again = Fn.implement(Again)(({ n }) => Effect.gen(function* () {
  const own = yield* Idempotency.IdempotencyKey
  // Unavailable, CallCycle: chain ['function again (key "o-8")', the same]
  const inner = yield* Effect.exit(Fn.client(Again)({ n }).pipe(
    Idempotency.withIdempotencyKey(own!)))
  return Exit.isSuccess(inner) ? "ran" : "cycle"
}))
```

The laws, per shard:

- **During the run:** the same key attaches to the running call, and
  hears what it has emitted so far, then the rest and its end.
- **Its services are its host's:** the run is shared (callers attach
  to it, it outlives its first, and after a crash it may run again
  with no caller), so it runs with its host's services, never a
  caller's: its implementation's build context, a client of every
  function its host hosts, its own and its siblings' included, and
  every actor its host hosts, registered or not. A service only its
  caller provides is not there; give the function what it needs in
  its Layer. A call without a key runs in its caller's fiber and keeps
  its caller's services.
- **Its own key, from inside:** a call the run makes itself, while it
  runs, with its own function and key (from its own code or a fiber it
  forked; directly, or through `ShemProvider.remote`, which reaches the
  same table on every provider), would attach to itself and wait for
  ever. It ends at once
  instead: `Unavailable` with reason `CallCycle`, `ran: true`, its
  `chain` naming the run and back to it. The run goes on. A run that
  another run called is its own run here. A cycle through other parties
  (a run calling another function or an actor that calls it back with
  its key) is not detected on any provider, and waits: no call carries
  the runs it is made inside, and Shem detects only what every provider
  can see exactly.
- **After the end:** within the window, the same key hears the kept
  elements and end, and nothing runs. An end over `endBytes` is kept as
  "ran", and answered `Unavailable` with reason `Unconfirmed`.
- **Record before send:** a call's end is recorded in the table, and
  written, before it is sent to anyone. A crash between the two leaves
  it kept, and the resend after the restart hears it. A record the store
  refuses is not kept, so the end is withheld and its callers hear
  `Unconfirmed`.
- **Watermark:** an actor's resend first sent at or below the first send
  of the newest call the shard evicted, whose key the shard no longer
  holds, is `Unconfirmed`, and nothing runs. A key an outside caller
  gave carries no first send, so the watermark never refuses it.
- **Replay:** after a crash mid-run, a function safe to repeat (the
  default) runs again for the resend. One declared `replay: "unsafe"`
  has its start recorded, and written, before it runs: the resend finds
  it and is `Unconfirmed`, and the function never begins a second time.
- **A crash is an end too:** a run that crashes, or whose result, error
  or element its Schema refuses to encode, is reported once and ends
  interrupted. That end is recorded like any other, so the same key
  later hears the same interruption, and nothing runs again.
- **A run its callers left did not end:** once every caller of a run
  has gone away, the run is interrupted and nothing of it is recorded.
  The same key later runs it again, or, for a function declared
  `replay: "unsafe"`, whose start is recorded, hears `Unconfirmed`.

A resend after a restart is the calling actor's next run of the call:
the kept end comes under the run that produced it, so an actor that
heard some of its elements hears the rest and the end, each once. The
run's number is saved in the actor's snapshot before the resend goes;
if the store refuses that save, nothing is sent until the next restart,
so two runs never share a number.
Without a key you give, a function call runs every time; so does a call
an implementation makes under its own key.

## Derived keys

Requests an actor makes while it handles an invocation get keys derived
from that invocation's key, its method, and how many requests it made
before. So:

- a replay of the actor's turns derives the same keys;
- two methods invoked with one given key are two calls (decision 714),
  and their requests have keys of their own, so a callee never answers
  one method's request with the other's result;
- a call retried with the same key derives the same keys below it;
- a request re-sent after a restart carries the key it had before.

Each request an actor makes of another actor, or of a function, is one
call per key at the callee, scoped by the actor that makes it. The
caller keeps the time it first sent the request and sends it again with
every resend. Under that:

- **A resend after the end:** a restart's resend of a request whose call
  has ended hears the kept end, and nothing runs again.
- **Past the window:** a request first sent before the newest call the
  callee has evicted may be one it evicted. It hears `Unavailable` with
  reason `Unconfirmed`, and never runs.
- **Clocks:** callers' clocks may differ. That can only make a call
  `Unconfirmed` that need not be, never run one twice.
- **Implementation keys:** a request derived from a key an
  implementation runs under but was not given is not one per key: two
  calls under it each run.

The chain holds all the way down: a key given at the edge of your system
reaches every function the resulting work calls, each with its own
deterministic key.

`Idempotency.derive(base, ...parts)` is the derivation. Use it in an
implementation that makes several external calls of its own, so each gets
a stable key:

```ts
const charge = Fn.implement(Charge)(({ amount }) => Effect.gen(function* () {
  const key = yield* Effect.service(Idempotency.IdempotencyKey)
  const first = Idempotency.derive(key ?? "", "authorize")
  const second = Idempotency.derive(key ?? "", "capture")
  // send each to the payment API as its idempotency key
}))
```

## Retries reuse the key

`Policy.retry` retries a failed call, each attempt with a key derived from
the call's own. See [Policies](/docs/guides/policies/).

## Over HTTP

A key travels as the `Idempotency-Key` header:

- `Http.handler` makes an incoming `Idempotency-Key` header the
  invocation's key.
- `Http.provider` sends a key you gave in that header, and one you did
  not give (a fresh or an implementation's key) as `Shem-Key`, which
  names the invocation and dedupes nothing. An `idempotency-key` or
  `shem-key` among the headers you configure is dropped, because each
  call's own key goes there.

The Cloudflare Worker and Golem's router honor the header too. See
[HTTP](/docs/guides/http/).

## Valid keys

Because a key must arrive unchanged as a header, `withIdempotencyKey`
refuses one that is:

- not a string, or empty;
- starting or ending with a space or tab;
- holding a control character, or a character past U+00FF.

:::tip[Pick keys from the domain]
Use a key that names the operation in your domain, such as an order
number, rather than a random value. Then a client that retries after a
lost response sends the same key, and hears the first call's end: the
work happens once.
:::

## See also

- [Durability](/docs/guides/durability/)
- [Invocations](/docs/concepts/invocations/)
