---
title: Why Shem
description: The design choices behind Shem, from typed definitions and pure actors to durable turns, provider independence and agents as actors.
---

Shem rests on a few decisions that reinforce each other. This page explains
what each one means and what it buys you, so the rest of the documentation
reads as consequences rather than rules.

## Definitions apart from implementations

A **definition** is a contract: a name and Schemas for everything a
function or actor takes and gives. An **implementation** gives that
contract behavior. The two are separate values.

```ts
const Price = Fn.define("price", {
  argument: { item: Schema.String },
  result: Schema.Number,
  error: Schema.Literal("unknown item")
})

const program = Effect.gen(function* () {
  const p = Fn.client(Price)   // needs only the definition
  return yield* p({ item: "tea" })
})
```

Callers depend on the definition alone. The type of `program` records that
it needs `Price` available, and running it without an implementation, local
or remote, is a compile error. You find a missing piece when you build, not
when a call fails in production.

## Pure actors

An actor processes one input per **turn**, in three parts: decide, then
evolve the state, then outputs. A handler sees the state from before the
turn and returns its new state and the operations it requests. It performs
no side effects itself.

Purity is what makes the rest possible. Shem records each turn, so it can
replay an actor exactly, compute its outputs again, and restore it after a
restart. Side effects belong in functions, which run outside actors; a
request may reach one more than once, so it uses its idempotency key.

## One invocation model

Calling a function and calling an actor's method are the same thing: an
**invocation**. It has one argument, zero or more streamed **elements** in
each direction, and exactly one end: a **result**, an **error**, or an
**interruption**.

One model covers a single request and reply, a stream of tokens from a
model, and a conversation that sends and receives at once. Because every
invocation ends exactly once, a caller always learns how it ended, and
interruption is an outcome you handle, not a lost reply.

## Durability per turn

Each turn is atomic: a handler that throws changes nothing. On a
persistent provider, each turn's state is saved, and timers, scheduled
calls, triggers and unfinished requests are kept in the store, so a
restart resumes the work.

Requests are sent at least once, each with an idempotency key derived from
the invocation that made it, so a retry is recognized and deduplicated.
Durability is a property of the model, not a feature you add per actor.

## Provider independence

A **provider** is the platform under the actors: memory for tests, SQLite
on one machine, or a distributed platform. Your actors and functions do not
name it. You choose it where the program runs, as a Layer:

```ts
const env = ShemProvider.host(counter).pipe(
  Layer.provideMerge(ShemProvider.memory))
```

Swapping `ShemProvider.memory` for `ShemProvider.persistent` over a SQLite
store changes where state lives, not what the actors mean. The same
implementations run on Effect Cluster, Golem and Cloudflare through their
own `host`.

## Schemas for everything

Every value that crosses a boundary has a Schema: arguments, results,
errors, elements, state, and constructor arguments. Shem writes each value
as its Schema's JSON and reads it back, comparing the two. A value either
round-trips exactly or is refused as a defect, never written garbled.

This gives you one description of a value for the wire, the store, HTTP,
and the tools a model calls. See [Values](/docs/concepts/values/) for the
details and limits.

## Agents as actors

An agent is a long-lived, stateful process that calls a model, runs tools,
takes steering, and must survive restarts. That is an actor. A
**harness** runs the agent loop as one: each model step is a request to a
function, each tool call is a request too, and the conversation is the
actor's state.

So an agent gets everything an actor has: typed clients, streaming events,
durability, idempotency, and any provider. The same harness definition has
more than one implementation, so callers do not change when the loop does.

## See also

- [The model](/docs/the-model/) puts these ideas on one page.
- [Agents and harnesses](/docs/guides/harnesses/) shows an agent in code.
