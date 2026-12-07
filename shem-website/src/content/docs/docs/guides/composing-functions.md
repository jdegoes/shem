---
title: Composing functions
description: Build new functions from others with Fn.andThen, orElse, race, zip, map, mapInput and taggedUnion, each with the laws it keeps.
---

A composition operator takes function definitions and gives a new
definition: a **composite**. Its Schemas come from its parts, and its
implementation calls them, so a composite is a function like any other.
Callers, actors and harnesses use it as they use any function.

```ts
import { pipe } from "effect/Function"
import { Fn } from "shem"

const Quote = Fn.andThen(Parse, Price)        // parse, then price the item
const Piped = pipe(Parse, Fn.andThen(Price))  // the same, piped
const quote = Fn.implement(Quote)()           // a Layer needing Parse, Price
```

`Fn.implement(C)()` derives a composite's implementation. That Layer
needs only that each part is available, implemented here or elsewhere,
just as Effect's `Layer.provide` does. You may still implement a
composite by hand with `Fn.implement(C)(run)`.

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

Every operator is dual, like Effect's: `Fn.race(f, g)` or
`pipe(f, Fn.race(g))`. Composites nest freely, inline or piped.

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
- `Fn.cases(Fn.taggedUnion(r))` gives back `r`'s definitions.

## Names

A composite is named after its operator and parts, such as
`andThen(parse,price)`, and the name is typed as that literal. Pass
`{ name }` to choose one:

```ts
const Best = Fn.orElse(Shop, Wholesale, { name: "best-price" })
```

`map`, `mapInput` and `taggedUnion` always need a `name`. A pure
function has no name of its own, so a derived name could give two
different functions one name.

## Choosing among functions

`taggedUnion` gives one function whose argument names a case and carries
that case's argument. Given to a model as one tool, it lets the model
choose:

```ts
const Lookup = Fn.taggedUnion({ price: Price, stock: Stock }, { name: "lookup" })
yield* lookup({ _tag: "price", argument: { item: "tea" } })   // as Price would
```

## What the types check

- The parts must fit. In `andThen`, f's result must be g's argument.
  `orElse` and `race` need the same argument and result. `zip` needs
  the same argument. A part that does not fit is a compile error,
  inline or piped.
- A composite needs its parts. Running it without them is the usual
  compile error, `FnAvailable<"price", ...> is not assignable to type
  never`.
- Every part must answer one value. A streaming part is a compile
  error, and the operator also refuses one when it is called.

## Limits

- `map` and `mapInput` carry a function. Their composite runs where it
  is defined, and another process cannot find it by name.
- Streaming functions do not compose yet.

## See also

- [Definitions](/docs/concepts/definitions/) and
  [Implementations](/docs/concepts/implementations/) for what a
  composite is made of.
- [Tools and MCP](/docs/guides/tools/) to give a composite to a model.
- [Policies, timers, budgets](/docs/guides/policies/) for
  `Fn.intercept`, which wraps one function rather than combining two.
