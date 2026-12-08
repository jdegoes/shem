---
title: Clients
description: How Effect code reaches actors and functions in Shem, through client factories, calls, triggers, schedules and actor ids.
---

A **client** is how Effect code calls a running actor or a function. You get
one from a definition, and its calls are typed from that definition: each
method is an Effect, or a Channel if it streams.

```ts
const program = Effect.gen(function* () {
  const c = Actor.client(Counter)({ start: 0 }) // the actor for this argument
  const fresh = yield* Actor.create(Counter)({ start: 0 }) // a new actor
  yield* c.next()                                       // an Effect
  yield* c.add.trigger({ by: 5 })                       // fire and forget
  yield* c.add.schedule(new Date(Date.now() + 1000), { by: 1 })
  const p = Fn.client(Price)
  yield* p({ item: "tea" })
})
```

## Client factories

| I want | Call | Gives |
| --- | --- | --- |
| the one actor for an argument | `Actor.client(D)(argument)` | a client |
| a new actor | `Actor.create(D)(argument)` | an Effect of a client |
| an actor whose id I have | `Actor.attach(D)(id)` | a client |
| the id for an argument (no call) | `Actor.upsert(D)(argument)` | an id |
| a function | `Fn.client(F)` | a client |
| a submitted invocation back | `Invocation.attach(D)(receipt)` | a call |

`Actor.client` is an **upsert**: it gives the one actor of `D` for that
constructor argument, created on first use. Equal arguments give the same
actor, however their JSON is spelled. `Actor.create` makes a fresh actor
each time. A singleton, an actor without `make`, is `Actor.client(D)()`.

Clients are values: `Actor.client` and `Actor.attach` need no `yield*`,
because they do nothing until a call is made. A call needs the provider
and the actor to be available (`Actor.ClientNeeds<D>`), so the
requirement appears where the call is made, and the actor is started (an
upsert's created) on its first call. `Actor.create` stays an Effect,
because it makes an actor. A client made in one place may be called in
another, as long as the call runs where the provider is.

A function's client, `Fn.client(F)`, is a value: it needs no `yield*`.
Its calls need `F` to be available (`Effect<result, error,
Fn.Available<F>>`), so the requirement appears where a call is made. It
carries `F`'s Schemas (`client.schemas`) and description, which is what
a model needs to use it as a tool. Clients compose into new clients
(`Fn.andThen`, `Fn.zip`, ...), and a client implements a definition:
see [Composing functions](/docs/guides/composing-functions/).

## Calls

A client has one call per method:

- an `Effect<result, error>` for a method that streams nothing;
- a `Channel<yields, error, result, receives>` for one that streams.

Run a streaming call with `effect/Channel`, for example
`Ch.runForEach(c.watch(), show)`, `Ch.runCollect` or `Ch.runDrain`.

Calls that are one value also have:

- `trigger(argument)`: send it and do not wait (fire and forget).
- `schedule(date, argument)`: send it at a time.

Every actor method's call, streaming or not, has `submit(argument)`: it
starts a durable invocation and gives its receipt, which
`Invocation.attach` turns back into a call.

A trigger is kept in the store until its actor has applied it, so one
acknowledged before a restart is applied after it.

## Actor ids

An **actor id** names one concrete actor, local or remote. `Actor.idOf(c)`
gives a client's id. An id from `Actor.upsert`, `Actor.create` or
`Actor.idSchema` carries its definition, so a client built from it is
typed.

Ids are data. To keep one across a restart, encode it with its Schema:

```ts
const IdJson = Schema.fromJsonString(Actor.idSchema(Counter))
const saved = Schema.encodeSync(IdJson)(Actor.idOf(c))
// later, in any process sharing the provider
const c2 = Actor.attach(Counter)(Schema.decodeSync(IdJson)(saved))
```

## Requirements

A client needs its definition **available**: a requirement in the
program's type, `Actor.Available<D>` or `Fn.Available<F>`. Local
implementations meet it (`ShemProvider.host`, `Fn.implement`), and so does
the provider for definitions implemented elsewhere
(`ShemProvider.remote`). A program with an unmet requirement does not
compile.

## Two forms

An actor's interface has two equivalent forms. The **method form** is a
record, one function per method, as above. The **message form** is the
union of its messages, each carrying its method's signature, so the two
translate losslessly.

`Actor.messages(D)` gives the message constructors, and
`Actor.messageClient(D)(client)` gives the message form of a client;
`Actor.methodClient` gives the method form. See
[Turns](/docs/concepts/turns/#two-forms).

:::note
A call checks its argument against the definition when it runs. A call
scheduled at an Invalid Date is a defect.
:::

## See also

- [Running](/docs/guides/running/) covers hosting and the provider.
- [HTTP](/docs/guides/http/) calls actors from outside Effect.
