---
title: Turns
description: How a Shem actor processes one input per turn, what atomicity and purity guarantee, and why messages carry no order.
---

An actor does its work in **turns**. Each turn processes one input, and
everything Shem guarantees about an actor's state follows from that: turns
are atomic, handlers are pure, and an actor runs one turn at a time.

```ts
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument }) => ({ state: argument.start }) },
  methods: {
    // one turn: sees the state before it, returns the state after it
    next: ({ state, succeed }) =>
      ({ state: state + 1, do: [succeed(state + 1)] })
  }
})
```

## Decide, evolve, outputs

A turn has three parts. **Decide** chooses what to do with the input and
records it as a **decision**. **Evolve** applies the decision to the state.
**Outputs** computes the requests and other outputs, from the decision and
the state before it.

With handlers you write all three at once. A handler sees the state from
before the turn and returns its outputs, or `{ state, do }` to change
state too, or `undefined` to ignore the input. Shem records which handler
ran on which input, and that record is the decision.

## Inputs: messages and signals

A turn processes one **input**. It is either a **message**, one of the
actor's methods invoked, or a **signal**, a fact the runtime tells a
machine about itself and its calls (the name is Akka Typed's, whose
signals these follow):

- it started (`start`, with its `argument`);
- an element arrived on its own invocation (`received`, with the
  `element`);
- a call, or its mode, emitted an element (`emitted`, with the `element`);
- a call, or its mode, ended (`response`, with the `response`, an
  `Exit`), or an invocation it
  [serves](/docs/concepts/invocations/#handles-and-serving) ended in a
  way it did not make (`ended`, with the `outcome`);
- it is stopping (`stop`, with the `reason`).

Each handler hears its input in named context fields, not one generic
field.

## Atomicity

A turn is atomic. A handler that throws, or an output that does not
encode, changes nothing: the turn is a defect and the invocation it belongs
to ends as interrupted. On a persistent provider, each turn's state is
saved with the open routes, so a restart resumes from the last turn.

## Purity

Handlers are pure. The engine may run one more than once for a turn, to
replay or to compute outputs, so a side effect in a handler could happen
twice or never. Side effects belong in functions, which run outside the
turn and are not replayed. A request is delivered at least once, so a
function with side effects uses its
[idempotency key](/docs/guides/idempotency/) to make them happen once. A
request in `do` describes an invocation; it happens outside the actor.

## Per-actor consistency

Shem's one consistency guarantee is per actor: an actor runs one turn at a
time over its own state, so that state is consistent.

## No message ordering

Shem keeps no order between messages. Requests in flight at once, triggers
and `triggerAt` calls against calls, timers, triggered requests and
replies may arrive in any order, even from one sender to one actor.

One stream is the exception: a caller hears a streaming call's elements
in the order emitted, each once, and its end after the last (see
[Streaming](/docs/guides/streaming/#order-within-a-stream)).

Where order matters, let the receiver's state say what comes next, or
await one call before making the next.

## At least once, deduplicated

Each message is applied at least once, or once where a provider documents
it. None is lost, and a retry is deduplicated. Requests carry
**idempotency keys** derived from the invoking key and the number of
requests made before, so a replay derives the same keys. See
[Idempotency](/docs/guides/idempotency/).

## Two forms

An actor's interface has a **message form**, the union of its messages,
and a **method form**, a record. Each message carries its method's
signature, so the two translate losslessly.

```ts
const msgs = Actor.messages(Counter)             // message constructors
const byMessage = Actor.messageClient(Counter)(c) // message => call
```

A client has both forms: `Actor.messageClient` for messages and
`Actor.methodClient` for methods.

## See also

- [Handlers](/docs/reference/handlers/) lists every handler and context
  field.
- [Durability](/docs/guides/durability/) covers what is saved per turn.
