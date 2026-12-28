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

## What a caller holds

A stream's producer runs ahead of its caller, but not without bound. An
element answered and not yet read (taken from the Channel) is held for
its caller. While a caller holds 10,000 elements, or 8,000,000
characters of their JSON, the producer waits until it reads:

- a function run holds its next element until there is room for it;
- an actor's turn that would leave its caller holding more is not
  applied: the actor stays as it was, and the message waits, with the
  later messages of the same invocation behind it, until the caller has
  read enough. The actor's other messages go on meanwhile.

Where a caller holds nothing, one element, or a whole turn's elements,
is admitted however large: one element longer than 8,000,000
characters, or a turn of 12,000 elements, still goes on, held alone.

```ts
// the caller reads one element at a time: the stream's producer
// never gets more than 10,000 elements ahead of it
yield* Ch.runForEach(feed.watch(), (e) => slowly(e))
```

## What a callee holds of its input

The input a caller sends is bounded the same way, by its own two
numbers. A callee holds an element from when it is sent until it
applies it: a turn of the actor handling it is saved, or a function run
takes it. While a callee holds 10,000 elements of one sender's input on
one invocation, or 8,000,000 characters of their JSON, that sender
waits:

- a caller in Effect code takes its next element from its own input
  only once there is room, so `Http.handler` reads a request's body
  only as fast, and `Http.provider` sends an element only as the
  request's body is read;
- an actor's turn that would leave its callee holding more of its input
  is not applied, and waits, as for output.

An actor that calls is bounded as a receiver too: its callee's turn
(or a function run's next element) that would leave it holding more
than 10,000 elements of output it has not applied waits. So every
stream is bounded in both directions.

```ts
// the actor applies one element per turn, and its turns wait for this
// caller to read: the caller then takes at most 10,000 more elements
// from `numbers` than the actor has applied, however fast they come
yield* Ch.runForEach(Ch.pipeTo(numbers, echo.echo()), (n) => slowly(n))
```

Laws: a sender holds back once its callee holds the bound of its input,
and goes on once the callee applies some; one element is always
admitted where the callee holds none; nothing is lost or reordered.
Memory, SQLite, Effect Cluster and Cloudflare keep this bound now.
Golem keeps it for every caller outside an actor (Effect code in a
function's worker, and HTTP); an actor's own calls there take it next
(ticket 111).

## When two parties wait on each other

Two parties that each wait for room on the other's stream, both full,
would wait for ever. The provider follows the waits instead. When a
wait closes a cycle (each party waiting on the next, and the last on
the first), the call whose stream that wait is on ends. Its caller
hears `Unavailable` with reason `BackpressureCycle`, whose `chain`
names the parties in order, and its callee is let go:

```ts
// for each element the echo answers, `loop` sends it two more: its
// stream to the echo fills, then the echo's back to it
const why = yield* Ch.runDrain(Ch.pipeTo(seed, loop.go("b")))
// the loop's request to the echo ended:
// Unavailable, BackpressureCycle, chain (each party with its call):
//   actor bcecho/<id> (call <h>) -> actor bcloop/<id> (call <h>)
//   -> actor bcecho/<id> (call <h>)
```

Laws:

- A cycle of actors ends at once: an actor's turn waiting for room is a
  fact the provider sees.
- A cycle through a function run is not detected, and waits, as
  programs writing each other through bounded pipes do. A run may take
  its input in a fiber the provider cannot see, so no rule could tell a
  stuck run from a slow one without ending some live calls. A caller in
  Effect code is no party either.
- A chain of waits that ends at a party waiting on nobody is no cycle,
  and nothing ends.

Memory and SQLite keep this now. Effect Cluster detects it only if it
can be as exact there (ticket 111). On Cloudflare and Golem, whose
actors share no store to see a cycle in, a cycle waits (decision 800).

A caller that goes away holds nothing from then on, so a producer
waiting on it goes on at once; its call is interrupted as usual. One
rule, with one number, says when, on every provider: a caller is let go
when its provider takes it as gone.

- When the provider is told (the caller interrupts its call, or closes
  the Channel early), that is at once.
- When it is not told, that is once the caller's liveness lease has
  gone unrenewed for 10 seconds. A caller renews its lease every
  second: on Effect Cluster one lease per process, on Cloudflare one per
  Worker request (and one per function object whose code calls), each
  renewed by one timer however many calls it has open. Its calls are
  then fenced: one still running is interrupted and its record
  collected, so what was held for it goes and its producer goes on; one
  that had ended keeps its end 15 minutes, so a caller that was only
  stalled hears it when it resumes.
- A caller cut off but alive (its lease renewed) keeps its calls however
  long it is cut off, and hears every element once when it reconnects.
  One that comes back after its calls were fenced hears interruption.
- On memory and SQLite the caller shares the provider's process, so it
  is there or known gone, and needs no lease.
- On Golem the same rule holds with the same numbers. A caller over
  HTTP is let go at once when Golem ends its router (its client gone),
  and a caller in Effect code inside a Golem agent when it is done with
  its call. Otherwise each poll of the call's inbox renews the lease (a
  router, or a function's worker, polls at least every 250 ms while the
  call is open), and a call whose caller has not polled for 10 seconds
  is fenced, whether or not Golem still runs that caller.

A function called through the provider (`ShemProvider.remote`) runs
ahead of its caller within the same bound. A submitted invocation's
receipt is not bounded: its record keeps every element for whoever
attaches.

Over HTTP the caller is `Http.handler`. It takes an element from the
call only as the response's body is read, and the servers Shem runs
(a Cluster runner's HTTP port, the Cloudflare Worker) write the body
only as the client takes it. So a slow HTTP client holds the producer
back just as a slow caller in Effect code does. To keep that, serve
`Http.handler` from a server that reads the body only as its socket
drains (on Node, await `drain` whenever `res.write` returns `false`, as
a Cluster runner's port does).

Every provider keeps this bound: memory, SQLite, Cloudflare, Effect
Cluster and Golem. One platform limit: Golem takes a router's whole
response body whether or not the client reads and keeps it for the
client, so there the producer is held back by what Golem has taken, at
Golem's pace, not by the client's reading (see
[Golem](/docs/providers/golem/)).

## Order within a stream

Whatever order the platform delivers a stream's messages in, a caller
hears one streaming call the same way on every provider (decision 462):

```ts
// `upto`, from the top of this page, on any provider: the platform may
// deliver 3 before 2, or the end before 3; the caller still hears
const heard = yield* Ch.runCollect(Fn.client(Upto)({ to: 3 })) // [1, 2, 3]
```

The laws:

- **In order, each once.** The elements come in the order emitted, each
  exactly once, so `take(n)` keeps the first n and a fold sees them in
  sequence.
- **The end last.** The result, failure or interruption comes once,
  after every element emitted before it. An element the platform
  delivers after the end is waited for, not dropped.
- **Nothing after the end.** No `emitted` handler runs after
  `response`.
- **One run.** A call run again after a restart is heard as one run,
  or ends interrupted.
- **Your own end is at once.** When the caller interrupts the call, or
  the provider takes the caller as gone, or the run it heard is lost,
  the end is heard at once and the rest of the stream is not.

Each element carries its index in its stream and the end carries how
many came before it, so the receiver puts them in order and holds the
end until they are in. Elements a caller *sends* to a method that
receives are another direction: one that reaches it after the callee
ended is dropped.

## Limits

- Between different calls, and between a stream and other messages,
  Shem keeps no order: where that matters, let the receiver's state say
  what comes next.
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
