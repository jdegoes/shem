---
title: Child actors
description: How a Shem actor composes child actors to make requests, handle invocations and run state machines, with one, linked, many and modes.
---

An actor reaches the world by making requests, and each request is handled
by a **child actor**: a part of the actor's state that is itself an actor,
with its own state, handlers and outcome. Children are how an actor waits
for a function, calls another actor, runs one invocation per call, or moves
between modes. To hold a call open without a child, a one-turn method can
[park](/docs/concepts/implementations/#parking) its invocation instead.

```ts
const shop = Actor.implement(Shop)({
  methods: {
    buy: Child.callee(Shop.methods.buy, {
      children: { price: Child.one(Price), add: Child.one(Counter.methods.add) },
      on: {
        start: ({ state, request }) => [request(Price)({ item: state.item })],
        done: {
          price: ({ input, request, fail }) => {
            const counter = request(Actor.idFor(Counter)({ start: 0 }))
            return input.ok ? [counter.add({ by: input.result })]
              : input.interrupted ? [] : [fail(input.error)]
          },
          add: ({ succeed }) => [succeed(1)]
        }
      }
    })
  }
})
```

## Slots

An actor or a child declares its children in a `children` record. Each key
is a **slot**, and a constructor says how many children it holds and how
long they live:

| Constructor | Meaning |
| --- | --- |
| `Child.one(x)` | at most one child, started with `call` |
| `Child.linked(x)` | exactly one, lives and dies with its parent |
| `Child.many(x)` | any number, keyed by invocation id: fan-out |
| `Child.modes({ a: x, b: y })` | a state machine's modes: one at a time |

`x` is a node type, built with `Child.callee`, `Child.caller` or
`Child.mode`. It may also be given inline: a function or method definition
is a request that passes elements up and ends with its callee, and in
`modes`, a Schema is a mode that only holds data.

Each slot's key is a string literal; a pattern, a number or `string` is a
compile error. For any number of children, use one `Child.many` slot and
key each request:

```ts
children: { search: Child.many(Search) },
on: {
  start: ({ call }) =>
    ["tea", "milk"].map((q) => call("search", q, { key: q })),
  done: { search: ({ input }) => [] }  // input.key names the request
}
```

An actor's methods are slots too: each holds the invocations it serves.
So a child may not share its name with a method; `Actor.implement`
refuses one that does.

## Kinds of child

- An **invocation child** handles one invocation of the actor's method,
  for as long as it lasts. Shem starts one per call.
- A **request child** handles one invocation the actor requested, of a
  function or of another actor's method. It hears the callee's elements
  and its end.
- A **mode** is one state of a state machine. Exactly one is active, and
  entering one ends the others.

## Making requests

In a handler, `request` builds requests. These are outputs of the turn,
descriptions of invocations, not the [client](/docs/concepts/clients/)
calls that Effect code makes. The outcome arrives at the child
that requests that method or function:

```ts
children: { wait: Child.one(Clock.methods.wait), price: Child.one(Price) },
on: {
  start: ({ request }) => [
    request(clockId).wait(),                          // outcome: done.wait
    request(clockId).note({ text: "hi" }).trigger()   // fire and forget
  ],
  done: { wait: ({ request }) => [request(Price)({ item: "tea" })] }
}
```

`request(id)` gives an actor's methods, typed when the id carries its
definition; `request(F)` gives a function. A request no child awaits is
allowed only with `.trigger()`, which sends it and drops the outcome.
`call(child, argument, to?)` names the child explicitly. Creating an actor
is a request too: `Child.one(Actor.create(Counter))`. A call to a `one`
slot that holds an open request, or to a `Child.many` key that holds one,
replaces it: the earlier request is interrupted and its `done` does not
run.

## Linked children and startWith

A linked child starts with its parent, from the parent's `startWith`
entry, and if it ends, the parent ends (an actor itself goes on without
it). Only a request may be linked: a
`Child.linked` of a mode or an invocation node is refused. A missing or
wrong `startWith` is a compile error.

## Modes

`Child.modes` gives a state machine. `enter(child, mode, argument, to?)`
switches to a mode, ending the one before. A `Child.modes` case may not be
an invocation node.

## Provided values

A child may use what its ancestors provide, by name: its handlers'
**`provided`** field. A `uses` that the child's ancestors do not provide
is a compile error, and so is a `uses` that the actor does not provide.

## Requirements

An actor's **requirements** (`Actor.RequirementsOf`) are computed from its
implementation: each function it may call and each actor it may create,
transitively. A missing one is a compile error where the program runs.
Calls to other actors by id are not requirements, because that actor may
live in another process.

:::caution[Limits of the types]
Give children as one record, typed with a type alias rather than an
`interface`. The types read children twelve levels deep; flatten deeper
requests.
:::

## See also

- [Handlers](/docs/reference/handlers/) lists the handlers and operations.
- [Patterns](/docs/guides/patterns/) shows timers and approvals built from
  children.
