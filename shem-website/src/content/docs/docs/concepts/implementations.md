---
title: Implementations
description: How to give functions and actors behavior in Shem, with function Layers, one-turn methods and invocation child actors.
---

An **implementation** gives a definition its behavior. A function's
implementation is an Effect program that runs outside actors; an actor's is
a set of pure handlers over its state. Both are checked against the
definition they implement.

```ts
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  init: ({ start }) => start,
  methods: {
    next: ({ state, succeed }) =>
      ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument }) => ({ state: state + argument.by }),
    watch: Child.invocation(Counter.methods.watch, {
      on: { start: ({ emit, succeed }) => [emit(1), emit(2), succeed()] }
    })
  }
})

const price = Fn.implement(Price)(({ item }) =>
  item === "tea" ? Effect.succeed(3) : Effect.fail("unknown item" as const))
```

## Function implementations

`Fn.implement(F)(run)` takes the argument and returns an Effect, or a
Channel if the function streams. The result is a **Layer**: provide it to
each host that calls the function, or merge it into the whole environment
so plain Effect code can call it too.

A client can be an implementation too, since it takes an argument and
gives an Effect: `Fn.implement(Quote)(quote)` gives a composite of
clients the address `Quote` by implementing `Quote` with the composite.
See [How the pieces fit](/docs/concepts/pieces/).

A function that yields returns a Channel of its elements. One that
receives reads what its caller sends. A caller sends no end of input, so a
receiving function decides when it has heard enough. `Fn.fold` covers the
common case:

```ts
const Sum = Fn.define("sum", { receives: Schema.Number, result: Schema.Number })
const sum = Fn.implement(Sum)(() =>
  Fn.fold(0, (total, n: number) => n === 0 ? Cause.Done(total) : total + n))
```

## Actor implementations

`Actor.implement(D)({ ... })` takes:

- `state`: the Schema of the actor's state.
- `init`: builds the first state from the constructor argument.
- `methods`: one entry per method in the definition.
- optionally `children` and `on`, for requests the actor itself makes.

A `state` without `init` is refused, unless null is one of its values. An
`init` without a `state` is refused too. A method key that names no method
is a compile error: `"nxt" is not a method of counter`.

## One-turn methods

A plain handler in `methods` is a **one-turn method**: it is invoked
and handled in a single turn. It sees `state`, `argument` and
`caller`, and returns its outputs, or `{ state, do }` to change state too.

```ts
next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] })
```

A one-turn method ends in its turn, unless it parks its invocation
(below). A void method, such as `add`, ends by itself, with no `succeed`.

## Invocation child actors

A method that takes several steps, streams, or waits for something is an
**invocation child actor**: `Child.invocation(D.methods.m, { ... })`.
Shem starts one child per call. It makes requests, hears their outcomes,
and ends when it decides.

```ts
buy: Child.invocation(Shop.methods.buy, {
  children: { price: Child.one(Price) },
  on: {
    start: ({ state, client }) => [client(Price)({ item: state.item })],
    done: {
      price: ({ input, succeed, fail }) =>
        input.ok ? [succeed(input.result)]
          : input.interrupted ? [] : [fail(input.error)]
    }
  }
})
```

Without a `state` of its own, an invocation child holds its argument as its
state. An invocation child with no handlers stays open until another method
ends it with `succeedFor`.

## Parking

A one-turn method may output `park()` to keep its invocation open past
its turn. The invocation goes on exactly as an invocation child with no
handlers would hold it: its **handle** is in `serving[m]`, a later turn
ends it or streams to it with `succeedFor` or `emitFor`, and an end the
actor did not make (its caller interrupting) is heard by `on.served[m]`.
The turn that parks may change state too, so a call can be remembered
and parked at once, for batching, coalescing or rate limits:

```ts
approve: ({ state, argument, caller, park }) =>
  ({ state: { ...state, [caller.id]: argument.what }, do: [park()] })
```

Parking and ending one invocation in the same turn is a defect, and the
end stands. A parked invocation is durable, as an invocation child's is.
[Invocations](/docs/concepts/invocations/#handles-and-serving) explains
handles.

## Interception

An implementation can be wrapped without changing it. `Fn.intercept(F,
around)(implementation)` wraps a function's Layer, and
`Actor.intercept(D, { m: { before, after } })(implementation)` runs
functions before and after an actor's method. Both are **server-side**:
every caller sees them. See [Policies and
interception](/docs/guides/policies/#interceptors).

## Outcomes

When a request ends, its child hears an **outcome**: `{ ok: true, result }`,
`{ ok: false, error }`, or `{ ok: false, interrupted: true }`. Test `ok`
first, then `interrupted`.

:::caution[Handlers are pure]
The engine may run a handler more than once for a turn, to replay or to
compute effects. Put side effects in functions: they run outside the
turn and are not replayed. A request may still be delivered more than
once, so a function makes its side effects happen once with its
[idempotency key](/docs/guides/idempotency/).
:::

## See also

- [Handlers](/docs/reference/handlers/) lists every handler, context field
  and operation.
- [Child actors](/docs/concepts/child-actors/) explains `Child.one`,
  `linked`, `many` and `modes`.
- [How the pieces fit](/docs/concepts/pieces/) relates implementations to
  definitions and clients.
