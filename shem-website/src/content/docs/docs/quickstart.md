---
title: Quickstart
description: Build Shem from its repository, start an application with shem init, and call its counter actor and greeting function from the shell and from a program.
---

This page builds Shem from source, starts an application with
`shem init`, and calls its actor and function: from the shell, then
from a program. It takes a few minutes and needs only Node.js and npm.

:::note[Preview]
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

The build writes to `shem/dist`, and the `shem` command is
`shem/bin/shem.mjs`. Shem's package is named `shem`, and Effect 4
(`effect`) is its peer dependency, installed by `npm install` here for
development. To check the build, run the test suite with `npm test`.

## Start an application

`shem init` writes a small working application into a folder: a counter
actor, a greeting function, a test of each, and the module the `shem`
command runs. From the folder above `shem`:

```sh
node shem/bin/shem.mjs init hello
# hello/package.json
# ...
# next:
#   cd hello && npm install && npm run build && npm test
#   shem call counter '{"start":0}' next
#   shem serve
```

Run the first of those next commands. The application depends on the
Shem you built (a `file:` dependency, copied in by `npm install`), so
inside `hello` the command is `npx shem`:

```sh
cd hello && npm install && npm run build && npm test
npx shem call counter '{"start":0}' next   # 1
npx shem call fn/greet name=Ada            # "Hello, Ada!"
```

package.json's `"shem"` field names the module (`./dist/app.js`) and the
provider it runs on, SQLite by default, so a key `shem create` prints
outlives the command:

```sh
npx shem create counter start:=5           # {"key":"create:..."}
npx shem call counter create:... add by:=2 # 7
```

## The definitions

A **definition** is a name and a record of Schemas. It says what a function
or actor takes and gives, and nothing about how it runs.
`src/definitions.ts` holds two:

```ts title="src/definitions.ts"
import { Schema } from "effect"
import { Actor, Fn } from "shem"

export const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    add: { argument: { by: Schema.Number }, result: Schema.Number }
  }
})

export const Greet = Fn.define("greet", {
  argument: { name: Schema.String },
  result: Schema.String
})
```

`Counter` has a constructor, `make`, and two methods, each returning the
new count. `Greet` takes a name and gives a string.

## The implementations

An **implementation** gives a definition its behavior. An actor's
implementation has a `state` Schema, an `on.start` handler that builds the
first state from the constructor argument, and one handler per method:

```ts title="src/implementations.ts"
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument }) => ({ state: argument.start }) },
  methods: {
    next: ({ state, succeed }) =>
      ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument, succeed }) =>
      ({ state: state + argument.by, do: [succeed(state + argument.by)] })
  }
})

const greet = Fn.implement(Greet)(({ name }) =>
  Effect.succeed(`Hello, ${name}!`))

export const implementations = Layer.mergeAll(ShemProvider.host(counter), greet)
```

The handlers are pure. `next` returns its new state and, in `do`, the
operation that ends its invocation with a result. A function
implementation returns an Effect, and it is a Layer.
`ShemProvider.host(counter)` installs the actor's implementation.

`implementations` leaves out the **provider**, the platform the hosts
run on, so `src/app.ts` hands it to the `shem` command, which chooses
one:

```ts title="src/app.ts"
export default Cli.app([Counter, Greet], implementations)
```

The same module runs on memory, SQLite, Cloudflare (Miniflare) or Golem:
`npx shem call counter '{"start":0}' next --provider memory`. See
[Command line](/docs/guides/cli/).

## Call them from a program

A program calls actors and functions through **clients**. It needs only
the definitions. Add `src/program.ts`:

```ts title="src/program.ts"
import { Effect, Layer } from "effect"
import { Actor, Fn, ShemProvider } from "shem"
import { Counter, Greet } from "./definitions.js"
import { implementations } from "./implementations.js"

const program = Effect.gen(function* () {
  const counter = Actor.client(Counter)({ start: 0 })
  yield* counter.add({ by: 2 })
  const n = yield* counter.next()
  const hello = yield* Fn.client(Greet)({ name: "Ada" })
  return { n, hello }
})

const env = implementations.pipe(Layer.provideMerge(ShemProvider.memory))

Effect.runPromise(program.pipe(Effect.provide(env))).then(console.log)
```

Here the program supplies the provider itself: `ShemProvider.memory`.
Merging the implementations into the whole environment lets plain
Effect code call `greet` too.

```sh
npm run build
node dist/program.js
# { n: 3, hello: 'Hello, Ada!' }
```

## When it does not compile

Leave `ShemProvider.host(counter)` out of `implementations` and neither
`src/app.ts` nor the program compiles: both need `Counter` available, and
nothing provides it. The program's error ends with a line such as
`ActorAvailable<"counter", ...> is not assignable to type 'never'`. The
same holds for a missing function implementation, reported as
`FnAvailable`.

:::tip
TypeScript prints the whole type it checked, so the useful part of a Shem
error is usually its last lines. See [Compile-time checks](/docs/reference/checks/).
:::

## Next

- [The model](/docs/the-model/) explains actors, functions, invocations and
  turns on one page.
- [Implementations](/docs/concepts/implementations/) covers methods that
  take several turns and stream.
- [Command line](/docs/guides/cli/) covers every `shem` command, including
  `shem serve` and the other templates (`shem init --provider cloudflare`
  or `golem`).
- [Durability](/docs/guides/durability/) explains what SQLite keeps.
