---
title: Invocations
description: The one model behind every call in Shem, with one argument, streamed elements both ways and exactly one end.
---

Every call in Shem, to a function or to an actor's method, opens an
**invocation**. It is the one model for request and reply, for streams, and
for two-way conversations, so once you know it you know how every call
behaves.

```ts
const Upto = Fn.define("upto",
  { argument: { to: Schema.Number }, emits: Schema.Number })
const upto = Fn.implement(Upto)(({ to }) =>
  Ch.fromIterable(Array.from({ length: to }, (_, i) => i + 1)))

yield* Ch.runCollect(Fn.client(Upto)({ to: 3 }))   // [1, 2, 3]
```

## The shape of an invocation

An invocation has:

- one **argument**, the value it starts with;
- zero or more **elements** each way: those it **emits** to its caller,
  and those it **receives** from its caller;
- exactly one end: a **result**, an **error**, or an **interruption**.

The two sides are the **caller** and the **callee**. In a handler, the
`caller` field is the handle on the caller (a method's machine's) and
`callee` the handle on the callee (a handled call's). The signature in the
definition gives the Schema of each part. **Call** and **invoke** name the
act; the invocation is the thing from start to end.

## Exactly one end

Every invocation ends, and ends once. Success gives the result, failure
gives the error, and interruption means it was stopped before either. A
signature without `error` cannot fail, so its only ends are a result and an
interruption.

Inside an actor, the end of a call arrives at `on.response.<call>` as a
**response**, Effect's `Exit`:

| Response | Test |
| --- | --- |
| success | `Exit.isSuccess(response)`, then `response.value` |
| failure, with its declared error | `Exit.findErrorOption(response)` |
| interruption | `Exit.hasInterrupts(response)` |

An invocation the actor serves that ends in a way it did not make
arrives at `on.ended.<method>` as an `outcome`, an `Exit` too.

A crashed implementation is reported as a defect, and its call ends as
interrupted. So does a handler that throws.

## Streaming in both directions

A call that streams nothing is an Effect. A call that streams is a Channel:
`Channel<emits, error, result, receives>`. Run it with `effect/Channel`.

A caller sends no end of input. A receiving callee decides when it has
heard enough, here at a 0:

```ts
const Sum = Fn.define("sum", { receives: Schema.Number, result: Schema.Number })
const sum = Fn.implement(Sum)(() =>
  Fn.fold(0, (total, n: number) => n === 0 ? Cause.Done(total) : total + n))

yield* Ch.runDrain(Ch.pipeTo(Ch.fromIterable([1, 2, 0]),
  Fn.client(Sum)()))                                // 3
```

Actor methods stream the same way. A method's machine emits with `emit`,
which sends what its signature `emits`, and hears its caller's elements
in its `received` handler.

## Handles and serving

An actor **serves** the invocations of its methods: it is their callee.
Each one it serves has a **handle**, a value that names it. A node's
`serving` field holds the handles of its open invocations, by method and
keyed by invocation id. With a handle, a later turn, or another method,
can stream to the invocation or end it: `emitFor(h, v)`,
`succeedFor(h, v)`, `failFor(h, e)` or `interrupt(h)`. When one ends
in a way the actor did not make (not by its own `succeedFor`, `failFor`
or `interrupt`), because its method's machine ended it or its caller
interrupted it, the actor hears `ended`, with the `outcome`, an `Exit`.

A streamed call hears only what is emitted on its invocation after it
opens: an element emitted before it opened, to the invocations served
then, is not replayed to it. Calls reach an actor in no set order (see
[No message ordering](/docs/concepts/turns/#no-message-ordering)),
even from one caller, so a caller that must hear an element waits until
the actor serves its invocation (an answer the actor gives from
`serving`), not for a while.

An invocation stays open past its first turn when a method's machine
(`Method.implement`) handles it, or when a one-turn method parks it with
`park()`; see
[Implementations](/docs/concepts/implementations/#parking). A handle kept
in state takes its Schema from its method, `Fn.incomingSchema(D.methods.m)`,
so `succeedFor` checks the result against that method.

## Interruption

Interruption is an outcome, not a lost reply. An actor interrupts an
invocation it made, or one it serves, with `interrupt(h)`. A client that
goes away over HTTP, by cancelling the stream or aborting the request,
interrupts its invocation. When a provider's scope ends, its running calls
are interrupted.

## Arguments are checked

Calls check their argument against the definition when they run. One that
does not conform, such as 1.5 for a `Schema.Int`, is a defect. A result,
error or element that its Schema refuses to encode is a crash of the
call, as a throw is: the implementation's host reports it, and the call
ends interrupted, whether the implementation is local or remote. One that
a remote answers without conforming is a defect at the client.

## Receipts

An invocation started with `submit` is durable: its receipt is data, and
any process sharing the provider can attach to it again.

```ts
const receipt = yield* c.add.submit({ by: 5 })
const call = yield* Invocation.attach(Counter)(receipt)
```

The attached call hears each element once and its end. Interrupting it
interrupts the invocation, and every later attach then ends interrupted
at once. See
[Durability](/docs/guides/durability/).

A receipt's record is kept for a retention after the invocation ends
(24 hours unless set; one submission can ask its own with
`Invocation.withRetention`, up to `ShemProvider.MaxReceiptRetention`).
An attach that starts at or after that deadline fails with
`ReceiptNotFound`; one that started before hears everything. Over
HTTP one attach request waits at most 50 s, then answers "still
running", and the client attaches again (see
[HTTP](/docs/guides/http/#long-calls-still-running)).
See [Durability](/docs/guides/durability/#retention).

## See also

- [Streaming](/docs/guides/streaming/) works through streaming calls.
- [Clients](/docs/concepts/clients/) shows each kind of call.
