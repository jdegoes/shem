---
title: Idempotency
description: Every invocation carries an idempotency key; a key you give makes an actor's method call one call, run once; read it in an implementation, and rely on derived keys for replays.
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
provider (memory, SQLite, Effect Cluster, Cloudflare, Golem). The first
call with the key is kept by (actor, method, key) for the receipt
retention (`ShemProvider.ReceiptRetention`, 24 hours unless set; a
submission's `Invocation.withRetention`).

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
- **After the end:** a call with the same key hears the kept elements and
  the kept end, and nothing runs.
- **Past the retention:** the same key is a new call, and runs.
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
that calls a method twice makes two calls. Triggers (fire and forget,
`Trigger-At`) and function calls are not deduplicated by the key.

`TestRuntime` keeps the same laws. A key given to `invoke`, or by Effect
code through its `messageClient`, is kept for `rt.receiptRetention`
(milliseconds, 24 hours unless set) on the runtime's own clock, so a
test can check both sides of the retention with `advance`:

```ts
const rt = new TestRuntime().register(counter)
rt.receiptRetention = 1000
rt.invoke(id, Counter.methods.next, undefined, "k"); rt.run()   // 1
rt.advance(999)
rt.invoke(id, Counter.methods.next, undefined, "k"); rt.run()   // 1: the kept end
rt.advance(1)
rt.invoke(id, Counter.methods.next, undefined, "k"); rt.run()   // 2: a new call
```

## Derived keys

Requests an actor makes while it handles an invocation get keys derived
from that invocation's key and how many requests it made before. So:

- a replay of the actor's turns derives the same keys;
- a call retried with the same key derives the same keys below it;
- a request re-sent after a restart carries the key it had before.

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
