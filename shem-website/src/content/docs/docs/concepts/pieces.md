---
title: How the pieces fit
description: How definitions, implementations and clients relate in Shem, what composes and what does not, what client-side and server-side mean, and when something needs a name.
---

Shem has three pieces: **definitions**, **implementations** and
**clients**. Each has one job, and the rules for composing, naming and
intercepting follow from those jobs.

```ts
const Parse = Fn.define("parse", {                    // definitions: addresses
  argument: { text: Schema.String }, result: { item: Schema.String } })
const Price = Fn.define("price", {
  argument: { item: Schema.String }, result: Schema.Number })

const priceLayer = Fn.implement(Price)(({ item }) =>  // an implementation
  Effect.succeed(item.length))

const parse = Fn.client(Parse), price = Fn.client(Price)  // clients
const quote = Fn.andThen(parse, price)                // a composite client

const Quote = Fn.define("quote", {
  argument: { text: Schema.String }, result: Schema.Number })
const quoteLayer = Fn.implement(Quote)(quote)         // Quote, by quote
```

## Three jobs

| Piece | What it is | Composes | Named |
| --- | --- | --- | --- |
| Definition | An address: a name and Schemas | No | Yes |
| Implementation | The behavior behind a definition | Only by wrapping | Yes |
| Client | A value you call | Yes | No |

- A **definition** says who can be called and with what. It is a global
  address, the same in every process, so it does not compose: two
  addresses do not add up to a third. See
  [Definitions](/docs/concepts/definitions/).
- An **implementation** says how one definition behaves. A function's is a
  Layer; an actor's is hosted with `ShemProvider.host`. It composes only by
  being wrapped: an interceptor gives another implementation of the same
  definition. See [Implementations](/docs/concepts/implementations/).
- A **client** says how to call. It is a value, and each of its calls needs
  what it reaches to be available where the call runs. See
  [Clients](/docs/concepts/clients/).

## Composites and unions are client-side

Function clients compose into new function clients, called
**composites**: `Fn.andThen(parse, price)` above, `Fn.zip`,
`Fn.taggedUnion` and the rest. `Actor.fn(D, "m")` makes a function client
of an actor's method, so methods join in. Actor clients join instead,
with `Actor.taggedUnion`, into a union. Composites and unions are
**client-side**: they have no name, nothing is deployed, and they run where
they are called, while each part runs wherever it is implemented.

```text
definition ──Fn.client──▶ client ──operators──▶ composite (client-side)
                                                    │
                          Fn.implement(Quote)(…)    │
                                                    ▼
                          an implementation of Quote (server-side)
```

## Implementing a definition makes it server-side

To give a composite an address that others can call, implement a
definition with it: `Fn.implement(Quote)(quote)` above implements
`Quote` with the composite. The result is an ordinary implementation, a Layer
that provides `Quote` and needs the composite's parts, so it is
**server-side**: it is deployed with the program, and every caller of
`Quote` reaches it.

A function client can implement a function's definition because it does
what such an implementation does: it takes an argument and gives an
Effect. The types check that it fits: the definition's argument must be
one the client takes, and the client's result and error must be ones the
definition may give.

## Client-side and server-side

Client-side means on a client; server-side means on an implementation,
as with gRPC's client and server interceptors:

| | Client-side | Server-side |
| --- | --- | --- |
| Composition | a composite client | a function implemented by a client |
| Interception | on a client | on an implementation |
| Who sees it | calls through that client | every caller |
| Deployed | nothing | the implementation, beside the rest |

An interceptor applies to what it is given. On a function client it wraps
the calls with an `around`; on an actor's client, with an `around` or with
`before` and `after` functions. On a function's implementation it wraps
the Layer. On an actor's implementation it runs `before` and `after`
functions around each intercepted method,
because a method's turn changes state and cannot be run again as an
`around`'s `next` may be. See
[Policies and interception](/docs/guides/policies/#interceptors).

## When something needs a name

Names are needed only where something enters a namespace that others
look things up in:

- a definition, with `Fn.define` or `Actor.define`;
- a tool given to a model, with `Fn.tool(client, { name })`;
- `before` and `after` functions, with `Actor.before`, `Actor.after`,
  `Actor.beforeAll` and `Actor.afterAll`, which define functions.

Composites, unions of actors and `Actor.fn` stay anonymous.

## See also

- [Composing functions](/docs/guides/composing-functions/) and
  [Composing actors](/docs/guides/composing-actors/) for every operator
  and its laws.
- [Tools](/docs/guides/tools/) for clients given to a model.
