---
title: Implementations
description: How to give functions and actors behavior in Shem, with function Layers, one-turn methods and methods' machines.
---

An **implementation** gives a definition its behavior. A function's
implementation is an Effect program that runs outside actors; an actor's is
a set of pure handlers over its state. Both are checked against the
definition they implement.

```ts
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument }) => ({ state: argument.start }) },
  methods: {
    next: ({ state, succeed }) =>
      ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument }) => ({ state: state + argument.by }),
    watch: Method.implement(Counter.methods.watch)({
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

A function that emits returns a Channel of its elements. One that
receives reads what its caller sends. A caller sends no end of input, so a
receiving function decides when it has heard enough. `Fn.fold` covers the
common case:

```ts
const Sum = Fn.define("sum", { receives: Schema.Number, result: Schema.Number })
const sum = Fn.implement(Sum)(() =>
  Fn.fold(0, (total, n: number) => n === 0 ? Cause.Done(total) : total + n))
```

## Machines

An actor, a method that lasts many turns, and a mode with behavior are
each a **machine**, written as one record:

- `state`: what it remembers. Without one, it holds its argument.
- `calls`: what it calls, typed references it requests later
  (`Call.one`, `Call.many`, `Call.linked`).
- `modes`: the modes it can be in, one at a time or none.
- `on`: what happens to it: `start`, `stop`, `received`, `emitted`,
  `response` and `ended`; `received`, `emitted` and `response` hear the
  duals of the operations `send`, `emit` and `request`.

`Actor.implement(D)({ ... })` takes a machine and `methods`, one entry
per method in the definition. A method key that names no method is a
compile error: `"nxt" is not a method of counter`. A record key that is
no part of a machine (`init`, a misspelling) is refused.

Every handler sees `argument`, what the machine was created with: an
actor's constructor argument, a method's argument, a call's or a mode's
argument. Its laws:

- `on.start` runs once, at creation (not when the machine is restored),
  before any other handler of it.
- A machine that declares a `state` builds its first one in `on.start`,
  which returns `{ state, do? }`. It is required when the state's type
  excludes null; the state is null until it runs. The machine still sees
  its `argument` beside its state.
- A machine without a `state` holds its argument: its handlers see
  `argument` and no `state`, and answer outputs only. Answering a state
  there is a compile error, and a defect at run time.

## One-turn methods

A plain handler in `methods` is a **one-turn method**: it is invoked
and handled in a single turn. It sees `state`, `argument` and
`caller`, and returns its outputs, or `{ state, do }` to change state too.

```ts
next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] })
```

A one-turn method ends in its turn, unless it parks its invocation
(below). A void method, such as `add`, ends by itself, with no `succeed`.

## Methods' machines

A method that takes several turns, streams, or waits for something is a
**method's machine**: `Method.implement(D.methods.m)({ ... })`. Shem
starts one machine per invocation, for as long as it lasts. It makes
requests, hears their responses, and ends when it decides.

```ts
buy: Method.implement(Shop.methods.buy)({
  calls: { price: Call.one(Price) },
  on: {
    start: ({ argument, request }) => [request.price({ item: argument.item })],
    response: {
      price: ({ argument, response, request, succeed, fail }) => {
        if (Exit.isSuccess(response)) return [succeed(response.value)]
        const error = Exit.findErrorOption(response)
        return Option.isSome(error) ? [fail(error.value)]
          : [request.price({ item: argument.item })]   // interrupted: retry
      }
    }
  }
})
```

Its laws:

- `Method.implement(m)` takes only the method `m` it is placed under; one
  built for another method is a compile error (`"sell" is not assignable
  to type "buy"`).
- Without a `state`, it holds the method's argument.
- `Method.implement(m)({})`, a machine with no handlers, holds its
  invocation open exactly as `park()` does: until another method ends it
  with `succeedFor` or `failFor`, or its caller interrupts.
- Removing it (its caller interrupting, say) gives it one last turn,
  `on.stop`, with the `reason`; that turn may send but not call.

## Parking

A one-turn method may output `park()` to keep its invocation open past
its turn. The invocation goes on exactly as `Method.implement(m)({})`
would hold it: its **handle** is in `serving[m]`, a later turn
ends it or streams to it with `succeedFor` or `emitFor`, and an end the
actor did not make (its caller interrupting) is heard by `on.ended[m]`.
The turn that parks may change state too, so a call can be remembered
and parked at once, for batching, coalescing or rate limits:

```ts
approve: ({ state, argument, caller, park }) =>
  ({ state: { ...state, [caller.id]: argument.what }, do: [park()] })
```

Parking and ending one invocation in the same turn is a defect, and the
end stands. A parked invocation is durable, as a method's machine's is.
[Invocations](/docs/concepts/invocations/#handles-and-serving) explains
handles.

## Interception

An implementation can be wrapped without changing it. `Fn.intercept(F,
around)(implementation)` wraps a function's Layer, and
`Actor.intercept(D, { m: { before, after } })(implementation)` runs
functions before and after an actor's method. Both are **server-side**:
every caller sees them. See [Policies and
interception](/docs/guides/policies/#interceptors).

## Responses

When a call ends, its machine hears a **response** at
`on.response.<call>`. A response is Effect's `Exit`: a success
(`Exit.isSuccess`, then `response.value`), a failure
(`Exit.findErrorOption`), or an interruption (`Exit.hasInterrupts`).
`response.value` reads only after `Exit.isSuccess(response)`.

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
- [Calls and modes](/docs/concepts/calls-and-modes/) explains `Call.one`,
  `linked`, `many`, `handled`, and `modes`.
- [How the pieces fit](/docs/concepts/pieces/) relates implementations to
  definitions and clients.
