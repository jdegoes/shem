---
title: Streaming
description: Functions and methods that emit elements to their caller or receive elements from it, written and called as Effect Channels.
---

An invocation carries one argument and one end, but it may also carry
**elements** in between: values it **emits** to its caller, or values it
**receives** from it. This page shows how to declare streaming functions,
implement them as Channels, and run them from a program.

```ts
import { Cause, Effect, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Fn } from "shem"

const Upto = Fn.define("upto",
  { argument: { to: Schema.Number }, emits: Schema.Number })
const upto = Fn.implement(Upto)(({ to }) =>
  Ch.fromIterable(Array.from({ length: to }, (_, i) => i + 1)))

const Sum = Fn.define("sum", { receives: Schema.Number, result: Schema.Number })
const sum = Fn.implement(Sum)(() =>
  Fn.fold(0, (total, n: number) => n === 0 ? Cause.Done(total) : total + n))
```

## Elements each way

A signature declares streams with two optional parts:

| Part | Meaning |
| --- | --- |
| `emits` | elements the callee sends to its caller before it ends |
| `receives` | elements the caller sends to the callee while it runs |

Both are Schemas, like `argument`, `result` and `error`. A signature may
have either, both, or neither. The end is still exactly one result, error
or interruption; elements come before it.

An `emits` or `receives` typed never, such as `Schema.Never` or an empty
union, streams nothing, and the call is an ordinary Effect.

## Implementing a stream

A function implementation returns an Effect when it answers one value, and
a **Channel** when it streams. A function that emits returns a Channel of
its elements; the Channel's end is the invocation's result. In the example
above, `upto` emits `1` to `to` and ends.

A function that receives reads what its caller sends from the Channel's
input. A caller sends no end of input, so a receiving callee decides when
it has heard enough. In `sum`, a `0` means "that is all".

`Fn.fold(initial, step)` covers the common case: it keeps a running value,
and `step` returns either the next value or `Cause.Done(result)` to end
the invocation. Any Channel works for the general case.

## Calling a stream

A client gives one call per function or method. A call that streams is a
`Channel<emits, error, result, receives>`, not an Effect. Run it with the
functions in `effect/Channel`:

```ts
const program = Effect.gen(function* () {
  const upto = Fn.client(Upto)
  const all = yield* Ch.runCollect(upto({ to: 3 }))       // [1, 2, 3]

  const sum = Fn.client(Sum)
  yield* Ch.runDrain(
    Ch.pipeTo(Ch.fromIterable([1, 2, 0]), sum()))          // 3
})
```

To send elements to a receiving call, pipe a Channel of them into it with
`Ch.pipeTo`. To handle each yielded element as it arrives, use
`Ch.runForEach`:

```ts
yield* Ch.runForEach(Actor.client(Counter)({ start: 0 }).watch(),
  (n) => Effect.log(n))
```

## Streaming methods

Actor methods stream the same way. A method with `emits` is called as a
Channel, and its implementation is usually a method's machine,
`Method.implement`, that emits elements with `emit` and ends with
`succeed`:

```ts
const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: { watch: { emits: Schema.Number } }
})

const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument }) => ({ state: argument.start }) },
  methods: {
    watch: Method.implement(Counter.methods.watch)({
      on: { start: ({ emit, succeed }) => [emit(1), emit(2), succeed()] }
    })
  }
})
```

A method's machine that receives elements handles each one in its
`received` handler, as `element`. Inside an actor, a call's elements
arrive at `on.emitted.<call>`; a `Call.handled` call can transform them
on the way. See [Calls and modes](/docs/concepts/calls-and-modes/) for
the handlers and operations.

## Streams in a harness

A harness's `prompt` method emits `Harness.Event`s (text, tool calls and
their results) and ends with a `Harness.Reply`. Model steps are streaming
function calls too, so harnesses run on every provider. See
[Harnesses](/docs/guides/harnesses/).

## Limits

- A stream's elements and its end are messages like any other: Shem keeps
  no order between messages, so where order matters, let the receiver's
  state say what comes next. An element that arrives after its end is
  dropped, on every provider.
- Calls that are one value have `trigger` and `triggerAt`; streaming calls
  do not.
- Policies (`Policy.retry`, timeouts) apply only to functions that answer
  one value, because retrying a stream would repeat elements its caller
  has already seen. Bound a stream with a timer instead.

:::note[Receiving over HTTP]
Over HTTP, a method that receives takes its elements as NDJSON lines of
the request's body, read while the answer streams back, and
`Http.provider` sends them so: see
[Sending elements](/docs/guides/http/#sending-elements).
:::

## See also

- [Invocations](/docs/concepts/invocations/)
- [HTTP](/docs/guides/http/): streaming methods as NDJSON
