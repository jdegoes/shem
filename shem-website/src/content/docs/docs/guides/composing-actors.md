---
title: Composing actors
description: Join actors in virtual unions with Actor.taggedUnion, make a client of a method with Actor.fn to compose it with functions, and implement a function by a method, with the laws each keeps.
---

Actors compose in two ways. They join in virtual unions, and their
methods compose with functions. An actor's method is a function of two
things: the actor it goes to, and its argument. `Actor.fn` makes that
function a [client](/docs/concepts/clients/), so every [function
operator](/docs/guides/composing-functions/) composes actors' methods
with functions, and `Fn.implement` materializes the result as a
function.

## A method as a function

```ts
import { Schema } from "effect"
import { Actor, Fn } from "shem"

const add = Actor.fn(Counter, "add")    // a client: { to, argument } in
yield* add({ to: counterId, argument: { n: 2 } })   // needs a provider and Counter
```

`Actor.fn(D, "m")` is a client whose argument is `{ to, argument }`:
the actor's id, and the method's argument. Its result and error are the
method's, and its Schemas are built from the method's and the actor's
id Schema. Its calls need `ShemProvider` and the actor to be available,
hosted here or reached remotely.

Because the argument names the actor, the client is anonymous, like any
composite. To fix the actor, compose with `Fn.mapInput`:

```ts
const addToA = Fn.mapInput(add, Schema.Number,
  (n) => ({ to: a, argument: { n } }))
const both = Fn.zip(getA, getB)         // two actors' counts, asked at once
```

## A function by a method

A method's client, composed, is an implementation of a function:

```ts
const deposit = Fn.implement(Deposit)(Fn.mapInput(add,
  Schema.Struct({ n: Schema.Number }), (x) => ({ to: counterId, argument: x })))
const routed = Fn.implement(Routed)(Fn.mapInput(add, RoutedArgument,
  (x) => ({ to: x.who === "a" ? a : b, argument: { n: x.n } })))
```

Each call of `Deposit` is a call of `add` on the actor the argument
routes to, as for sharding. The Layer provides `Deposit` and needs
`ShemProvider` and the actor. The types require that the method serves
the function, as for any materialized client:

- the function's argument is one the client takes, since arguments are
  contravariant;
- the method's result and error are ones the function may answer, since
  results and errors are covariant;
- the id names the actor `D`, not another.

## Virtual unions of actors

```ts
const Desk = Actor.taggedUnion({ till: Till, stock: Stock }, { name: "desk" })
const desk = yield* Actor.attach(Desk)({ till: tillId, stock: stockId })
yield* desk["till.pay"]({ amount: 3 })        // Till's pay, at tillId
Actor.cases(Desk)                             // { till: Till, stock: Stock }
```

`Actor.taggedUnion({ a: A, b: B }, { name })` has one method `a.m` for
each part `a` and each of its methods `m`. A message of the union is a
message of one part, so the union's messages are the sum of its parts'
messages, and its client is the record of their clients.

A union is **virtual**. Nothing of its own is hosted or deployed, and
`ShemProvider.host` refuses it: it is its parts, routed. Composing
actors this way costs nothing, just as composing two functions does not
deploy a third.

- Its id is the record of its parts' ids, with the Schema
  `Actor.idSchema(Desk)`. `Actor.attach` attaches each part at its own
  id.
- Its state is the record of its parts' states, each held by its part.
  No message spans two parts, so each call is as atomic as the part's.
- Each part stays itself. Other unions of the same actor, and its own
  client, see the same state. A part that hands out its own id hands out
  its own.
- Parts may be unions. `Actor.fn(Desk, "till.pay")` takes a union's
  method, and its `to` is the union's ids.
- A part's key may not be empty or hold ".", which joins tags.

## The laws

- `Actor.fn(D, "m")({ to, argument })` behaves as
  `Actor.attach(D)(to).m(argument)`, on success, on error and on
  interruption, and leaves the actor in the same state.
- A call of a function implemented by a method's client behaves as the
  same call of the method, at the actor the route chooses.
- A union's `a.m` behaves as part `a`'s `m` at the union's `ids.a`, and
  leaves the same state.
- `Actor.cases(Actor.taggedUnion(r))` gives back `r`.
- The empty union is the unit: no methods, and an empty client.
- Nesting is associative up to renaming: `{ x: { a, b }, c }` behaves as
  `{ a, b, c }`, with tag `x.a.m` for `a.m` and ids re-nested to match.

The tests compare each with the actor's own client.

## Limits

- A streaming method is refused, at compile time and when the operator
  is called, as every function operator refuses a streaming function.
- A definition typed as a TypeScript union of two definitions
  (`c ? A : B`) has no single client, so it has no method as a function
  either. This is unrelated to `Actor.taggedUnion`.
- A union of actors cannot yet be given to a model as tools
  (`Actor.tools`). Use its parts, or `Actor.fn` of its method.

## See also

- [Composing functions](/docs/guides/composing-functions/) for the
  operators that compose the clients these give.
- [Clients](/docs/concepts/clients/) for an actor's client, which these
  behave as.
- [Tools and MCP](/docs/guides/tools/) for `Actor.tool`, a method given
  to a model.
