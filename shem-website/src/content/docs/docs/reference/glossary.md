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
- **Available**: Typed evidence that a function or an actor can be called
  where a call runs (`Fn.AvailableOf<Fn.SignatureOf<typeof F>>`,
  `Actor.AvailableOf<typeof D>`), met by a local implementation or by the
  provider. It is what a call needs.
- **Call**: One invocation as Effect code sees it: an Effect if it streams
  nothing, otherwise a Channel, typed with what it needs (`R`). "Call" and
  "invoke" also name the act.
- **Caller**, **callee**: The two ends of an invocation.
- **Child actor**: A part of an actor's state that is itself an actor, composed
  into its parent with `Child.one`, `linked`, `many` or `modes`.
- **Client**: A value you call, typed from a definition. A function client
  is a call; it carries its Schemas, composes with other function clients,
  and can implement a function's definition. An actor client has one call
  per method, in a method form and a message form; actor clients join in
  unions (`Actor.taggedUnion`). Not the `client(...)` of a handler,
  which builds requests.
- **Client-side**: On a client: seen only by calls through that client,
  with nothing deployed. Composites, unions of actors and interceptors on
  a client are client-side. The terms client-side and server-side are
  those of gRPC's client and server interceptors.
- **Composite**: A function client built from other function clients by
  an operator (`Fn.andThen`, `Fn.zip`, ...). It is client-side and
  anonymous until it implements a definition, `Fn.implement(F)(composite)`.
- **Constructor**: Creates an actor from its argument, giving the first state.
  Declared as `make`; omitted for a singleton.
- **Decision**: What decide returns and the log records; evolve applies it to
  the state.
- **Definition**: A name and Schemas, all a caller needs: an address and a
  contract. Every actor and named function has one; definitions do not
  compose.

## E–I

- **Effects**: The requests and other outputs a turn produces, computed from the
  decision and the state before it.
- **Element**: One streamed value before an invocation's end: what it yields to
  its caller or receives from it.
- **Error**: The value an invocation ends with on failure. A signature without
  an `error` cannot fail.
- **Factory**: A function that gives a client from a definition:
  `Actor.client`, `Actor.create`, `Actor.attach`, `Actor.fn`, `Fn.client`.
- **Forget**: `.forget()` on a request sends it without awaiting its outcome. A
  request no child awaits must be forgotten.
- **Function**: A computation that runs outside actors, such as a model call or
  a tool. A named function comes as a definition and an implementation; a
  composite of function clients is anonymous.
- **Handle**: A value naming one invocation: one an actor serves (in
  `serving`) or a request it made (in `children`). Used to stream to,
  end or interrupt it.
- **Handler**: A pure function that processes one input in a turn and returns
  outputs, or `{ state, do }`.
- **Harness**: The agent definition, with `prompt`, `steer`, `compact`, `abort`
  and `history`. `Harness.native` runs the loop as an actor; `ClaudeAgent` is an
  adapter.
- **Host**: One actor's engine and the routes of its open invocations. As a
  verb, `ShemProvider.host` installs a local actor implementation.
- **Idempotency key**: Each invocation's key. Requests derive theirs from it and
  their position, so retries and replays are deduplicated.
- **Implementation**: The behavior behind one definition: a Layer for a
  function, hosted with `ShemProvider.host` for an actor. A client can
  implement a function's definition, which gives it an address.
- **Input**: What a turn processes: a message or a signal. The handler context's
  `input` field.
- **Interception**: Wrapping calls without changing what they reach.
  Server-side on an implementation (every caller sees it), client-side on
  a client (only calls through it do). `Fn.intercept`, `Actor.intercept`,
  `Actor.interceptAll`.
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
- **One-turn method**: A method handled in a single turn. Its invocation
  ends there, unless the method parks it.
- **Outcome**: How a request ended, as a child hears it: `ok` with `result`, or
  not `ok` with `error` or `interrupted`.
- **Park**: `park()`, output by a one-turn method, keeps its invocation open
  past the turn, held as an invocation child with no handlers would hold it.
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
- **Requirements** (`Actor.requirements`): What an actor's implementation
  may do (functions, calls, creations, core capabilities), for
  permissions. Not an Effect's requirements, `R`, which for a call are
  what it needs (see Available).
- **Result**: The one final value an invocation ends with on success.
- **Running actor**: An actor whose needs are supplied, so its methods can be
  invoked.
- **Scope**: What a child actor may use from its ancestors, by name.
- **Serve**: An actor serves the invocations of its methods; `serving`
  holds their handles. `served` is heard when one ends in a way the actor
  did not make (not by its own `succeedFor`, `failFor` or `interrupt`):
  by its invocation child, or by its caller interrupting.
- **Server-side**: On an implementation: deployed with it and seen by
  every caller. Implementations, functions implemented by a client
  (`Fn.implement(F)(client)`) and interceptors on an implementation are
  server-side.
- **Signal**: An input the runtime gives a node about itself and its children:
  it started, an element was received, a child yielded or ended, it is stopping.
- **Signature**: The Schemas of a function or method: `argument`, `result`,
  `error`, `yields` and `receives`.
- **Snapshot**: An actor's state, saved after each turn so restoring is cheap.
- **State**: What an actor knows. Changed only by evolve, and described by a
  Schema.
- **Submit**: Start an invocation whose elements and end are kept, giving a
  receipt.
- **Tool**: Something a model may call: a function definition, a named
  client (`Fn.tool`), or an actor's method bound to an actor (`Actor.tool`).
- **Transport**: What a provider gives a host: send, schedule, report a defect,
  the clock.
- **Trigger**: Send a call without awaiting it (fire and forget). Kept in the
  store until applied.
- **Turn**: One input processed: decide, then evolve, then effects.
- **Union of actors**: Actors' clients joined by `Actor.taggedUnion`:
  client-side and anonymous, with one call per part and method.
- **Wire**: One message between hosts (`init`, `invoke`, `call`, `element`,
  `end`), with values encoded through their Schemas.
- **Workspace**: An actor with files and a shell, relaying to `Sandbox`
  functions.
