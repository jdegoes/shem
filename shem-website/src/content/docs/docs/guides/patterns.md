---
title: Patterns
description: Worked actor patterns - a self-starting schedule, an approval that waits for a decision, a shop that buys through its calls, and handles kept in state.
---

Most actors are built from a few recurring shapes. This page collects
them: a schedule that runs on durable timers, an invocation that waits for
another method to end it, a multi-turn method built from calls,
and invocation handles kept in state.

## A schedule that starts itself

An actor's `on.start` runs once, when the actor is created (not when it is
restored). Each wait is a `Timer.Sleep` request, which is a durable timer,
so the schedule survives restarts:

```ts
const Ticker = Actor.define("ticker", { make: { every: Schema.Number },
  methods: { ticks: { result: Schema.Number } } })

const ticker = Actor.implement(Ticker)({
  state: Schema.Number,
  calls: { wait: Call.one(Timer.Sleep) },
  on: {
    start: ({ argument, request }) =>
      ({ state: 0, do: [request.wait({ millis: argument.every })] }),
    response: { wait: ({ state, argument, request }) =>
      ({ state: state + 1, do: [request.wait({ millis: argument.every })] }) }
  },
  methods: { ticks: ({ state, succeed }) => [succeed(state)] }
})
```

`on.start` builds the first state, a count of 0, and starts the first
sleep. Each time the sleep ends, `response.wait` counts a tick and starts
the next. The interval stays in `argument`, the constructor argument,
which a machine with a `state` still sees. The `ticks` method reads the
count in one turn.

## An approval

An invocation can wait for something outside it. Here `approve` is a
method's machine with no handlers, so it stays open. The `decide` method
ends every open `approve` invocation with `succeedFor`:

```ts
const Approver = Actor.define("approver", { methods: {
  approve: { argument: { what: Schema.String }, result: Schema.Boolean },
  decide: { argument: { yes: Schema.Boolean } } } })

const approver = Actor.implement(Approver)({ methods: {
  approve: Method.implement(Approver.methods.approve)({}),
  decide: ({ serving, argument, succeedFor }) =>
    Object.values(serving.approve).map((h) => succeedFor(h, argument.yes)) } })
```

`serving.approve` holds the handles of the open `approve` invocations,
keyed by invocation id.

A one-turn method can wait the same way with `park()`. Its invocation
goes on exactly as `Method.implement(m)({})` would hold it, and the turn
that parks it may also change state, for example to remember what each
caller asked:

```ts
approve: ({ state, argument, caller, park }) =>
  ({ state: { ...state, [caller.id]: argument.what }, do: [park()] })
```

A parked invocation is durable. A later turn ends it with `succeedFor` or
`failFor`, or streams to it with `emitFor`. `on.ended.approve` hears an
end the actor did not make, such as the caller interrupting. Parking and
ending one invocation in one turn is a defect, and the end stands.

Parking suits any call answered later: batching (park the callers, answer
them all on a tick), coalescing equal requests, and rate limits.

Give `approve` to a harness as a tool and the agent waits, durably, until
a person calls `decide`:

```ts
const tool = Actor.tool(Approver.methods.approve, { to: approverId })
```

## A shop that buys through its calls

A method that takes several turns is a method's machine: one per
invocation, which makes requests and ends when it decides. Here `buy` prices the
item, adds the price to a counter, then succeeds:

```ts
const Shop = Actor.define("shop", {
  methods: { buy: { argument: { item: Schema.String }, result: Schema.Number,
    error: Schema.Literal("unknown item") } }
})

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

Points to notice:

- Without a `state` of its own, the machine holds its argument, so
  `argument.item` is the item.
- Each call's response arrives at the handler named for it:
  `response.price`, then `response.add`.
- A response is an `Exit`: narrow it with `Exit.isSuccess` before reading
  `response.value`; `Exit.findErrorOption` gives the error, and an
  interruption has neither.
- `request.add` names a method, so it takes the actor's id as `to`.
  `Actor.idFor(Counter)({ start: 0 })` gives the counter's id without
  calling it.

## Handles kept in state

Sometimes an actor must remember an invocation to end it later, across
turns. Keep its handle in state, with a Schema taken from its definition:

| Schema | For |
| --- | --- |
| `Fn.incomingSchema(Approver.methods.approve)` | a handle the callee serves |
| `Fn.outgoingSchema(d)` | a handle a caller holds |

A bare `{ id }` is not a handle, so `succeedFor` checks the result against
the method the handle belongs to. A handle holds its method invariantly:
it does not widen to another signature, so a list of callers of several
methods keeps each method's handles apart.

:::note[Handlers are pure]
The engine may run a handler more than once for a turn, to replay it
after a restart. A turn as it happens runs its handler once, and that
one reaction gives both the turn's effects and its new state. Put side
effects in functions, which run outside the turn; they may be called
more than once, so use the idempotency key.
:::

## Order

Shem keeps no order between messages: requests in flight at once,
triggers, timers and replies may arrive in any order. Where order matters,
let the receiver's state say what comes next, or await one call before
making the next, as `buy` does.

## See also

- [Calls and modes](/docs/concepts/calls-and-modes/)
- [Handlers](/docs/reference/handlers/)
- [Durability](/docs/guides/durability/)
