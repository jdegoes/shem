---
title: Idempotency
description: Every invocation carries an idempotency key; set one with withIdempotencyKey, read it in an implementation, and rely on derived keys for replays.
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
- `Http.provider` sends each call's key in that header. An
  `idempotency-key` among the headers you configure is dropped, because
  each call's own key goes there.

The Cloudflare Worker honors the header too. Behind Golem's router, keys
do not reach the actor. See [HTTP](/docs/guides/http/).

## Valid keys

Because a key must arrive unchanged as a header, `withIdempotencyKey`
refuses one that is:

- not a string, or empty;
- starting or ending with a space or tab;
- holding a control character, or a character past U+00FF.

:::tip[Pick keys from the domain]
Use a key that names the operation in your domain, such as an order
number, rather than a random value. Then a client that retries after a
lost response sends the same key, and the work happens once.
:::

## See also

- [Durability](/docs/guides/durability/)
- [Invocations](/docs/concepts/invocations/)
