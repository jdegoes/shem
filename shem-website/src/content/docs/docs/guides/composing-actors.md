---
title: Composing actors
description: Join actors' clients in unions with Actor.taggedUnion, make a client of a method with Actor.fn to compose it with functions, and implement a function by a method, with the laws each keeps.
---

Actors compose in two ways. They join in unions, and their
methods compose with functions. An actor's method is a function of two
things: the actor it goes to, and its argument. `Actor.fn` makes that
function a [client](/docs/concepts/clients/), so every [function
operator](/docs/guides/composing-functions/) composes actors' methods
with functions, and `Fn.implement` implements a function's definition
with the result.

## A method as a function

```ts
import { Schema } from "effect"
import { Actor, Fn } from "shem"

const add = Actor.fn(Counter, "add")    // a client: { to, argument } in
yield* add({ to: counterId, argument: { by: 2 } })  // needs a provider and Counter
```

`Actor.fn(D, "m")` is a client whose argument is `{ to, argument }`:
the actor's id, and the method's argument. Its result and error are the
method's, and its Schemas are built from the method's and the actor's
id Schema. Its calls need `ShemProvider` and the actor to be available,
hosted here or reached remotely.

Because the argument names the actor, the client is anonymous, like a
composite. To fix the actor, compose with `Fn.mapInput`:

```ts
const addToA = Fn.mapInput(add, Schema.Number,
  (n) => ({ to: a, argument: { by: n } }))
const next = Actor.fn(Counter, "next")
const nextOf = (id: typeof a) =>
  Fn.mapInput(next, Schema.Void, () => ({ to: id, argument: undefined }))
const both = Fn.zip(nextOf(a), nextOf(b))   // two actors' counts, at once
```

## A function by a method

A method's client, composed, is an implementation of a function:

```ts
const deposit = Fn.implement(Deposit)(Fn.mapInput(add,
  Schema.Struct({ by: Schema.Number }), (x) => ({ to: counterId, argument: x })))
const routed = Fn.implement(Routed)(Fn.mapInput(add, RoutedArgument,
  (x) => ({ to: x.who === "a" ? a : b, argument: { by: x.n } })))
```

Each call of `Deposit` is a call of `add` on the actor the argument
routes to, as for sharding. The Layer provides `Deposit` and needs
`ShemProvider` and the actor. The types require that the method fits
the function, as for any client that implements a definition:

- the function's argument is one the client takes, since arguments are
  contravariant;
- the method's result and error are ones the function may answer, since
  results and errors are covariant;
- the id names the actor `D`, not another.

## Unions of actors

```ts
const desk = Actor.taggedUnion({
  till: Actor.fromId(Till)(tillId), stock: Actor.fromId(Stock)(stockId) })
yield* desk["till.pay"]({ amount: 3 })        // Till's pay, at tillId
Actor.cases(desk)                             // the two clients, back
```

`Actor.taggedUnion({ a: ca, b: cb })` joins actors' clients. It has one
call `a.m` for each part `a` and each of its methods `m`. A message of
the union is a message of one part, so the union's messages are the sum
of its parts' messages, and its client is the record of their clients.

A union is **client-side** and anonymous. It has no name, no id of its own
and nothing hosted or deployed: it is its parts, routed. Composing actors
this way costs nothing, just as composing two functions does not deploy
a third.

- Each call goes to the actor its part's client names, and needs what
  that client's calls need.
- Its state is the record of its parts' states, each held by its part.
  No message spans two parts, so each call is as atomic as the part's.
- Each part stays itself. Other unions of the same actor, and its own
  client, see the same state. A part that hands out its own id hands out
  its own.
- Parts may be unions.
- A part's key may not be empty or hold ".", which joins tags.

## The laws

- `Actor.fn(D, "m")({ to, argument })` behaves as
  `Actor.fromId(D)(to).m(argument)`, on success, on error and on
  interruption, and leaves the actor in the same state.
- A call of a function implemented by a method's client behaves as the
  same call of the method, at the actor the route chooses.
- A union's `a.m` behaves as part `a`'s `m`, and leaves the same state.
- `Actor.cases(Actor.taggedUnion(r))` gives back `r`.
- The empty union is the unit: no calls.
- Nesting is associative up to renaming: `{ x: { a, b }, c }` behaves as
  `{ a, b, c }`, with tag `x.a.m` for `a.m`.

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
