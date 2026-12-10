---
title: The model
description: Shem's model on one page, covering actors, functions, invocations, turns and actor ids, with a table of the terms.
---

Shem has two kinds of things, **actors** and **functions**, and one way to
use them, the **invocation**. This page states the whole model briefly;
the concept pages expand each part.

```ts
const Price = Fn.define("price", {             // a function definition
  argument: { item: Schema.String },
  result: Schema.Number,
  error: Schema.Literal("unknown item")
})

const Counter = Actor.define("counter", {      // an actor definition
  make: { start: Schema.Number },              // its constructor
  methods: {
    next: { result: Schema.Number },
    watch: { yields: Schema.Number }           // streams to the caller
  }
})
```

## Definitions and implementations

Each actor and each function comes in two parts. An **actor definition**
declares a constructor and a record of **methods**; an **actor
implementation** gives it behavior. A **function definition** declares a
computation outside actors; a **function implementation** executes it.

Callers need only definitions. Implementations are supplied where the
program runs, and a missing one is a compile error.

## Clients and composition

A **client** is a value you call, typed from a definition. Its calls need
what they reach to be available where they run. A definition is an
address and does not compose; clients do. Function clients compose with
operators such as `Fn.andThen` into a **composite**, and actor clients
join with `Actor.taggedUnion` into a **union**. Both are
**client-side**, with no name and nothing deployed. Implementing a
function's definition with a composite, `Fn.implement(F)(composite)`,
implements `F` with the composite: it becomes a named function,
**server-side**, deployed like any other.

An **interceptor** wraps calls without changing what they reach:
client-side on a function client or one actor's client, server-side on
an implementation. See
[How the pieces fit](/docs/concepts/pieces/).

## Invocations

Calling a method or a function opens an **invocation**. It has one
**argument**, zero or more streamed **elements** each way, and exactly one
end: a **result**, an **error**, or an **interruption**.

The two sides of an invocation are the **caller** and the **callee**. An
element sent to the caller is one the invocation **yields**; one sent by
the caller is one it **receives**.

## Turns

An actor processes one **input** per **turn**. The input is either a
**message** (one of its methods invoked) or a **signal**, a fact the
runtime reports about the actor and its calls: it started, an element
arrived, a call ended.

In each turn the actor decides, then evolves its state, then produces
outputs. Implementations are pure: the invocations they request happen
outside them, in functions and in other actors.

## Actors and ids

An **actor id** names one concrete actor, local or remote. You get an
actor by its constructor argument (the one actor for that argument) or
create a fresh one, and you call it through a **client**. Callers do not
know where the actor runs.

Inside an actor there are no functions, only methods. An actor reaches
the world through its **calls**: each is declared under a name, started
with a **request**, and ends with a **response**, an `Exit`.

## Providers

A **provider** is the platform under everything: memory, SQLite, Effect
Cluster, Golem or Cloudflare. It **hosts** local implementations, routes
calls to definitions implemented elsewhere, and keeps state. Your actors
do not name it.

## Terms

| Term | Meaning |
| --- | --- |
| definition | A name and Schemas: what callers need |
| implementation | The behavior behind a definition |
| method | A named operation an actor offers |
| constructor (`make`) | Creates an actor from its argument |
| invocation | One use of a method or function, from start to its one end |
| argument | The one value an invocation starts with |
| element | One streamed value before the end |
| result, error, interruption | The three ways an invocation ends |
| turn | One input processed: decide, evolve, outputs |
| message, signal | The two kinds of input a turn processes |
| request | What an actor outputs in a turn to invoke something outside it |
| machine | An actor, a method lasting many turns, or a mode with behavior |
| call | What an actor (or a method's machine) declares it calls, under a name |
| response | How a call ended, as an `Exit`: success, failure or interruption |
| mode | What a machine is now; at most one is active at a time |
| actor id | The name of one concrete actor, local or remote |
| client | A value you call, typed from a definition; clients compose |
| composite | A function client built from function clients |
| client-side, server-side | On a client, or deployed with an implementation |
| implement with a client | Give a composite an address: `Fn.implement(F)(c)` |
| interceptor | Wraps calls: on a client, or on an implementation |
| provider | The platform that hosts actors and keeps their state |

The [glossary](/docs/reference/glossary/) has the full list.

## Next

Read the concepts in order, starting with
[Definitions](/docs/concepts/definitions/).
