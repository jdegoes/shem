---
title: Definitions
description: How to declare functions and actors in Shem with a name and a record of Schemas, and what each part of a signature means.
---

A **definition** is everything a caller needs to know about a function or an
actor: its name and the Schemas of the values it takes and gives. It says
nothing about how the work is done, so callers depend on the definition
alone.

A definition is also an **address**: its name is how every process finds
the same function or actor. So definitions do not compose. Clients do,
and a composite of clients gets an address only when it implements a
definition. See [How the pieces fit](/docs/concepts/pieces/).

```ts
import { Schema } from "effect"
import { Actor, Fn } from "shem"

const Price = Fn.define("price", {
  description: "Price an item",
  argument: { item: Schema.String },          // named fields (a Struct)
  result: Schema.Number,
  error: Schema.Literal("unknown item")
})

const Counter = Actor.define("counter", {
  make: { start: Schema.Number },             // the constructor; omit: a singleton
  methods: {
    next: { result: Schema.Number },          // no argument: next()
    add: { argument: { by: Schema.Number } }, // void result
    watch: { emits: Schema.Number }          // streams to the caller
  }
})
```

## Signatures

Functions and methods share one shape, the **signature**. Every part but
the argument is optional:

| Key | Meaning | When omitted |
| --- | --- | --- |
| `argument` | The starting value: a Schema or named fields | No argument |
| `result` | The value it ends with on success | Void |
| `error` | The value it ends with on failure | Cannot fail |
| `emits` | Elements streamed to the caller | Streams nothing out |
| `receives` | Elements streamed from the caller | Streams nothing in |
| `description` | Text for people, tools and models | None |

Named fields, as in `{ item: Schema.String }`, are a Struct. A part is void
or never as its type reads, however its Schema spells it.

A misspelled key is a compile error. The error ends with a line such as
`"reslt" is not a key here (a misspelling?)`.

## Function definitions

`Fn.define(name, signature)` declares a computation that runs outside
actors: a model call, a tool, a query. Its implementation returns an
Effect, or a Channel if it streams.

## Actor definitions

`Actor.define(name, { make, methods })` declares an actor:

- `make` is the **constructor**: the Schema of the argument an actor is
  created from. Leave it out and the actor is a **singleton**, reached with
  `Actor.client(D)()`.
- `methods` is a record of signatures, one per **method**. Each method is
  reached as `D.methods.<name>`, for example `Counter.methods.watch`.

An actor's state is not part of its definition. It belongs to the
implementation, because callers never see it.

## Provider metadata

Definitions take an optional `meta` for provider-specific settings. Its
type is extended by declaration merging on `Meta.Signature` (a
function or a method), `Meta.Function` (a function only) and
`Meta.Actor`, in the way Effect Schema's annotations are:

```ts
declare module "shem/meta" {
  interface Signature { readonly golem?: { readonly retries?: number } }
}
```

## Limits

- Give each part of a spec surely, one shape per definition. A part that
  may be absent (`...(c ? { result: S } : {})`) reads as absent, and a spec
  typed as a union merges its shapes. Define one for each shape instead.
- Give definitions literal names. Evidence that a definition is available
  is keyed by its name, so definitions whose names are a runtime `string`
  share it.
- `define` refuses names that cannot travel in a URL and Schemas whose
  values cannot cross as JSON exactly. See [Names](/docs/reference/names/)
  and [Values](/docs/concepts/values/).
- A Schema that needs services to decode or encode is refused: values
  cross the wire and the store synchronously.

## See also

- [Implementations](/docs/concepts/implementations/) give definitions
  behavior.
- [Clients](/docs/concepts/clients/) call them.
- [How the pieces fit](/docs/concepts/pieces/) relates the three.
