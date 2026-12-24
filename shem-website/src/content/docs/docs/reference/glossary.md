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
  constructor argument (the actor for an argument, get-or-create:
  `Actor.idFor`).
- **Actor implementation**: What `Actor.implement` supplies: a machine
  (state, calls, modes, handlers) and its methods. Pure: no side effects.
- **Argument**: The one value an invocation starts with, declared as
  `argument`. Every machine's handlers see the argument it was created
  with.
- **Available**: Typed evidence that a function or an actor can be called
  where a call runs (`Fn.AvailableOf<Fn.SignatureOf<typeof F>>`,
  `Actor.AvailableOf<typeof D>`), met by a local implementation or by the
  provider. It is what a call requires.
- **Call**: One invocation as Effect code sees it: an Effect if it streams
  nothing, otherwise a Channel, typed with its requirements (`R`). "Call"
  and "invoke" also name the act. Inside a machine, a call is what it
  declares under a name in `calls` (`Call.one`, `linked`, `many`,
  `handled`) and starts with `request.<call>`.
- **Caller**, **callee**: The two ends of an invocation. In a handler,
  `caller` is the handle on the caller (a method's machine's) and `callee`
  the handle on the callee (a handled call's).
- **Client**: A value you call, typed from a definition. A function client
  is a call; it carries its Schemas, composes with other function clients,
  and can implement a function's definition. An actor client has one call
  per method, in a method form and a message form; actor clients join in
  unions (`Actor.taggedUnion`).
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

- **Element**: One streamed value before an invocation's end: what it emits to
  its caller or receives from it.
- **Emit**: `emit(v)` sends an element of what a signature `emits`, on the
  invocation a node handles.
- **Error**: The value an invocation ends with on failure. A signature without
  an `error` cannot fail.
- **Function**: A computation that runs outside actors, such as a model call or
  a tool. A named function comes as a definition and an implementation; a
  composite of function clients is anonymous.
- **Handle**: A value naming one invocation: one an actor serves (in
  `serving`) or a call it made (in `calls`). Used to stream to,
  end or interrupt it.
- **Handler**: A pure function that processes one input in a turn and returns
  outputs, or `{ state, do }`.
- **Handled call**: A call with handlers of its own, between a machine
  and what it calls: `Call.handled(F, { … })`. It hears its callee's
  elements in `received`, may `emit` its own, and ends with its callee
  unless it ends first.
- **Harness**: The agent definition, with `prompt`, `steer`, `compact`,
  `interrupt` and `history`. `Harness.loop` runs the loop as an actor;
  `ClaudeAgent` is an adapter.
- **Host**: One actor's engine and the routes of its open invocations. As a
  verb, `ShemProvider.host` installs a local actor implementation.
- **Idempotency key**: Each invocation's key. Requests derive theirs from it and
  their position, so retries and replays are deduplicated.
- **Implementation**: The behavior behind one definition: a Layer for a
  function, hosted with `ShemProvider.host` for an actor. A client can
  implement a function's definition, which gives it an address.
- **Input**: What a turn processes: a message or a signal. A handler
  hears it in named context fields (`argument`, `element`, `response`,
  `outcome`, `reason`).
- **Interception**: Wrapping calls without changing what they reach.
  Server-side on an implementation (every caller sees it), client-side on
  a client (only calls through it do). `Fn.intercept`, `Actor.intercept`,
  `Actor.interceptAll`.
- **Interruption**: The end of an invocation stopped before a result or an
  error.
- **Invocation**: One use of a method or a function, from start to end: one
  argument, zero or more elements each way, and exactly one end.

## L–P

- **Linked call**: A call that lives exactly as long as the machine that
  declares it (`Call.linked`), started with it from `startWith`, a
  function of the machine's argument.
- **Machine**: An actor, a method that lasts many turns
  (`Method.implement`), or a mode with behavior (`Mode.make`), written as
  one record: `state`, `calls`, `modes` and `on`. Without a `state`, it
  holds its argument.
- **Method's machine**: A method that lasts many turns, one machine per
  invocation: `Method.implement(D.methods.m)({ … })`.
- **Message**: An input that invokes one of an actor's methods, carrying its
  method's signature.
- **Message form**, **method form**: An actor's interface as the union of its
  messages, or as a record of methods. They translate losslessly.
- **Meta**: Provider-specific metadata on definitions, typed by declaration
  merging on `Meta.Signature`, `Meta.Function` and `Meta.Actor`.
- **Method**: A named operation an actor offers, with Schemas for its argument,
  result, error and elements.
- **Mode**: What a machine is now, declared in its `modes`: a Schema (it
  holds data), a definition (it is a call), or `Mode.make(…)` (it has
  behavior). At most one is active; `enter` switches to one, ending the
  one before and interrupting its calls. The actor reads it as
  `mode`, `{ mode, state, handle }`.
- **Next**: A machine's table of default moves between modes: for each
  mode that ends, the mode it moves to when it succeeds, by name or by
  the result's `_tag`.
- **One-turn method**: A method handled in a single turn. Its invocation
  ends there, unless the method parks it.
- **Outcome**: How an invocation the actor serves ended, as `on.ended`
  hears it: an `Exit`.
- **Outputs**: The requests and other outputs a turn produces, computed from
  the decision and the state before it (`outputs` in `shem/core`).
- **Park**: `park()`, output by a one-turn method, keeps its invocation open
  past the turn, exactly as `Method.implement(m)({})` would hold it.
- **Permissions** (`Actor.permissions`): What an actor's implementation may
  do (functions, calls, creations, core capabilities), read at run time; a
  provider derives its permissions from it (on Golem, invoke grants).
- **Policy**: Timeouts and `Schedule`-based retries on calls and function
  implementations.
- **Provided**: What a call or mode may use from its ancestors, by name:
  its handlers' `provided` field, declared by Schema in its `uses` and
  given by an ancestor's `provides`.
- **Provider**: The platform under the hosts: memory, SQLite, Effect Cluster,
  Golem or Cloudflare. It hosts local implementations and routes the rest.

## R–W

- **Receipt**: Data returned by `submit` that re-attaches to a durable
  invocation from any process sharing the provider, through `Invocation.attach`,
  until its record's retention after the end has passed.
- **Receipt retention**: How long a receipt's record is kept after its
  invocation ends (`ShemProvider.ReceiptRetention`, 24 hours by default,
  or a submission's own, `Invocation.withRetention` or the
  `Receipt-Retention` header, capped at
  `ShemProvider.MaxReceiptRetention`, 7 days by default); an attach that
  starts at or after the deadline fails with `ReceiptNotFound`.
- **Register**: Offer a local function in the registry, with
  `ShemProvider.register` (`Mcp.register` for an MCP server's tools).
- **Registry**: What the provider offers, untyped and dynamic: entries with
  JSON Schemas and dynamic calls with JSON, through `ShemProvider.registry`.
- **Request**: What a machine outputs in a turn to start one of its
  declared calls: `request.<call>(argument, to?, { key }?)`. The
  invocation runs outside the actor.
- **Response**: How a call or a mode ended, as `on.response.<name>` hears
  it: an `Exit`, a success, a failure or an interruption.
- **Requirements** (`R`): What an Effect or a Layer requires, as in Effect.
  A call requires the provider and what it calls available (see
  Available); `Actor.RequirementsOf` computes an implementation's from
  what it may request.
- **Result**: The one final value an invocation ends with on success.
- **Serve**: An actor serves the invocations of its methods; `serving`
  holds their handles. `on.ended` is heard when one ends in a way the actor
  did not make (not by its own `succeedFor`, `failFor` or `interrupt`):
  by its method's machine, or by its caller interrupting.
- **Server-side**: On an implementation: deployed with it and seen by
  every caller. Implementations, functions implemented by a client
  (`Fn.implement(F)(client)`) and interceptors on an implementation are
  server-side.
- **Signal**: An input the runtime gives a machine about itself and its
  calls: it started, an element was received, a call emitted or ended, an
  invocation it serves ended, it is stopping. Named after Akka Typed's
  signals.
- **Signature**: The Schemas of a function or method: `argument`, `result`,
  `error`, `emits` and `receives`.
- **Snapshot**: An actor's state, saved after each turn so restoring is cheap.
- **State**: What a machine remembers, described by a Schema and built
  first by `on.start`. Changed only by evolve. A machine without one
  holds its argument.
- **Step**: One model call in a harness's loop (`Model.Step`): its text
  streamed, and the tool calls it asks for. Not an actor's turn.
- **Submit**: Start an invocation whose elements and end are kept, giving a
  receipt.
- **Tool**: Something a model may call: a function definition, a named
  client (`Fn.tool`), or an actor's method bound to an actor (`Actor.tool`).
- **Transport**: What a provider gives a host: send, schedule, report a defect,
  the clock.
- **Trigger**: Send a call without awaiting it (fire and forget): a
  client's `trigger(argument)` or `triggerAt(date, argument)`, or a
  handler's `trigger.<call>(argument, to?)`, which names a declared call
  as a request does. Nothing comes back. An actor client's trigger is
  kept in the store until applied; a function client's runs detached in
  the calling process.
- **Turn**: One input processed: decide, then evolve, then outputs.
- **Union of actors**: Actors' clients joined by `Actor.taggedUnion`:
  client-side and anonymous, with one call per part and method.
- **Wire**: One message between hosts (`init`, `invoke`, `call`, `element`,
  `end`), with values encoded through their Schemas.
- **Workspace**: An actor with files and a shell, relaying to `Sandbox`
  functions.
