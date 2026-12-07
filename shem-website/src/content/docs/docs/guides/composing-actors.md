---
title: Composing actors
description: Compose actors' methods with functions through Actor.fn, and implement a function by a method with Actor.provide, with the laws each keeps.
---

An actor's method is a function of two things: the actor it goes to, and
its argument. `Actor.fn` makes that function a definition, so every
[function operator](/docs/guides/composing-functions/) composes actors'
methods with functions. `Actor.provide` goes the other way, and
implements a function by a method.

## A method as a function

```ts
import { Schema } from "effect"
import { Actor, Fn } from "shem"

const Add = Actor.fn(Counter, "add")    // the function "counter.add"
const add = Fn.implement(Add)()         // a Layer needing a provider and Counter

const call = yield* Fn.client(Add)
yield* call({ to: counterId, argument: { n: 2 } })
```

`Actor.fn(D, "m")` is a function named `d.m`, after the actor and the
method. Its argument is `{ to, argument }`: the actor's id, and the
method's argument. Its result and error are the method's. It is a
[composite](/docs/guides/composing-functions/), so `Fn.implement(F)()`
derives its implementation, which needs `ShemProvider` and the actor to
be available, hosted here or reached remotely.

Because the argument names the actor, the function needs no name of its
own. To fix the actor, compose with `Fn.mapInput`:

```ts
const AddToA = Fn.mapInput(Add, Schema.Number,
  (n) => ({ to: a, argument: { n } }), { name: "add-to-a" })
const Both = Fn.zip(GetA, GetB)         // two actors' counts, asked at once
```

## A function by a method

```ts
const deposit = Actor.provide(Deposit, Counter, "add", counterId)
const routed = Actor.provide(Routed, Counter, "add",
  (x) => (x.who === "a" ? a : b))
```

`Actor.provide(F, D, "m", to)` implements function `F` by method `m`, as
`Layer.provide` provides a service. Each call of `F` is a call of `m` on
the actor that `to` names. `to` is an id, or a function from the
argument to one, which routes each call, as for sharding. The Layer
provides `F` and needs `ShemProvider` and the actor.

The types require that the method serves the function:

- `F`'s argument is one `m` takes, since arguments are contravariant.
- `m`'s result and error are ones `F` may answer, since results and
  errors are covariant.
- The id names the actor `D`, not another.

## The laws

- `Fn.client(Actor.fn(D, "m"))({ to, argument })` behaves as
  `Actor.attach(D)(to).m(argument)`, on success, on error and on
  interruption, and leaves the actor in the same state.
- A call of a function `Actor.provide` implements behaves as the same
  call of the method, at the actor the route chooses.

The tests compare each with the actor's own client.

## Limits

- A streaming method is refused, at compile time and when the operator
  is called, as every function operator refuses a streaming function.
- A definition typed as a union of actors has no single client, so it
  has no method as a function either.

## See also

- [Composing functions](/docs/guides/composing-functions/) for the
  operators that compose the functions these give.
- [Clients](/docs/concepts/clients/) for an actor's client, which these
  behave as.
- [Tools and MCP](/docs/guides/tools/) for `Actor.tool`, a method given
  to a model.
