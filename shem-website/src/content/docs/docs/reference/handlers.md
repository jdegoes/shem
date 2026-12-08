---
title: Handlers
description: Reference for Shem's handlers, the handler context, the operations a handler returns, and the child actor constructors.
---

A **handler** is a pure function that processes one input in one turn. It
takes one context object and returns its outputs, or `{ state, do }` to
change state too, or `undefined` to ignore the input. This page lists every
handler, context field and operation.

```ts
on: {
  start: ({ state, client }) => [client(Price)({ item: state.item })],
  done: {
    price: ({ input, succeed, fail }) =>
      input.ok ? [succeed(input.result)]
        : input.interrupted ? [] : [fail(input.error)]
  }
}
```

A handler sees the state from before the turn. A turn is atomic: a handler
that throws, or an output that does not encode, changes nothing and is a
defect, and the invocation it belongs to ends as interrupted.

## Handlers

| Handler | Input |
| --- | --- |
| `start` | I started (after my linked children) |
| `received` | (invocation, request) an element arrived on my own invocation |
| `yielded.<child>` | a child yielded an element |
| `done.<child>` | an unlinked child ended |
| `served.<method>` | (actor) one I serve ended in a way I did not make |
| `stopping` | (not the actor) I am being removed: my last turn |
| `methods.<method>` | (actor) a one-turn method was invoked |

`done` and `served` carry `ok` with `result`, or `ok: false` with `error`
or `interrupted`. `served` is heard when an invocation the actor serves
ends in a way it did not make (not by its own `succeedFor`, `failFor` or
`interrupt`): by its invocation child, or by its caller interrupting. An
actor's `on.start` runs once, when it is created, not when it is restored.

A handler that could never run is refused when the implementation is
built: `received` where nothing is received, an actor's own `stopping` or
`received`, and an `on.served` handler for what is not a method. A
one-turn method's invocations are served too, once parked.

## Context fields

| Field | Meaning |
| --- | --- |
| `input` | What the turn processes: a signal or a message |
| `state` | The state from before the turn |
| `argument` | (one-turn method) the method's argument |
| `caller` | (invocation, one-turn method) my own handle, as the callee |
| `callee` | (request) my own handle |
| `children` | Handles of the requests and modes I started |
| `serving` | (actor) handles of my open invocations, by method |
| `scope` | What my ancestors provide |
| `self` | My actor's id |
| `client` | Builds requests, outputs of the turn (not [client values](/docs/concepts/clients/)): `client(id).m(argument)`, `client(F)(argument)` |

An invocation gets its argument through `init`, or, without a `state`, as
its state. The context also holds the operations below.

:::caution[Records keyed by invocation id]
A `Child.many` slot's handles and each method's `serving` are records keyed
by invocation id. A handle read by a key that is not there is undefined,
though TypeScript types it as present, so check it before use.
:::

## Operations

A handler's outputs are built only by operations; any other output is a
compile error.

| Operation | Effect |
| --- | --- |
| `emit(v)` | yield an element to my caller (or my parent) |
| `succeed(v)` | end my own invocation with its result |
| `fail(e)` | end my own invocation with an error (if it declares one) |
| `send(h, v)` | send an element to an invocation I made |
| `call(child, argument, to?)` | start a request (`to`: actor id) |
| `enter(child, mode, argument, to?)` | switch a `modes` child |
| `emitFor(h, v)` | yield an element on another invocation I serve |
| `succeedFor(h, v)`, `failFor(h, e)` | end another invocation I serve |
| `interrupt(h)` | interrupt one I made (its child goes: no `done`) or serve |
| `park()` | (a one-turn method) keep my invocation open past the turn |

A request built with `client` is an output too. A request no child awaits
must end in `.forget()`, which sends it and drops the outcome.
A `call` to a busy `one` slot, or to a `Child.many` key that holds an open
request, replaces that request: it is interrupted, and its `done` does not
run.

## Child constructors

| Constructor | Meaning |
| --- | --- |
| `Child.one(x)` | at most one child, started with `call` |
| `Child.linked(x)` | exactly one, lives and dies with its parent |
| `Child.many(x)` | any number, keyed by invocation id: fan-out |
| `Child.modes({ a: x, b: y })` | a state machine's modes: one at a time |

`x` is a node type, `Child.invocation`, `Child.request` or `Child.mode`, or
inline: a function or method definition (a request that passes elements up
and ends with its callee), or, in `modes`, a Schema (a mode that only holds
data). A linked child starts with its parent, from `startWith`.

## Writing handler tables

Write a `yielded`, `done` or `served` table as an object literal. One held
in a variable typed with an index signature (`Record<string, H>`) is not
checked at each key, so a handler typed for one child's outcome may hear
another's.

## See also

- [Child actors](/docs/concepts/child-actors/) explains the slots.
- [Turns](/docs/concepts/turns/) explains what a handler may assume.
