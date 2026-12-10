---
title: Composing functions
description: Build new clients from others with Fn.andThen, orElse, race, zip, map, mapInput, taggedUnion and provide, each with the laws it keeps, and implement a definition with one.
---

A composition operator takes clients and gives a new client: a
**composite**. A [client](/docs/concepts/clients/) is a value: you call
it, and the call needs its function to be available. A composite is
the same kind of value. Its Schemas come from its parts, and its calls
need what its parts' calls need.

```ts
import { pipe } from "effect/Function"
import { Fn } from "shem"

const parse = Fn.client(Parse), price = Fn.client(Price)
const quote = Fn.andThen(parse, price)        // parse, then price the item
const piped = pipe(parse, Fn.andThen(price))  // the same, piped

yield* quote({ text: "tea" })                 // needs Parse and Price available
```

A composite is **client-side**: nothing is deployed and nothing is
named ([How the pieces fit](/docs/concepts/pieces/) defines client-side
and server-side).
It runs where it is called, and each part runs wherever it is
implemented, here or in another process.

## Implementing a definition with a composite

To give a composite a name that others can call, as an RPC function or
from an actor, implement a definition with it:

```ts
const Quote = Fn.define("quote", {
  argument: { text: Schema.String },
  result: Schema.Number,
  error: Schema.Literals(["unparseable", "unknown item"])
})
const quoteFn = Fn.implement(Quote)(quote)    // a Layer needing Parse and Price
```

A client is an implementation, because it takes an argument and gives
an Effect. The types check that it fits the definition: its argument
must be accepted, and its result and error must be ones the definition
may answer. The Layer needs what the composite's calls need.

## The operators

Each operator is named after the Effect operator it behaves like.

| Operator | Like | What it does |
| --- | --- | --- |
| `Fn.andThen(f, g)` | `Effect.andThen` | f, then g on f's result |
| `Fn.orElse(f, g)` | `Option.orElse` | f; if it fails, g on the same argument |
| `Fn.race(f, g)` | `Effect.race` | both at once; the first success answers |
| `Fn.zip(f, g)` | `Effect.zip` | both at once; the result is `[a, b]` |
| `Fn.map(f, schema, h)` | `Effect.map` | f, then a pure `h` on its result |
| `Fn.mapInput(f, schema, h)` | `Sink.mapInput` | a pure `h`, then f |
| `Fn.taggedUnion({ k: f })` | `Schema.TaggedUnion` | a choice, by tag |
| `Fn.cases(u)` | | a tagged union's parts, back |
| `Fn.provide(f, context)` | `Effect.provide` | f's calls, run in `context` |

Every operator is dual, like Effect's: `Fn.race(f, g)` or
`pipe(f, Fn.race(g))`. Composites nest freely, inline or piped. Every
composite has `trigger` and `triggerAt`, as `Fn.client` does.

## Errors and interruptions

- `andThen` fails with either part's error and skips g when f fails.
- `orElse` falls back on f's *error* only: an interrupted f leaves the
  composite interrupted. After a fallback, the composite fails with g's
  error, if g fails.
- `race` waits while one part may still succeed: an early failure does
  not end it. When one succeeds, the other is interrupted. When both
  fail, the part that fails last gives the error. When both are
  interrupted, so is the composite.
- `zip` ends at its first failure, which interrupts the other part.
- `map` and `mapInput` pass f's error through unchanged.

## The laws

The tests check these by comparing outcomes, and which parts ran, on
success, on each error and on interruption.

- `andThen` is associative, `andThen(andThen(f, g), h)` behaves as
  `andThen(f, andThen(g, h))`, and it has an identity.
- `orElse` is associative. `orElse(f, f)` is *not* `f`: the fallback
  is a second call, so f runs twice.
- `race` gives the same outcome whichever part comes first.
- `zip` is associative up to the tuple's shape: `[[a, b], c]` against
  `[a, [b, c]]`.
- `map` with the identity changes nothing, and two maps are one map of
  the composed functions. `mapInput` keeps the same laws, applied in
  reverse order.
- `Fn.cases(Fn.taggedUnion(r))` gives back `r`'s clients.
- Implementing a definition with a composite changes nothing: with
  `Fn.implement(F)(c)` provided, `Fn.client(F)`'s calls behave as `c`'s.

## Choosing among functions

`taggedUnion` gives one client whose argument names a case and carries
that case's argument. Given to a model as one tool, it lets the model
choose:

```ts
const lookup = Fn.taggedUnion({
  price: Fn.client(Price), stock: Fn.client(Stock) })
yield* lookup({ _tag: "price", argument: { item: "tea" } })   // as price would
```

## Carrying a context

A client's calls need their functions where they are *called*. Code
that gets a client in one context and calls it in another, such as a
request handler built once, can bind the context first:

```ts
const ctx = yield* Effect.context<Fn.AvailableOf<Fn.SignatureOf<typeof Price>>>()
const bound = Fn.provide(price, ctx)          // its calls need nothing
```

## What the types check

- The parts must fit. In `andThen`, f's result must be g's argument.
  `orElse` and `race` need the same argument and result. `zip` needs
  the same argument. A part that does not fit is a compile error,
  inline or piped.
- A composite's calls need its parts. Running one without them is the
  usual compile error, `'FnAvailable<"price", ...>' is not assignable
  to type 'never'`.
- Every part must answer one value. A streaming part is a compile
  error, and the operator also refuses one when it is called.
- A definition is not a client: `Fn.andThen(Parse, Price)` is a compile
  error. Compose `Fn.client(Parse)` and `Fn.client(Price)`.

## Limits

- `map` and `mapInput` carry a function, so a composite holding one
  runs only in the process that made it. Implement a definition with
  it to call it from elsewhere.
- Streaming functions do not compose yet.

## See also

- [Clients](/docs/concepts/clients/) for what a client is.
- [Definitions](/docs/concepts/definitions/) and
  [Implementations](/docs/concepts/implementations/) for what a
  composite implementing a definition is.
- [Composing actors](/docs/guides/composing-actors/) for `Actor.fn`,
  which makes a client of an actor's method.
- [Tools and MCP](/docs/guides/tools/) to give a function to a model.
- [Policies and interception](/docs/guides/policies/) for
  `Fn.intercept`, which wraps one function rather than combining two.
