---
title: Quickstart
description: Build Shem from its repository and run a first program with one actor and one function on the in-memory provider.
---

This page builds Shem from source and runs a first program: a counter actor
and a price function, hosted on the in-memory provider. It takes a few
minutes and needs only Node.js and npm.

:::caution[Unpublished preview]
Shem is not on npm. It is a provisional seed of the design, open source
under Apache 2.0, that lives in the public
[`jdegoes/shem`](https://github.com/jdegoes/shem) repository under `shem`.
Names and behavior will change, so expect to rebuild when you pull.
:::

## Build Shem

Shem compiles with its own TypeScript compiler and Node types, installed
as development dependencies:

```sh
cd shem
npm install
npm run build
```

The build writes to `shem/dist`. Shem's package is named `shem`, and
Effect 4 (`effect`) is its peer dependency, installed by `npm install`
here for development.

To check the build, run the test suite:

```sh
npm test
```

## Define a function and an actor

A **definition** is a name and a record of Schemas. It says what a function
or actor takes and gives, and nothing about how it runs. Create
`first.ts` in `shem`:

```ts title="first.ts"
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider } from "shem"

const Price = Fn.define("price", {
  description: "Price an item",
  argument: { item: Schema.String },
  result: Schema.Number,
  error: Schema.Literal("unknown item")
})

const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    add: { argument: { by: Schema.Number } }
  }
})
```

`Price` takes an item and gives a number, or fails with `"unknown item"`.
`Counter` has a constructor, `make`, and two methods: `next` returns a
number and `add` returns nothing.

## Implement them

An **implementation** gives a definition its behavior. An actor's
implementation has a `state` Schema, an `on.start` handler that builds the
first state from the constructor argument, and one handler per method:

```ts title="first.ts"
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument }) => ({ state: argument.start }) },
  methods: {
    next: ({ state, succeed }) =>
      ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument }) => ({ state: state + argument.by })
  }
})

const price = Fn.implement(Price)(({ item }) =>
  item === "tea" ? Effect.succeed(3) : Effect.fail("unknown item" as const))
```

The handlers are pure. `next` returns its new state and, in `do`, the
operation that ends its invocation with a result. A function
implementation returns an Effect, and it is a Layer.

## Call them and run

A program calls actors and functions through **clients**. It needs only
the definitions:

```ts title="first.ts"
const program = Effect.gen(function* () {
  const c = Actor.client(Counter)({ start: 0 })
  yield* c.add({ by: 2 })
  const n = yield* c.next()
  const p = Fn.client(Price)
  const tea = yield* p({ item: "tea" })
  return { n, tea }
})

const env = ShemProvider.host(counter).pipe(
  Layer.provideMerge(price),
  Layer.provideMerge(ShemProvider.memory))

Effect.runPromise(program.pipe(Effect.provide(env))).then(console.log)
// { n: 3, tea: 3 }
```

`ShemProvider.host(counter)` installs the actor's implementation,
`price` implements the function, and `ShemProvider.memory` is the
**provider**: the platform the hosts run on. Merging `price` into the
whole environment lets plain Effect code call it too.

Because `first.ts` sits inside the `shem` package, the import `"shem"`
resolves to the build in `dist`. With a Node.js that strips TypeScript
types, run it directly:

```sh
node first.ts
```

## When it does not compile

Leave `ShemProvider.host(counter)` out of `env` and the program no longer
compiles: the program needs `Counter` available, and nothing provides it.
The error ends with a line such as
`ActorAvailable<"counter", ...> is not assignable to never`. The same
holds for a missing function implementation, reported as `FnAvailable`.

:::tip
TypeScript prints the whole type it checked, so the useful part of a Shem
error is usually its last lines. See [Compile-time checks](/docs/reference/checks/).
:::

## Next

- [The model](/docs/the-model/) explains actors, functions, invocations and
  turns on one page.
- [Implementations](/docs/concepts/implementations/) covers methods that
  take several turns and stream.
- [Durability](/docs/guides/durability/) moves the same program onto
  SQLite.
