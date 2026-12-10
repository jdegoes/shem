---
title: Calls and modes
description: How a Shem machine calls functions and other actors, fans out, links and handles its calls, and moves between modes.
---

A machine reaches the world through its **calls**: typed references, each
declared under its own name in a `calls` record and started later with
`request.<call>`. A machine is an actor, a method that lasts many turns,
or a mode with behavior. Its **modes** are what it is, not what it calls:
one at a time, or none. To hold a call open without a machine, a one-turn
method can [park](/docs/concepts/implementations/#parking) its invocation
instead.

```ts
import { Exit, Option, Schema } from "effect"
import { Actor, Call, Method } from "shem"

const shop = Actor.implement(Shop)({
  methods: {
    buy: Method.implement(Shop.methods.buy)({
      calls: { price: Call.one(Price), add: Call.one(Counter.methods.add) },
      on: {
        start: ({ argument, request }) => [request.price({ item: argument.item })],
        response: {
          price: ({ response, request, fail }) => {
            if (Exit.isSuccess(response)) {
              const counter = Actor.idFor(Counter)({ start: 0 })
              return [request.add({ by: response.value }, counter)]
            }
            const error = Exit.findErrorOption(response)
            return Option.isSome(error) ? [fail(error.value)] : []
          },
          add: ({ succeed }) => [succeed(1)]
        }
      }
    })
  }
})
```

## Calls

Each key of `calls` names one call, and a constructor says how many
calls it holds and how long they live:

| Constructor | Meaning |
| --- | --- |
| `Call.one(x)` | at most one call at a time, started with `request` |
| `Call.linked(x)` | exactly one, lives and dies with me |
| `Call.many(x)` | any number, keyed by invocation id: fan-out |
| `Call.handled(F, { … })` | a call with handlers of its own |

`x` is a function's definition, an actor's method, `Actor.create(D)`, or
`Call.handled(F, { … })`. A call to a definition passes its callee's
elements up to `on.emitted.<call>` and ends with its callee; its end
arrives at `on.response.<call>`.

Each key is a string literal; a pattern, a number or `string` is a
compile error. For fan-out, one `Call.many` slot holds any number of
calls, each under its own key:

```ts
calls: { search: Call.many(Search) },
on: {
  start: ({ request }) =>
    ["tea", "milk"].map((q) => request.search(q, { key: q })),
  response: { search: ({ key, response }) => [] } // key names the call
}
```

An actor's methods are named too: each holds the invocations it serves.
So a call may not share its name with a method, and a mode may not share
its name with a call; `Actor.implement` refuses either.

## Responses

A **response** is Effect's `Exit`: a success (`Exit.isSuccess`, then
`response.value`), a failure (`Exit.findErrorOption`), or an
interruption (`Exit.hasInterrupts`). An error, or an interruption, is a
response too. `response.value` reads only after the response is narrowed
to a success; reading it before is a compile error.

## Making requests

In a handler, `request` and `trigger` build requests. These are outputs
of the turn, descriptions of invocations, not the
[client](/docs/concepts/clients/) calls that Effect code makes.

```ts
calls: {
  wait: Call.one(Clock.methods.wait), note: Call.one(Clock.methods.note),
  price: Call.one(Price)
},
on: {
  start: ({ request, trigger }) => [
    request.wait(undefined, clockId),            // response: response.wait
    trigger.note({ text: "hi" }, clockId),       // fire and forget
    trigger.price({ item: "milk" })              // a function's, likewise
  ],
  response: { wait: ({ request }) => [request.price({ item: "tea" })] }
}
```

`request.<call>(argument, to?, { key }?)` starts the call declared under
that name (`request["a:b"](…)` for a name that is not an identifier). A
method's call names its actor (`to`), and a `Call.many`'s takes
`{ key }`. Requests go only to declared calls: `request.<call>` of a name
not in `calls` is a compile error.

`trigger.<call>(argument, to?)` sends to the call declared under that
name and hears nothing back. A trigger names its call, as a request
does: the name fixes both what the types check (the call's signature,
and the actor's requirements, which read every call) and what the run
time sends (the definition that call holds, the one the host registers),
so the two cannot disagree. To trigger something, declare it, as `note`
and `price` above; to trigger one of the actor's own methods, declare it
and pass `self`:

```ts
calls: { again: Call.one(Spin.methods.kick) },
methods: { kick: ({ self, trigger }) => [trigger.again(undefined, self)] }
```

:::note[Why a trigger names its call]
Shem once took a trigger by definition, `trigger(F)(argument)`, checked by
`F`'s type alone. Two definitions of one union type passed for each
other, so the types could accept a trigger of a function no call
declared; the host registers only the definitions an actor's calls hold,
and the message was dropped at run time ("no implementation of …") while
the types called the program complete. A trigger by call cannot do that:
it sends what its call holds.
:::

Creating an actor is a call too: `Call.one(Actor.create(Counter))`. A
request to a `one` slot holding an open call, or under a `Call.many` key
that holds one, replaces it: the earlier call is interrupted (its callee
hears so, if it was sent) and its `response` does not run.

## Linked calls and startWith

A linked call starts with me, from my `startWith` entry, a function of my
argument (not my state). If it ends, I end (an actor itself goes on
without it). Only a request may be linked: `Call.linked` of a mode or a
method's machine is refused. A missing or wrong `startWith` is a compile
error.

```ts
calls: { feed: Call.linked(Feed) },
startWith: { feed: (argument) => ({ topic: argument.topic }) }
```

## Handled calls

`Call.handled(F, { … })` is a call with handlers of its own, between me
and what I call. It hears its callee's elements (`on.received`), may
emit its own (`emit`, typed by its `emit` Schema), and ends with its
callee unless it ends first. Like every machine, it sees `argument`, the
argument it was requested with, and holds it unless it declares a
`state`.

```ts
calls: {
  ticks: Call.one(Call.handled(Ticks, {
    emit: Schema.Number,
    on: { received: ({ element, emit }) => [emit(element * 10)] }
  }))
},
on: {
  start: ({ argument, request }) =>
    ({ state: 0, do: [request.ticks({ n: argument.n })] }),
  emitted: { ticks: ({ state, element }) => ({ state: state + element }) },
  response: { ticks: ({ state, succeed }) => [succeed(state)] }
}
```

Its laws:

- what its callee emits reaches its `received`, not mine; what it
  `emit`s reaches my `on.emitted.<call>`;
- when its callee ends, it ends too, unless it ended first; its end is
  my `on.response.<call>`;
- a `received` handler on a handled call whose callee emits nothing is
  refused when the implementation is built.

## Modes

A machine's `modes`, beside its `state`, are what it is: exactly one
active at a time, or none, switched with `enter(mode, argument, to?)`.
Entering a mode ends the one before. A mode is one of:

- a Schema: a mode that holds data, and never ends;
- a function's or method's definition: a mode that is a call (entering
  starts it, leaving interrupts it);
- `Mode.make({ argument, result, emit, state, calls, modes, on })`: a mode
  with behavior of its own, a machine.

A mode's response and elements arrive at `on.response.<mode>` and
`on.emitted.<mode>`. A `response` handler for a mode written as a Schema
is refused when built, since it never ends. The handler context's `mode`
is the current mode, `{ mode, handle }`, or undefined.

```ts
const desk = Actor.implement(Desk)({
  state: Schema.Struct({ log: Schema.Array(Schema.String) }),
  modes: {
    idle: Schema.Null,
    reviewing: Review,
    counting: Mode.make({ argument: Schema.Number, result: Schema.Number,
      on: { start: ({ argument, succeed }) => [succeed(argument * 2)] } })
  },
  on: {
    start: ({ enter }) => ({ state: { log: [] }, do: [enter("idle", null)] }),
    response: {
      reviewing: ({ state, response, enter }) => ({
        state: { log: [...state.log,
          Exit.isSuccess(response) ? response.value : "failed"] },
        do: [enter("counting", 21)] }),
      counting: ({ state }) => ({ state: { log: [...state.log, "counted"] } })
    }
  },
  methods: {
    submit: ({ argument, enter }) => [enter("reviewing", { doc: argument.doc })],
    status: ({ mode, succeed }) => [succeed(mode?.mode ?? "none")]
  }
})
```

The laws of modes:

- at most one mode is active; `enter` removes the one before (a mode that
  is a call is interrupted, a `Mode.make` mode hears `on.stop`), and its
  `response` does not run;
- a mode written as `Mode.make` sees its `argument` (what `enter` gave
  it), holds it unless it declares a `state`, and ends with `succeed` or
  `fail`, which is my `on.response.<mode>`;
- once a mode ends, no mode is active until the next `enter`;
- a mode may not be a method's machine, and may not be linked.

## Provided values

A call or mode may use what its ancestors provide, by name: its handlers'
**`provided`** field. A `uses` that its ancestors do not provide is a
compile error, and so is a `uses` that the actor does not provide.

## Requirements

An actor's **requirements** (`Actor.RequirementsOf`) are computed from its
implementation: each function it may call and each actor it may create,
transitively. A missing one is a compile error where the program runs.
Calls to other actors by id are not requirements, because that actor may
live in another process.

:::caution[Limits of the types]
Give `calls` and `modes` as one record each, typed with a type alias
rather than an `interface`. The types read machines twelve levels deep;
flatten deeper ones.
:::

## See also

- [Handlers](/docs/reference/handlers/) lists the handlers and operations.
- [Patterns](/docs/guides/patterns/) shows timers and approvals built from
  calls.
