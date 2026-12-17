---
title: Clients
description: What a client is in Shem, a value you call that carries its Schemas and composes, and how to get one for an actor or a function.
---

A **client** is a value you call. Each of its calls is typed from a
definition: an Effect, or a Channel if it streams. A call reaches an actor
or a function where it is implemented, here or in another process, and
needs it to be available where the call runs. Making a client does
nothing until a call is made, except `Actor.create`, which makes an actor.

There are two kinds. A **function client** is itself a call: `Fn.client(F)`,
or one built from others. An **actor client** has one call per method of
an actor: `Actor.client`, `Actor.fromId`, `Actor.create`.

```ts
const program = Effect.gen(function* () {
  const c = Actor.client(Counter)({ start: 0 }) // the actor for this argument
  const fresh = yield* Actor.create(Counter)({ start: 0 }) // a new actor
  yield* c.next()                                       // an Effect
  yield* c.add.trigger({ by: 5 })                       // fire and forget
  yield* c.add.triggerAt(new Date(Date.now() + 1000), { by: 1 })
  const p = Fn.client(Price)
  yield* p({ item: "tea" })
})
```

Because a client is a value, it can be passed around and composed:

- a function client carries its Schemas (`client.schemas`) and
  description, which is what a model needs to use it as a tool once it
  is named (`Fn.tool`);
- function clients compose into new function clients, **composites**,
  with `Fn.andThen`, `Fn.zip` and the other function operators;
  `Actor.fn(D, "m")` makes a function client of an actor's method, so
  methods compose too;
- a function client can implement a function's definition, which gives a
  composite an address;
- actor clients join in unions, with `Actor.taggedUnion`;
- a function client, or one actor's client, can be intercepted.

[How the pieces fit](/docs/concepts/pieces/) relates clients to
definitions and implementations.

## Getting a client

| I want | Call | Gives |
| --- | --- | --- |
| the actor for an argument | `Actor.client(D)(argument)` | an actor client |
| a new actor | `Actor.create(D)(argument)` | an Effect of one |
| an actor whose id I have | `Actor.fromId(D)(id)` | an actor client |
| the id for an argument (no call) | `Actor.idFor(D)(argument)` | an id |
| a function | `Fn.client(F)` | a function client |
| an actor's method, as a function | `Actor.fn(D, "m")` | a function client |
| function clients composed | `Fn.andThen`, `Fn.zip`, ... | a function client |
| actors' clients, joined | `Actor.taggedUnion({ a, b })` | a union of them |
| a client, intercepted | `Fn.intercept`, `Actor.intercept` | the same kind |
| a submitted call | `Invocation.attach(D)(receipt)` | an Effect of a call |
| a submitted call, stopped | `Invocation.cancel(D)(receipt)` | how it ended |

`Actor.client` gives **the actor for an argument** (get-or-create): the
one actor of `D` for that constructor argument, created on its first
call. Equal arguments give the same actor, however their JSON is
spelled. `Actor.create` makes a fresh actor each time, so it is an Effect
you `yield*`, as is `Invocation.attach`.
A singleton, an actor without `make`, is `Actor.client(D)()`.

## Calls

A client has one call per method (a function's client is itself the
call):

- an `Effect<result, error, R>` for a method that streams nothing;
- a Channel of its emits, error, result and receives for one that
  streams, with the same `R` as its environment (Effect's seventh
  Channel parameter).

`R` is what the call requires, below. Run a streaming call with
`effect/Channel`, for example `Ch.runForEach(c.watch(), show)`,
`Ch.runCollect` or `Ch.runDrain`.

Calls that are one value also have:

- `trigger(argument)`: send it and do not wait (fire and forget).
- `triggerAt(date, argument)`: send it at a time.

Every actor method's call, streaming or not, has `submit(argument)`: it
starts a durable invocation and gives its receipt, which
`Invocation.attach` turns back into a call. An intercepted client's calls
have no `submit`, since the interceptor is not part of the invocation.

A trigger is kept in the store until its actor has applied it, so one
acknowledged before a restart is applied after it.

## What a call requires

The client itself requires nothing; its calls do, so the requirement
appears where a call is made:

- a function's call requires the function to be **available**:
  `Fn.AvailableOf<Fn.SignatureOf<typeof F>>`;
- an actor's call requires the provider and the actor to be available:
  `Actor.ClientRequirements<typeof D>`, which is
  `ShemProvider | Actor.AvailableOf<typeof D>`. The actor is started
  (created if absent) on its first call.

Availability is **evidence** that an implementation backs the
definition where the call runs. Local implementations provide it
(`ShemProvider.host`, `Fn.implement`), and so does the provider for
definitions implemented elsewhere (`ShemProvider.remote`). A program
with an unmet requirement does not compile. A client made in one place
may be called in another, as long as the call runs where its
requirements are met; a function client's requirements can be bound
first with `Fn.provide`.

## Actor ids

An **actor id** names one concrete actor, local or remote. `Actor.idOf(c)`
gives a client's id. An id from `Actor.idFor`, `Actor.create` or
`Actor.idSchema` carries its definition, so a client built from it is
typed.

Ids are data. To keep one across a restart, encode it with its Schema:

```ts
const IdJson = Schema.fromJsonString(Actor.idSchema(Counter))
const saved = Schema.encodeSync(IdJson)(Actor.idOf(c))
// later, in any process sharing the provider
const c2 = Actor.fromId(Counter)(Schema.decodeSync(IdJson)(saved))
```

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
Inside an actor's handlers, `request.<call>(…)` and `trigger.<call>(…)` are
something else: they build requests, which are outputs of a turn, not
client values. See
[Calls and modes](/docs/concepts/calls-and-modes/#making-requests).
:::

:::note
A call checks its argument against the definition when it runs. A
`triggerAt` at an Invalid Date is a defect.
:::

## See also

- [How the pieces fit](/docs/concepts/pieces/) for composites,
  client-side and server-side, and implementing a definition with a
  client.
- [Composing functions](/docs/guides/composing-functions/) and
  [Composing actors](/docs/guides/composing-actors/) for the operators.
- [Tools](/docs/guides/tools/) for a client given to a model.
- [Policies and interception](/docs/guides/policies/) for intercepting a
  client.
- [Running](/docs/guides/running/) covers hosting and the provider.
- [HTTP](/docs/guides/http/) calls actors from outside Effect.
