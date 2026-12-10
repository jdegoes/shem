---
title: Calls and modes
description: How a Shem machine calls functions and other actors, fans out, links and handles its calls, and moves between modes with enter and next.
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
          price: ({ argument, response, request, fail }) => {
            if (Exit.isSuccess(response)) {
              const counter = Actor.idFor(Counter)({ start: 0 })
              return [request.add({ by: response.value }, counter)]
            }
            const error = Exit.findErrorOption(response)
            return Option.isSome(error) ? [fail(error.value)]
              : [request.price({ item: argument.item })]   // interrupted: retry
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
| `Call.handled(F, { … })` | handlers of its own (inside one, many, linked) |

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
that holds one, in the same turn or a later one, replaces it: the earlier
call is interrupted (its callee hears so, if it was sent) and its
`response` runs with the interruption, before the new call opens.

Law: every request a machine makes gets exactly one `response`. A
machine that counts its answers never waits for one that cannot come.

```ts
start: ({ request }) => ({ state: [], do: [
  request.len({ s: "abc" }, { key: "k" }),
  request.len({ s: "de" }, { key: "k" })    // replaces the first
] }),
// response runs twice: "k" interrupted, then "k" with 2
```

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
active at a time, or none, switched with `enter(mode, argument?)`.
Entering a mode ends the one before. A mode is one of:

- a Schema: a mode that holds data, and never ends (`Schema.Void` for one
  that holds nothing, entered as `enter("idle")`);
- a function's or method's definition: a mode that is a call (entering
  starts it, leaving interrupts it);
- `Mode.make({ argument, result, emit, state, calls, modes, next, uses, on })`:
  a mode with behavior of its own, a machine, with calls of its own.

An agent that is idle, thinking (one model step) or awaiting a human's
approval of a tool:

```ts
const Decision = Schema.TaggedUnion({
  answer: { text: Schema.String },
  tool: { tool: Schema.String }
})
const Lines = Schema.Array(Schema.String)

const agent = Actor.implement(Agent)({
  state: Schema.Struct({ transcript: Lines }),
  calls: { log: Call.many(Log) },
  provides: ({ state }) => ({ transcript: state.transcript }),
  modes: {
    idle: Schema.Void,
    thinking: Mode.make({
      uses: { transcript: Lines },       // read at each turn
      result: Decision,
      emit: Schema.String,
      calls: { step: Call.one(Step) },   // thinking's own call
      on: {
        start: ({ provided, request }) =>
          [request.step({ transcript: provided.transcript })],
        response: { step: ({ response, emit, succeed }) =>
          Exit.isSuccess(response)
            ? [emit("stepped"), succeed(response.value)] : [] }
      }
    }),
    awaiting: Mode.make({
      argument: Schema.Struct({ tool: Schema.String }),
      calls: { approve: Call.one(Approve) },
      on: {
        start: ({ argument, request }) =>
          [request.approve({ tool: argument.tool })],
        response: { approve: ({ succeed }) => [succeed()] }
      }
    })
  },
  // the graph in one place
  next: { thinking: { answer: "idle", tool: "awaiting" }, awaiting: "thinking" },
  on: {
    start: ({ enter }) => ({ state: { transcript: [] }, do: [enter("idle")] }),
    emitted: { thinking: ({ element, request }) =>
      [request.log({ line: element }, { key: element })] },
    response: { thinking: ({ state, response }) => Exit.isSuccess(response)
      ? { state: { transcript: [...state.transcript, response.value._tag] } }
      : undefined }
  },
  methods: {
    prompt: ({ state, argument, enter }) => ({
      state: { transcript: [...state.transcript, argument.text] },
      do: [enter("thinking")] }),
    steer: ({ state, argument }) =>
      ({ state: { transcript: [...state.transcript, argument.text] } }),
    cancel: ({ enter }) => [enter("idle")],    // interrupts thinking's step
    status: ({ mode, succeed }) => [succeed(mode?.mode === "awaiting"
      ? `awaiting ${mode.state.tool}` : mode?.mode ?? "none")]
  }
})
```

### Moving between modes

`enter` moves at once, from any handler but `on.stop`. A mode cannot
move its parent:
it ends (`succeed` or `fail`), and its end is the parent's
`on.response.<mode>`. **`next`** writes the usual moves in one place, the
state graph: for each mode that ends, the mode it moves to when it
succeeds.

- `next: { awaiting: "thinking" }` enters `thinking` with the result;
- `next: { thinking: { answer: "idle", tool: "awaiting" } }` reads the
  result's `_tag` and enters that mode with the result's other fields
  (`{ tool }` for `awaiting`).

A mode that takes nothing takes any result and is entered with nothing.
The types offer only modes whose argument takes what is passed, and
only modes that can end as keys (a Schema mode never ends).

### What a mode sees of its actor

A mode reads what its ancestors provide: the actor's **`provides`**,
a function of its state, and the mode's **`uses`**, a record of the
Schemas of what it reads. It reads it as it is at each of the mode's
turns, not as it was when the mode was entered. So steering needs no
channel into a running mode: `steer` adds to the actor's state, and
`thinking` reads it when its step answers. A mode never writes its
actor's state: it hands values back with `emit` and `succeed`.

### What the actor sees of its mode

The handler context's `mode` is the current mode, or undefined:
`{ mode, state, handle }`. `state` is what a Schema mode holds, or a
`Mode.make`'s state (its argument, if it declares no state), read-only.
Checking `mode.mode` narrows `mode.state` to that mode's type. A mode
that is a call shows no state.

### Calling from a mode

A mode's `request` reaches only its own calls. A call that must outlive
the mode, or that every mode needs, is the actor's: the mode emits, and
the actor's `on.emitted.<mode>` requests it (the `log` above). An
actor's calls run whatever its mode, so a response arrives in any mode,
and its handler checks `mode` where that matters.

The laws of modes:

- at most one mode is active; `enter` removes the one before (a mode that
  is a call is interrupted, a `Mode.make` mode hears `on.stop` and its
  calls are interrupted), and its `response` does not run;
- a mode's own calls never answer after it is left;
- a mode written as `Mode.make` sees its `argument` (what `enter` gave
  it), holds it unless it declares a `state`, and ends with `succeed` or
  `fail`, which is my `on.response.<mode>`;
- `next` is the default: it applies after `on.response.<mode>`, unless
  that handler entered a mode; a failure, an interruption, or a tag the
  table does not name moves nowhere;
- once a mode ends and nothing moves it, no mode is active until the next
  `enter`;
- a mode may not be a method's machine, and may not be linked.

[Modes in practice](/docs/guides/modes/) builds an agent loop, a circuit
breaker, a human handoff and a document review with them.

## Provided values

A call, mode or method's machine (not an actor) may use what its
ancestors provide, by name: its handlers'
**`provided`** field. It declares each value's Schema in `uses`; its
nearest ancestor that has the value gives it from `provides`, a function
of that ancestor's context:

```ts
provides: ({ state }) => ({ transcript: state.transcript }),
modes: { thinking: Mode.make({ uses: { transcript: Lines }, on: { … } }) }
```

A `uses` that its ancestors do not provide is a compile error, and so is
a value of another type than its Schema.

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
