---
title: Glossary
description: Shem's vocabulary in alphabetical order, from actor to wire, each term defined in a sentence or two.
---

Shem uses a small, fixed vocabulary, and the documentation uses each term in
one sense only. This page defines them in alphabetical order.

```ts
const Counter = Actor.define("counter", {     // an actor definition
  make: { start: Schema.Number },             // its constructor
  methods: { next: { result: Schema.Number } } // a method and its result
})
```

## A–D

- **Actor**: A stateful unit that processes one input per turn. It comes as a
  definition and an implementation.
- **Actor definition**: What callers need: the actor's name, its constructor,
  and its methods, each with Schemas. Declared with `Actor.define`.
- **Actor id**: The name of one concrete actor, local or remote, which can be
  passed around and serialized. Formed from a fresh id (create) or from the
  constructor argument (upsert).
- **Actor implementation**: What `Actor.implement` supplies: state, handlers and
  child actors. Pure: no side effects.
- **Ambient**: What the provider offers, untyped and dynamic: entries with JSON
  Schemas and dynamic calls with JSON, through `ShemProvider.ambient`.
- **Argument**: The one value an invocation starts with, declared as `argument`.
- **Available**: Typed evidence that a function can be called or an actor
  created (`Fn.Available<F>`, `Actor.Available<D>`), met by a local
  implementation or by the provider.
- **Call**: One invocation as Effect code sees it: an Effect if it streams
  nothing, otherwise a Channel. "Call" and "invoke" also name the act.
- **Caller**, **callee**: The two ends of an invocation.
- **Child actor**: A part of an actor's state that is itself an actor, composed
  into its parent with `Child.one`, `linked`, `many` or `modes`.
- **Client**: How Effect code calls an actor or function. An actor's client has
  a method form and a message form.
- **Constructor**: Creates an actor from its argument, giving the first state.
  Declared as `make`; omitted for a singleton.
- **Decision**: What decide returns and the log records; evolve applies it to
  the state.
- **Definition**: A name and Schemas, all a caller needs. Each actor and
  function has one.

## E–I

- **Effects**: The requests and other outputs a turn produces, computed from the
  decision and the state before it.
- **Element**: One streamed value before an invocation's end: what it yields to
  its caller or receives from it.
- **Error**: The value an invocation ends with on failure. A signature without
  an `error` cannot fail.
- **Factory**: A function that gives a client: `Actor.client`, `Actor.create`,
  `Actor.attach`, `Fn.client`.
- **Forget**: `.forget()` on a request sends it without awaiting its outcome. A
  request no child awaits must be forgotten.
- **Function**: A computation that runs outside actors, such as a model call or
  a tool. It comes as a definition and an implementation.
- **Handler**: A pure function that processes one input in a turn and returns
  outputs, or `{ state, do }`.
- **Harness**: The agent definition, with `prompt`, `steer`, `compact`, `abort`
  and `history`. `Harness.native` runs the loop as an actor; `ClaudeAgent` is an
  adapter.
- **Host**: One actor's engine and the routes of its open invocations. As a
  verb, `ShemProvider.host` installs a local actor implementation.
- **Idempotency key**: Each invocation's key. Requests derive theirs from it and
  their position, so retries and replays are deduplicated.
- **Implementation**: The behavior behind a definition.
- **Input**: What a turn processes: a message or a signal. The handler context's
  `input` field.
- **Interruption**: The end of an invocation stopped before a result or an
  error.
- **Invocation**: One use of a method or a function, from start to end: one
  argument, zero or more elements each way, and exactly one end.

## L–P

- **Linked child**: A child actor that lives exactly as long as its parent,
  started with it from `startWith`.
- **Message**: An input that invokes one of an actor's methods, carrying its
  method's signature.
- **Message form**, **method form**: An actor's interface as the union of its
  messages, or as a record of methods. They translate losslessly.
- **Meta**: Provider-specific metadata on definitions, typed by declaration
  merging on `Meta.Signature` and `Meta.Actor`.
- **Method**: A named operation an actor offers, with Schemas for its argument,
  result, error and elements.
- **Mode**: One state of an actor's state machine. Exactly one is active, and
  entering one ends the others.
- **Needs**: The functions and actors an actor may request, computed from its
  implementation.
- **One-turn method**: A method handled and ended in a single turn.
- **Outcome**: How a request ended, as a child hears it: `ok` with `result`, or
  not `ok` with `error` or `interrupted`.
- **Policy**: Timeouts and `Schedule`-based retries on calls and function
  implementations.
- **Provider**: The platform under the hosts: memory, SQLite, Effect Cluster,
  Golem or Cloudflare. It hosts local implementations and routes the rest.
- **Publish**: Offer a local function to the ambient environment, with
  `ShemProvider.publish`.

## R–W

- **Receipt**: Data returned by `submit` that re-attaches to a durable
  invocation from any process sharing the provider, through `Invocation.attach`.
- **Request**: What an actor emits in a turn to invoke a function or another
  actor's method. The invocation runs outside the actor.
- **Requirements**: What an implementation may do (functions, calls, creations,
  core capabilities), from `Actor.requirements`, for permissions.
- **Result**: The one final value an invocation ends with on success.
- **Running actor**: An actor whose needs are supplied, so its methods can be
  invoked.
- **Scope**: What a child actor may use from its ancestors, by name.
- **Signal**: An input the runtime gives a node about itself and its children:
  it started, an element was received, a child yielded or ended, it is stopping.
- **Signature**: The Schemas of a function or method: `argument`, `result`,
  `error`, `yields` and `receives`.
- **Snapshot**: An actor's state, saved after each turn so restoring is cheap.
- **State**: What an actor knows. Changed only by evolve, and described by a
  Schema.
- **Submit**: Start an invocation whose elements and end are kept, giving a
  receipt.
- **Transport**: What a provider gives a host: send, schedule, report a defect,
  the clock.
- **Trigger**: Send a call without awaiting it (fire and forget). Kept in the
  store until applied.
- **Turn**: One input processed: decide, then evolve, then effects.
- **Wire**: One message between hosts (`init`, `invoke`, `call`, `element`,
  `end`), with values encoded through their Schemas.
- **Workspace**: An actor with files and a shell, relaying to `Sandbox`
  functions.
