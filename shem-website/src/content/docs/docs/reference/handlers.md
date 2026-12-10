---
title: Handlers
description: Reference for Shem's handlers, the handler context, the operations a handler returns, and the constructors of calls and modes.
---

A **handler** is a pure function that processes one input in one turn. It
takes one context object and returns its outputs, or `{ state, do }` to
change state too, or `undefined` to ignore the input. This page lists every
handler, context field and operation.

```ts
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
```

A handler sees the state from before the turn. A turn is atomic: a handler
that throws, or an output that does not encode, changes nothing and is a
defect, and the invocation it belongs to ends as interrupted.

A reaction with any key besides `state` and `do` (`does`, say) is a
compile error, on the handler's line; for a one-turn method, where the
actor's config is given.

## Handlers

| Handler | Hears | Context |
| --- | --- | --- |
| `start` | I was created | `argument` |
| `received` | an element on my own invocation | `element` |
| `emitted.<name>` | a call (or my mode) emitted | `element`, `key` |
| `response.<name>` | an unlinked call (or my mode) ended | `response`, `key` |
| `ended.<method>` | (actor) one I serve ended, not by me | `outcome`, `key` |
| `stop` | (not the actor) I am being removed | `reason` |
| `methods.<m>` | (actor) a one-turn method invoked | `argument`, `caller` |

`<name>` is a call's name or a mode's. `received` is heard by a method's
machine and by a handled call. Their laws:

- `start` runs once, at creation (not when the machine is restored),
  after its linked calls have opened and before any other handler of it.
  With a `state` declared, it returns `{ state, do? }`: it is required
  when the state's type excludes null, and the state is null until it
  runs.
- A machine without a `state` holds its argument: its handlers see
  `argument` and no `state`, and answer outputs only.
- A `response` is an `Exit`: a success (`Exit.isSuccess`, then
  `response.value`), a failure (`Exit.findErrorOption`), or an
  interruption (`Exit.hasInterrupts`). `outcome` is an `Exit` too.
- `key` names a `Call.many` call (or the mode).
- `ended` is heard when an invocation the actor serves ends in a way it
  did not make (not by its own `succeedFor`, `failFor` or `interrupt`):
  by its method's machine, or by its caller interrupting.
- `stop` is a node's last turn: it may send but not call.

A handler that could never run is refused when the implementation is
built: `received` where nothing is received (a method that receives
nothing, a callee that emits nothing), an actor's own `stop` or
`received`, a `response` for a mode written as a Schema (it never ends),
an `on` key that is no handler, a record key that is no part of a
machine, and an `on.ended` handler for what is not a method. A one-turn
method's invocations are served too, once parked.

A **signal** is a fact the runtime tells a machine about itself and its
calls, named after Akka Typed's signals.

## Context fields

| Field | Meaning |
| --- | --- |
| `argument` | What the machine was created with (one-turn: the method's) |
| `state` | The state from before the turn (only with a `state` declared) |
| `caller` | (method's machine, one-turn method) my handle on the caller |
| `callee` | (a handled call) my handle on the callee |
| `calls` | Handles of my open calls |
| `mode` | My current mode's `{ mode, state, handle }`, or undefined |
| `serving` | (actor) handles of my open invocations, by method |
| `provided` | What my ancestors provide |
| `self` | My actor's id |
| `request` | `request.<call>(argument, to?, { key }?)` |
| `trigger` | `trigger.<call>(argument, to?)` |

The context also holds the operations below.

:::caution[Records keyed by invocation id]
A `Call.many` slot's handles and each method's `serving` are records keyed
by invocation id. A handle read by a key that is not there is undefined,
though TypeScript types it as present, so check it before use.
:::

## Operations

A handler's outputs are built only by operations; any other output is a
compile error.

| Operation | Effect |
| --- | --- |
| `request.<call>(argument, to?, { key }?)` | start a call (`to`: actor id) |
| `trigger.<call>(argument, to?)` | send to a call, and hear nothing back |
| `emit(v)` | emit an element (my `emits`, or my `emit` Schema) upward |
| `succeed(v)` | end my own invocation with its result |
| `fail(e)` | end my own invocation with an error (if it declares one) |
| `send(h, v)` | send an element to an invocation I made |
| `enter(mode, argument?, to?)` | switch to a mode (none if it takes none) |
| `emitFor(h, v)` | emit an element on another invocation I serve |
| `succeedFor(h, v)`, `failFor(h, e)` | end another invocation I serve |
| `interrupt(h)` | interrupt one I made (it goes: no `response`) or serve |
| `park()` | (a one-turn method) keep my invocation open past the turn |

Their laws:

- `request.<call>` names a key of `calls`; a request to an undeclared call
  is a compile error.
- A request to a `one` slot holding an open call, or under a `Call.many`
  key that holds one, replaces it: the earlier call is interrupted (its
  callee hears so, if it was sent) and its `response` runs with the
  interruption. Every request gets exactly one `response`.
- `trigger.<call>` names a key of `calls`, and takes exactly the calls
  `request.<call>` takes (a `Call.one` or `Call.many` of a function, a
  method or `Actor.create(D)`, surely there, not linked, of one
  definition; not a mode), with the same argument and, for a method, its
  actor's id; it takes no `{ key }`. A trigger to an undeclared call is
  a compile error: declare it, so the actor's requirements are known.
- A trigger sends the definition its call holds, so what the types check
  is what the run time sends; a call typed as a union of signatures sends
  the one it holds, its argument fitting every member.
- Nothing comes back from a trigger: no `response` or `emitted` handler
  runs for it, and it takes no place in its call (`calls.<call>` is
  unchanged; a `Call.one` with an open request may still be triggered).
- `enter` removes the mode before, and its `response` does not run.
  `argument` is left out for a mode that takes nothing.
- `mode.state` is read-only; a mode that is a call has none.
- `next` moves a mode that succeeded to the mode its table names, after
  `on.response.<mode>`, unless that handler entered a mode.
- `park()` keeps an invocation open exactly as `Method.implement(m)({})`
  would hold it. Parking and ending one invocation in one turn is a
  defect; the end stands.

## Calls and modes

| Constructor | Meaning |
| --- | --- |
| `Call.one(x)` | at most one call at a time, started with `request` |
| `Call.linked(x)` | exactly one, lives and dies with me |
| `Call.many(x)` | any number, keyed by invocation id: fan-out |
| `Call.handled(F, { … })` | handlers of its own (inside one, many, linked) |
| `Method.implement(D.methods.m)({ … })` | a method's machine |
| `Mode.make({ … })` | a mode with behavior of its own |

`x` is a function's definition, an actor's method, `Actor.create(D)`, or
`Call.handled(F, { … })`. A linked call starts with me, from
`startWith`, a function of my argument. A machine's `modes` record maps
each mode's name to a Schema (a mode that holds data), a definition (a
mode that is a call), or `Mode.make(…)`. A mode and a call may not share
a name. A machine's `next` maps a mode that ends to the mode it moves to,
by name (entered with the result) or by the result's `_tag` (entered with
its other fields); a mode that takes nothing is entered with nothing. A
call's or mode's `uses` names, by Schema, what it reads from its
ancestors' `provides`.

## Writing handler tables

Write an `emitted`, `response` or `ended` table as an object literal. One
held in a variable typed with an index signature (`Record<string, H>`) is
not checked at each key, so a handler typed for one call's response may
hear another's.

## See also

- [Calls and modes](/docs/concepts/calls-and-modes/) explains calls and
  modes.
- [Turns](/docs/concepts/turns/) explains what a handler may assume.
