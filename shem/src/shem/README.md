# Shem: actors and functions

A seed of Shem's core: actors and functions on Effect, with Schemas for
everything. This guide covers the API; the semantics, launching and the
environment, and the vocabulary are specified in the design notes of the
working repository this one is synced from (`research/` there:
`shem-actor-function-model.md`, `shem-driver-and-ambient.md`,
`terminology.md`).

## Prerequisites

Shem runs on Node 24 or later (`node:sqlite`, and type stripping for a
`.ts` module). Shem's own tests (`npm test` in `code/shem`) also need
`python3` on the `PATH`: one check of `sqliteStore` holds the WAL
index's locks through `fcntl`, which Node does not offer. Without it
that check fails, naming `python3`; it is not skipped.

## The model

- An **actor definition** declares a constructor and a record of
  **methods**; an **actor implementation** gives it behavior.
- A **function definition** declares a computation outside actors; a
  **function implementation** executes it.
- Calling a method or a function opens an **invocation**: one argument,
  zero or more streamed elements each way, and exactly one end: a
  **result**, an **error**, or an **interruption**.
- An actor processes one **input** per **turn** (a message or a signal):
  decide, then evolve, then outputs. Implementations are pure; the
  invocations they request happen outside them.
- An **actor id** names one concrete actor, local or remote.

## Definitions

Functions and actors are declared the same way: a name and a plain
record. The examples below share these imports:

```ts
import { Cause, Effect, Exit, Layer, Option, Schedule, Schema, Stream } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Budget, Call, ClaudeAgent, Fn, Harness, Http,
  Idempotency, Invocation, Method, Mode, Model, Policy, ShemProvider,
  Timer, Workspace } from "shem"
import * as WorkspaceMemory from "shem/workspace-memory"

const Price = Fn.define("price", {
  description: "Price an item",
  argument: { item: Schema.String },          // named fields (a Struct)
  result: Schema.Number,
  error: Schema.Literal("unknown item")
})

const Counter = Actor.define("counter", {
  make: { start: Schema.Number },             // the constructor; omit: a singleton
  methods: {
    next: { result: Schema.Number },          // no argument: next()
    add: { argument: { by: Schema.Number } }, // void result
    watch: { emits: Schema.Number }          // streams to the caller
  }
})
```

A signature has `argument` (a Schema, named fields, or omitted for none),
and optionally `result` (default: void), `error` (default: cannot fail),
`emits` (elements to the caller), `receives` (elements from the caller)
and `description`; a function's definition also takes `replay` (below,
under Idempotency keys); a part is void or never as its type reads, however its
Schema spells it (a union with `Schema.Never`, a suspension). A
misspelled key is a compile error. An actor's
constructor is `make` (Effect's name for constructors). Definitions take
provider-specific `meta`, typed by declaration merging on `Meta.Signature`,
`Meta.Function` (a function only) and `Meta.Actor`, as Effect Schema's
annotations are:

```ts
declare module "shem/meta" {
  interface Signature { readonly golem?: { readonly retries?: number } }
}
```

Values cross the wire and the store as their Schema's JSON, exactly, with
these limits: JSON text writes -0 as 0, so -0 arrives as 0; and a brand
(`Schema.brand`) is TypeScript's alone, kept by Effect on the Schema
object, not in its AST, so Shem reads a part branded at its top as its
type reads (`null & Brand` is never, `void & Brand` no void member), but
a brand inside a part (a union's member) as if it were not there. Where
a Schema's values include both null and undefined (or void), JSON's one
`null` cannot tell them apart, so undefined goes as absence where it can
(no body, an argument left out, a key left out) and elsewhere as
`{"$undefined":true}`; `define` refuses a part whose values could also
be that object (a union of null, undefined and `Unknown`, say). A union
of object members (structs, records, classes, nested or suspended) tries
each exactly first, so a value keeps its keys and its class; `define`
refuses two that could take the same JSON object when one decodes to
something else (a class beside a struct of its fields: add a `_tag`), and
a record or struct that would take a declaration's JSON whole (a record
of strings beside a `Duration`). A `Date`, `Option` or other instance
beside a struct keeps its class. `define` also refuses a declaration
inside a JSON string (`Schema.fromJsonString(Schema.Struct({ at:
Schema.Date }))`): Effect writes it as the instance's own JSON, which
never reads back as one (`Schema.DateFromString` there is carried).

Every value Shem writes as JSON (to the wire, the store, HTTP, a tool's
answer) is read back and compared with the value written, so a value
either crosses exactly or is refused: what its Schema cannot carry (a
`Date` beside `Schema.String`, whose JSON the string takes; a `Date`
from another realm, which Effect does not take for a `Date`) dies as a
defect, `JsonRoundTripError`, naming where in the value it differs,
and is never written garbled. Values compare by kind: objects by their
prototype and own keys (a struct takes any object that is not an
instance of a declaration, and a plain object arrives for it), arrays
by elements, a `Date` by its time, a `Map` or `Set` by its entries,
Effect's values by `Equal`. The limits above still hold: -0 arrives as
0, an undefined key as one left out, and a key a struct declares
nowhere is dropped, as Effect's structs drop it. A Schema whose JSON is
trivially exact (no union, declaration or encoding anywhere in it) is
not checked.

## Implementations

```ts
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument }) => ({ state: argument.start }) },
  methods: {
    // one-turn methods: handled and ended in one turn
    next: ({ state, succeed }) =>
      ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument }) => ({ state: state + argument.by }),
    // a method that lasts many turns: one machine per `watch`
    watch: Method.implement(Counter.methods.watch)({
      on: { start: ({ emit, succeed }) => [emit(1), emit(2), succeed()] }
    })
  }
})
const price = Fn.implement(Price)(({ item }) =>
  item === "tea" ? Effect.succeed(3) : Effect.fail("unknown item" as const))
```

Every entity is declared by a definition and given behavior by an
implementation: `Fn.implement` for a function, `Actor.implement` for an
actor, `Method.implement` for a method that lasts many turns.

A function implementation returns an Effect, or a Channel if the
function streams; it is a Layer. A function that emits returns a Channel
of its elements; one that receives reads what its caller sends. A caller
sends no end of input, so a receiving callee decides when it has heard
enough (here, at a 0); `Fn.fold` is the common case, any Channel the
general one:

```ts
const Upto = Fn.define("upto",
  { argument: { to: Schema.Number }, emits: Schema.Number })
const upto = Fn.implement(Upto)(({ to }) =>
  Ch.fromIterable(Array.from({ length: to }, (_, i) => i + 1)))
const Sum = Fn.define("sum", { receives: Schema.Number, result: Schema.Number })
const sum = Fn.implement(Sum)(() =>
  Fn.fold(0, (total, n: number) => n === 0 ? Cause.Done(total) : total + n))

yield* Ch.runCollect(Fn.client(Upto)({ to: 3 }))          // [1, 2, 3]
yield* Ch.runDrain(Ch.pipeTo(Ch.fromIterable([1, 2, 0]),
  Fn.client(Sum)()))                                     // 3
```

An actor, a method that lasts many turns, and a mode with behavior are
each a **machine**, written as one record:

- `state`: what it remembers. Without one, it holds its argument.
- `calls`: what it calls, typed references it requests later
  (`Call.one`, `Call.many`, `Call.linked`).
- `modes`: the modes it can be in, one at a time or none; `next`, the
  mode each moves to when it ends.
- `uses` (not an actor's) and `provides`: what it reads from its
  ancestors (by Schema),
  and what it gives its descendants.
- `on`: what happens to it: `start`, `stop`, `received`, `emitted`,
  `response` and `ended`; `received`, `emitted` and `response` hear the
  duals of the operations `send`, `emit` and `request`.

Every handler sees `argument`, what the machine was created with. A
machine that declares a `state` builds its first one in `on.start`:

```ts
const Shop = Actor.define("shop", {
  methods: { buy: { argument: { item: Schema.String }, result: Schema.Number,
    error: Schema.Literal("unknown item") } }
})
const shop = Actor.implement(Shop)({
  methods: {
    buy: Method.implement(Shop.methods.buy)({
      calls: { price: Call.one(Price), add: Call.one(Counter.methods.add) },
      on: {
        start: ({ argument, request }) => [request.price({ item: argument.item })],
        response: {
          price: ({ argument, response, request, fail }) => {
            const counter = Actor.idFor(Counter)({ start: 0 })
            if (Exit.isSuccess(response))
              return [request.add({ by: response.value }, counter)]
            const error = Exit.findErrorOption(response)
            return Option.isSome(error) ? [fail(error.value)]
              : [request.price({ item: argument.item })]   // interrupted: retry
          },
          add: ({ succeed }) => [succeed(1)]
        }
      }
    })
  }
})
```

A response is Effect's `Exit`: a success (`Exit.isSuccess`, then
`response.value`), a failure (`Exit.findErrorOption`), or an
interruption (`Exit.hasInterrupts`). An error, or an interruption, is a
response too.

## Clients: from a definition

```ts
const program = Effect.gen(function* () {
  const c = Actor.client(Counter)({ start: 0 }) // the actor for this argument
  const fresh = yield* Actor.create(Counter)({ start: 0 }) // a new actor
  yield* c.next()                                       // an Effect
  yield* c.add.trigger({ by: 5 })                       // fire and forget
  const t = yield* c.add.triggerAt(new Date(Date.now() + 1000), { by: 1 })
  yield* Invocation.cancelTimer(t)                      // {cancelled: true}
  const p = Fn.client(Price)
  yield* p({ item: "tea" })
})
```

- `Actor.client(D)(argument)` is the client of the one actor of `D` for
  that constructor argument (get-or-create: created on first use, as
  Golem's `client.get`); `Actor.create(D)(argument)` creates a fresh one. An actor
  without `make` is a singleton: `Actor.client(Shop)()`. Equal arguments
  give the same actor, however their JSON is spelled.
- Calls check their argument against the definition when they run: one
  that does not conform (1.5 for a `Schema.Int`) is a defect. A result,
  error or element that its Schema refuses to encode is a crash of the
  call, as a throw is: the implementation's host reports it, and the
  call ends interrupted, local implementation or remote. One that a
  remote answers without conforming is a defect at the client.
  A `triggerAt` at an Invalid Date is a defect too. A `triggerAt`
  answers the timer's reference (Durability, Timed triggers, below).
- A client has one call per method: an `Effect<result, error, R>`, or a
  `Channel` of its emits, error, result and receives (its environment
  `R`, the seventh parameter) if the method streams; `R` is what the call
  requires. Calls
  that are one value also have `trigger` and `triggerAt`. An `emits` or
  `receives` typed never streams nothing: `Schema.Never`, an empty union
  or enum, a template with a part that is never, or a suspension of one
  (the limit: a `Schema.declare` typed
  never, whose shape cannot be read, and a suspension over a Schema
  declared later, not yet there when it is defined, run as streaming).
- `Actor.client(D)(argument)` and `Actor.fromId(D)(id)` are values: no
  `yield*`. Each call needs the provider and the actor available
  (`Actor.ClientRequirements<D>`) and starts the actor (created if absent) on
  its first call, once per provider; `Actor.create`, which makes an
  actor, stays an Effect of a client. A malformed id is a defect of each
  call.
- `Fn.client(F)` is a value: no `yield*`. Its calls need `F` available
  (`Effect<result, error, R>` with `R` being
  `Fn.AvailableOf<Fn.SignatureOf<typeof F>>`), so the requirement shows
  where a call is made, and a client may be made anywhere. It carries
  `F`'s Schemas (`client.schemas`) and description.
- `Actor.idOf(client)` is its actor id; `Actor.messageClient(D)(client)`
  is its message form.
- Streaming calls are Channels: run them with `effect/Channel`
  (`Ch.runForEach(c.watch(), show)`, `Ch.runCollect`, `Ch.runDrain`).
- **What a caller holds is bounded.** An element answered and not yet read
  (taken from the Channel) is held for its caller. While a caller holds 10,000
  elements, or 8,000,000 characters of their JSON, the producer waits until it
  reads: a function run holds its next element; an actor's turn that would leave
  the caller holding more is not applied, and its message waits, with the later
  messages of the same invocation behind it, until there is room, while the
  actor's other messages go on. Where the caller holds nothing, one element, or
  a whole turn's elements, is admitted however large. A caller that goes away
  holds nothing, so the producer goes on at once. One rule, with one number,
  lets a caller go everywhere: when its provider takes it as gone, at once where
  it is told (an interruption, a Channel closed early), otherwise once its
  liveness lease has gone unrenewed 10 s (`CALLER_LEASE`; renewed every second,
  one lease per Cluster process and per Cloudflare Worker request). Its calls
  are then fenced: one still running is interrupted and its record collected,
  one that had ended keeps its end 15 minutes for a caller that resumes. A
  caller that reconnects within its lease keeps its calls. On memory and SQLite
  the caller is in the provider's process and needs no lease. On Golem the
  same rule holds with the same numbers: a caller over HTTP is let go once its
  actor sees that Golem has ended its router, within the actor's watch gap
  then (500 ms after the call starts, doubling up to 8 s; a new call starts it
  again) plus one status read and a timer's lateness, and otherwise each poll
  of its call's inbox (a router's, or a caller's in a function's worker, at
  least every 250 ms) renews the lease. A caller in an agent that was stopped
  past its lease (interrupted, evicted) hears its fenced call interrupted at
  its first read once it runs again, within a second, as the call's inbox is
  kept until its reader is done with it. A function
  called through the provider (`ShemProvider.remote`) runs ahead of its caller
  within the bound. Over HTTP, `Http.handler` takes an element only as the
  response's body is read, so a slow HTTP client holds the producer back too.
  A receipt is not held to the bound: a submitted invocation's record
  keeps every element it has emitted, for an attach to hear from the
  start, and is kept for its retention after the end (see Receipts below;
  how much one long stream's record holds is ticket 34). The constants
  live in `internal/bounds.ts`.
- **What a callee holds of its input is bounded too** (ticket 111, decision
  794). A callee holds an element its sender sent from when it is sent until
  it applies it: a turn of the actor handling it is saved, or a function run
  takes it. While a callee holds 10,000 elements of one sender's input on one
  invocation (`HELD_INPUT_ELEMENTS`), or 8,000,000 characters of their JSON
  (`HELD_INPUT_CHARS`), that sender waits. A caller in Effect code takes its
  next element from its own input only once there is room, so `Http.handler`
  reads a request's body only as fast, and `Http.provider` puts an element in
  its request's body only as fetch reads it. An actor's turn that would leave
  its callee holding more of its input is not applied, and waits, with the
  later messages of its invocation, as for output. An actor caller is bounded
  as a receiver as well: a callee's turn that would leave it holding more than
  10,000 elements (or 8,000,000 characters) of its output unapplied waits,
  and so does a function run streaming to it. So every stream is bounded
  both ways. Memory, SQLite, Effect Cluster and Cloudflare keep this bound
  now. Golem keeps it for every caller outside an actor (Effect code in a
  function's worker, and HTTP through its router, decision 828); an
  actor's own calls there take it in ticket 111's next stage, and until then
  send as their input comes (a provider's port says it keeps the bound with
  `applies`). `test/input-bound.ts` checks it on memory and SQLite,
  Cluster's `test/input-bound.ts` there, Cloudflare's
  `test/input-bound.mjs` there and Golem's `scripts/input-bound.mjs`, each
  with mutants that remove each part.
- **A cycle of actors' waits ends `BackpressureCycle`** (ticket 111,
  decisions 798 and 800). Two parties that each wait for room on the other's stream,
  both full, could wait for ever, as programs writing each other through
  bounded pipes do. The provider follows the waits instead: a party whose
  wait closes a cycle (each party waiting on the next, the last on it) has
  the call whose stream it waits on ended. That call's caller hears
  `Unavailable`, reason `BackpressureCycle`, `ran: true`, whose `chain`
  names each party in order; its callee is let go, as one whose caller went
  away. An actor's turn waiting for room is a fact Shem sees, so a cycle of
  actors ends at once. A cycle through a function run is not detected: it
  waits, as programs writing each other through bounded pipes do. A run's
  element to the actor calling it may wait while another fiber of the run
  would still take its input, and Shem cannot see that fiber, so any rule
  for it would end some live calls (decision 800). A caller in Effect code
  is no party either. Memory and SQLite keep this now; Effect Cluster
  detects it only if it can be as exact there (ticket 111), and on
  Cloudflare and Golem, whose actors share no store to see a cycle in, a
  cycle waits. `test/backpressure-cycle.ts` checks it (a cycle of actors
  ended on memory and SQLite; one through a run and an acyclic chain not
  ended), with mutants.
  Every provider keeps the output bound: memory, SQLite, Cloudflare, Effect
  Cluster and Golem (see Providers). On Golem, the platform takes a router's
  whole response whether or not the client reads and keeps it for the client
  (no flow control there,
  read in Golem 1.6.1's source and still so on 1.6.4), so there the producer is
  held back by what Golem has taken, about 220,000 characters a second on Golem
  1.6.4, not by the client (a platform limit).

| I want | Call | Gives |
| --- | --- | --- |
| the one actor for an argument | `Actor.client(D)(argument)` | a client |
| a new actor | `Actor.create(D)(argument)` | an Effect of a client |
| an actor whose id I have | `Actor.fromId(D)(id)` | a client |
| the id for an argument (no call) | `Actor.idFor(D)(argument)` | an id |
| a function | `Fn.client(F)` | a client |
| a method, as a function | `Actor.fn(D, "m")` | a function client |
| function clients composed | `Fn.andThen`, `Fn.zip`, ... | a function client |
| actors' clients, joined | `Actor.taggedUnion({ a, b })` | a union of them |
| a client, intercepted | `Fn.intercept`, `Actor.intercept` | a client |
| a submitted call | `Invocation.attach(D)(receipt)` | an Effect of a call |
| a submitted call, stopped | `Invocation.cancel(D)(receipt)` | how it ended |
| a timed trigger, dropped | `Invocation.cancelTimer(ref)` | whether it was |

## Running: availability and the provider

```ts
const env = Layer.mergeAll(
  ShemProvider.host(counter),                       // local implementations
  ShemProvider.remote({ functions: [Price] })       // implemented elsewhere
).pipe(
  Layer.provide(ShemProvider.register(Price)),       // ...where it is offered
  Layer.provide(price),
  Layer.provideMerge(ShemProvider.memory))          // the platform
Effect.runPromise(program.pipe(Effect.provide(env)))
```

- Typed code needs only definitions. A function's availability,
  `Fn.AvailableOf<Fn.SignatureOf<typeof F>>`, and an actor's,
  `Actor.AvailableOf<typeof D>`, are requirements, met by local implementations
  (`Fn.implement`, `ShemProvider.host`) or by the provider for
  definitions implemented elsewhere (`ShemProvider.remote`), which finds
  the implementation backing each definition or fails the Layer with
  `Unavailable` (not found, or built from a different definition). The
  program fails as it starts: on Cloudflare `host` builds its
  `functions` Layer as the Worker starts, so the Worker does not start
  (a Layer that must wait on something asynchronous is built on the
  first `/fn/` request, and each `/fn/` request is answered 500 with its
  error until it builds; actor routes are served meanwhile).
  A missing one reads `FnAvailable<"price", ...> is not assignable to
  never` (or `ActorAvailable`): provide that implementation where the
  program runs. Shem's own functions (`Timer.Sleep`, a creation
  `Actor.create(D)`) are never `remote`: every host answers them, so
  `remote` refuses them (a requirement no Layer provides, and when built);
  list a created actor's definition in `actors`.
- A helper generic over a whole signature names its implementation's
  evidence `Fn.AvailableOf<Sg>`, and one generic over a whole actor
  definition names what `host` or `remote` provides `Actor.AvailableOf<D>`.
  A definition typed as a union (`Fn<A | B>`, or `which ? A : B` given to
  `ShemProvider.remote`) provides no evidence for its members: at runtime
  it is one of them.
- `host` and `remote` provide evidence only for what their lists surely
  hold: a tuple's fixed elements, not an array's (it may be empty) nor a
  list typed as a union (`cond ? [a] : []`).
- Give each part of a spec (`argument`, `result`, `error`, `make`, a
  method) surely, one shape per definition: a part that may be absent
  (`...(c ? { result: S } : {})`) reads as absent, and a spec or part typed
  as a union merges its shapes; define one for each shape instead.
- A `calls` record's keys (and a machine's `modes`) are string
  literals. A pattern key (`` `c${string}` ``), a number key or index,
  `` `${number}` ``, `string` and `string & {}` are refused where the
  record is given, naming the key. Such keys exist only when the program
  runs, so no check can see what they hold. For any number of calls,
  use `Call.many` under one literal key: its calls are keyed by
  invocation id (`request.<call>(argument, { key })` names one).
- No key is `__proto__`: not a call's, a mode's, a
  `uses` entry's, a method's, nor a field's in a record of fields. In
  an object literal, `{ __proto__: x }` sets the record's prototype and
  holds no entry, while TypeScript types it as one. The types refuse it
  (the computed spelling, `{ ["__proto__"]: x }`, too, as TypeScript
  types both alike), except as a field's name, and each is refused
  when given.
- Give a machine's calls as one record (its slots optional, as in
  `{ ...(cond ? { g } : {}) }`): a conditional choice of records
  (`cond ? { g } : {}`) is typed as a record keyed by `string`, and is
  refused. Calls are read from their type, so it must name every
  slot the record holds: one typed with fewer (a variable annotated with
  fewer, a record spread among them that its type does not show, or a
  choice of two helpers' records, which TypeScript reduces to the
  smaller, `{ f, k } | { k }` to `{ k }`) runs every slot, but the types
  do not see the others, nor ask for their `startWith` or requirements (a
  linked one without a `startWith` entry is a defect when its parent
  begins, naming it).
- Type calls with a type alias, not an `interface`: an interface has
  no index signature, so the types refuse it, though the run time reads
  both alike. `request.<call>` and `trigger.<call>` take a call only
  when it is surely there: one optional or linked, or one member of a
  call typed as a union, is neither requested nor triggered (it is a
  requirement all the same).
- Records joined by `Object.assign` should not hold one key twice:
  TypeScript types the join as their intersection, which reads such a
  key as both calls, while the run time holds one. Where the two
  slots differ in kind (a linked and an unlinked call, a `one` and a
  `many`) the slot is never, and the types refuse the record where it is
  given; otherwise give each call its own key.
- The types read an actor's calls twelve levels deep. Deeper requests
  are a requirement no Layer provides ("children nest deeper than Shem's
  types read"): flatten them.
- An actor's requirements are computed from its implementation
  (`Actor.RequirementsOf`): each function it
  may call and each actor it may create, available, transitively. A
  missing one is a compile error where the program runs.
- A function's Layer (`Fn.implement`) serves those it is provided to: give
  it to each host that calls it, or merge it into the whole environment
  (`Layer.provideMerge(price)`) so plain Effect code can call it too.
- `ShemProvider.registry` is the untyped view of what the provider offers:
  entries with JSON Schemas and dynamic calls with JSON;
  `ShemProvider.register(F)` offers a local function there.

## Workspaces and tools

```ts
const env = ShemProvider.host(Workspace.sandboxed).pipe(
  Layer.provide(WorkspaceMemory.layer),               // in-memory adapter (just-bash)
  Layer.provideMerge(ShemProvider.memory))
const ws = yield* Actor.create(Workspace.Workspace)({ name: "w1" })
yield* ws.upload({ files: { "README.md": "# Demo" } })
yield* ws.exec({ command: "cat README.md" })     // { stdout, stderr, code }

// a tool: a function's definition, or an actor's method (bound here)
const approve = Actor.tool(Approver.methods.approve, { to: approverId })
const wsTools = Actor.tools(Workspace.Workspace)(Actor.idOf(ws),
  { exclude: ["upload"] })
const ai = Fn.toolkit(Price, approve, ...wsTools) // for Effect AI
// a client, a composite included, is a tool once named
const quoteTool = Fn.tool(Fn.andThen(Fn.client(Parse), Fn.client(Price)),
  { name: "quote" })
```

A client becomes a tool with `Fn.tool(client, { name, description? })`,
taking the client's Schemas and, unless one is given, its description.
Such a tool is client-side: `Fn.toolkit` and `Mcp.serve` take it, and
their handlers need what its calls need. `Harness.loop` refuses it in
its types and when built, because a durable turn calls functions by
address; implement a definition `F` with the client
(`Fn.implement(F)(client)`) and list `F` instead
(`test/tools-clients.ts`).

One list of tools serves Effect AI (`Fn.toolkit`) and a loop harness
(`Harness.loop({ tools })`). Names are unique, calls are one value, and
an actor's method is a tool only through `Actor.tool` (it names its
actor): the types check a literal list, and either is refused when built
(a spread such as `...wsTools` included). `Fn.toolkit` calls each method
tool's actor itself, so its types take only bound ones (`{ to }`), and
its handlers need that actor type available (the definition its id
names, or for an id typed by its name alone, `Actor.Id<"approver">`, one
of that name whose method answers as the tool's), as `Actor.fromId`
does. `Actor.tool`'s options are read by their type, a union of forms
member by member; one limit: a declared union type with a misspelled key
in a member after the first is not refused.
A tool's parameters are what models and
MCP clients send: JSON (a Date as its ISO text), an object (`{}` for a
tool taking nothing), and `{ value }` around an argument whose JSON is
not an object (a string, a union, an array). Their types read that from
the argument's type, which may differ from its JSON: give a tool an
argument whose JSON and type agree (not a Map, Set, URL, date-time, a
JSON-string field, a transform to or from an object, a one-member union
or an empty struct), or wrap it in a struct.

A workspace's implementation relays each method to a `Sandbox` function;
an adapter implements those functions. Two come with Shem:
`WorkspaceMemory.layer` (`shem/workspace-memory`: just-bash, in memory,
not durable) and `WorkspaceLocal.layer(root)` (`shem/workspace-local`: a
directory per workspace and a real `sh`, durable on disk; paths, links
included, stay in the directory, and commands get no input and die with
their call, but run as this process's user: for trusted work). Every
implementation follows the same rules: paths are relative to the workspace
(a leading `/` too), concurrent edits all land, a replacement is text, and
a listing has a directory's names, dotfiles included. A command's result
(its exit status, zero or not; its stdout; the files it leaves) on
`WorkspaceMemory` is `sh`'s on `WorkspaceLocal` on the same host. Its
filesystem walks paths the way the kernel does (`echo x > nodir/f`,
`> f/g` with `f` a file, `> nodir/../g`: code 1, nothing written) and
obeys modes (`chmod a-w`) unless run as root. This holds for
redirections and for `mkdir`, `rm`, `cp`, `mv`, `ln`, `tee` and `touch`;
just-bash's own filesystem did none of it.
`rm -f f/x` (with `f` a file) answers as the host's `rm`: 0 with GNU's,
1 with BSD's (macOS's) unless `-r` is given. Stderr's wording is not part
of the result: it differs between hosts' shells and tools. On
`WorkspaceMemory` it is just-bash's, and a redirection into a read-only
file or directory says "No such file or directory": just-bash's
redirection opener (`Qn`, just-bash 3.6.1) has text only for ENOENT and
ENOTDIR, and any other error stops the whole script.
One limit: `cmd < dir` fails on `WorkspaceMemory` whether or not `cmd`
reads, where `sh` fails only when it reads (`true < dir` answers 0).
just-bash reads a redirected input whole before the command runs (`Co`;
`FdEntry` `{ kind: "input", content }`; `CommandContext.stdin`), so
"opened, but reads fail" has no representation. Whether a script reads
its input cannot be decided before it runs. Write commands in POSIX
`sh`: `&>` is bash's (dash runs `cmd &`, then `> f`). A sandbox in a
container or VM is reached with `WorkspaceRemote`
(`shem/workspace-remote`): `WorkspaceRemote.handler` serves any adapter
over HTTP inside the box, and `WorkspaceRemote.layer(url)` implements the
`Sandbox` functions over it with only `fetch`, so real shells reach Golem
and Cloudflare too. Or host `Workspace.files` instead of
`Workspace.sandboxed`: the files are the actor's own state, so it needs no
adapter and runs on every provider (Golem and Cloudflare included); it has
no shell (`exec` answers code 127). When bundling, mark `just-bash`
external (its optional native compressors do not bundle).

An MCP server's tools are functions too: `Mcp.tools(client)` gives their
definitions and a Layer implementing them, for a harness's `tools`. The
client is Effect AI's connected `McpClient` (every page of tools), or a
protocol-level one such as McpTest's `makeClient` gives:

```ts
import { Harness, Mcp, ShemProvider } from "shem"

const env = Layer.unwrap(Effect.map(Mcp.tools(client), (mcp) =>
  ShemProvider.host(Harness.loop({ tools: mcp.definitions }))
    .pipe(Layer.provide(Layer.merge(model, mcp.layer)))))
```

## Harnesses

```ts
import * as LanguageModel from "effect/ai/LanguageModel"   // with the shared imports

// any Effect AI provider's LanguageModel
declare const languageModel: Layer.Layer<LanguageModel.LanguageModel>
const Report = Schema.Struct({
  summary: Schema.String, issues: Schema.Array(Schema.String) })
const env = Layer.mergeAll(
  ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer)),
  ShemProvider.host(Harness.loop({ tools: [Price] }))
    .pipe(Layer.provide(Layer.mergeAll(Model.languageModel, price)))
).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(languageModel))

const ws = yield* Actor.create(Workspace.Workspace)({ name: "repo" })
const h = yield* Actor.create(Harness.Harness)({
  instructions: "You maintain this repository.", workspace: Actor.idOf(ws) })
const reply = yield* Ch.runForEach(h.prompt({ text: "Fix the README" }),
  (e: Harness.Event) => Effect.log(e))   // text, tool calls, their results
yield* h.steer.trigger({ text: "Be brief." })  // joins the next step
yield* h.compact()                             // summarize the history
const { data } = yield* Harness.structured(h, Report)("Review it.") // decoded
```

Steering joins the next model step of each open prompt; given during a
prompt's last step, it joins the next prompt's first. A prompt that
starts while others run starts after the steering given so far (theirs),
so steering is never given twice. `interrupt` ends the open prompts
and drops their steering. `compact` replaces the history it summarized;
what prompts add while it runs stays after the summary.

Options of `Harness.loop`: `tools` (Shem functions and actors' methods,
`Actor.tool(method, { to })`; a method tool without `to` is bound by each
instance: `Actor.create(Harness.Harness)({ instructions, workspace,
bindings: { approve: approverId } })`, so harnesses of one type can ask
different people (a binding to an actor of another type is refused when
the tool is called: the model hears so); an empty `bindings` is a
different constructor argument
from none, so it names a different actor; `ClaudeAgent.harness` binds
them alike), `workspaceTools` (all, none, or `{
exclude: [...] }`), `contextFiles` (read from the workspace into the
system prompt; default `AGENTS.md`), `skills` (listed by name; the model
reads one when it needs it), `maxSteps`, and `as` (a named harness type).
Tool names are unique: a name used twice is a requirement no Layer provides,
and a clash with a workspace method, or with `finish` (the harness's own
tool for a structured result), is refused when the harness is built.

`Harness.loop` runs the agent loop as an actor: model steps are
`Model.Step` requests (`Model.languageModel` over Effect AI, or
`Model.scripted` for tests); tools are the workspace's methods (when the
harness has a workspace) and the given `tools` (functions, and actors'
methods). A prompt streams
`Harness.Event`s and ends with a `Harness.Reply`; it fails with
`"model failed"`, `"step limit"` (`maxSteps`) or `"budget exceeded"`
(`Harness.structured` adds `SchemaError` if the result does not decode).
What each running prompt has spent of its `maxSteps` is readable
without a turn, in `shem inspect` and `GET /<harness>/<key>`'s `spend`
(see the inspection routes).
`interrupt` interrupts open prompts: their callers see an interruption, and
an interrupted prompt adds nothing to the history (work its tools did stays
done). Tests script the model with `Model.scripted`: a function from the
step's argument (`messages`, `tools`) to a reply `{ text, calls? }`, each
call `{ id, name, params }`, or an Effect of one (a slow or failing
model). A tool's result reaches the model encoded by its Schema.

Several harnesses run side by side under their own actor types, each with
its own model, tools and implementation (functions are provided per hosted
type):

```ts
const Reviewer = Harness.named("reviewer")
const reviewers = ShemProvider.host(
  Harness.loop({ as: Reviewer, tools: [Lint] })
).pipe(Layer.provide(Layer.merge(reviewModel, lint)))
const r = yield* Actor.create(Reviewer)({
  instructions: "Review.", workspace: null })
```

`ClaudeAgent.harness(options)` implements the same definition over the
Claude Agent SDK (Claude Code as a library), with the same options as
`Harness.loop` (`as`, `tools`, `workspaceTools`, `contextFiles`, `skills`,
`maxSteps`), checked and typed alike (a function tool not provided is a
compile error); callers do not change:

```ts
import { query } from "@anthropic-ai/claude-agent-sdk"

const harnesses = ShemProvider.host(ClaudeAgent.harness({ tools: [Price] })).pipe(
  Layer.provide(ClaudeAgent.run),
  Layer.provide(Layer.mergeAll(
    ClaudeAgent.layer(query, { cwd: "/repo", allowedTools: ["Read", "Grep"] }),
    ClaudeAgent.memorySessions, price)))
```

The SDK runs its own loop in its own process, so a run is a side effect
behind a function: `ClaudeAgent.Run` streams the run's events and
receives steering and tool answers while it runs (`RunInput`). Shem tools
carry over: each run lists them to the SDK as an in-process MCP server
named `shem` (the workspace's methods only when the harness has a
workspace; their JSON Schemas as the loop gives a model), allowed without
asking (`mcp__shem` is added to `allowedTools`). When the SDK calls one,
the run emits the call, and the harness actor makes it as the loop does:
a durable request to the workspace, the function, the tool's actor
(`to`), or the instance's `bindings`, refused alike (unknown tool, invalid
params, not bound, bound to another type's actor); the answer goes back
into the run as the tool's result (its JSON as text, `isError` when it
failed). An interrupted run answers its waiting tool calls as
interrupted. Context files are read from the workspace before each run
and, with `skills`, join the system prompt as the loop's; `maxSteps`
(default 16) is the SDK's `maxTurns` per run. Each harness actor is one SDK session
(the `Sessions` service maps it to the SDK's session id; `memorySessions`
keeps them in this process, a durable one resumes across processes);
`interrupt` interrupts the query; a result Schema becomes the SDK's
`outputFormat`; `compact` sends `/compact`. Use `storeSessions` instead
of `memorySessions` on a durable provider, so a restored harness resumes
its SDK conversation. Each run sets `systemPrompt`, `resume`,
`forkSession`, `outputFormat` and `maxTurns` itself, so a layer given one for
certain requires a `RunOwnedOption` nothing provides (one only declared
optional is dropped). A
limit: the SDK's `/compact` summarizes what the
SDK session holds when its run executes, so a compaction run again after
a restart (runs are at least once), or one in flight across the upgrade
of a state stored before decision 271, may summarize an exchange the
history also keeps after the summary; and a failed prompt of such an old
state may drop steering given before it began. Shem does not depend on
the SDK: `QueryFunction` is
the part of `query` it uses, and the MCP server is built in Shem (the
part of an MCP server the SDK calls, `connect(transport)`), so neither
the MCP SDK nor zod is needed. `npm run test:live` runs it against the
real SDK (`examples/claude-agent-live.mjs`; needs a Claude login).

What differs when you swap: the SDK brings its own built-in tools (Read,
Bash, ...), governed by its own options (`allowedTools`, `tools`,
`disallowedTools`, `permissionMode`, `mcpServers`), and they work on its
`cwd`, not the Shem workspace (Shem's workspace tools are offered beside
them); its history is a mirror of the SDK's session. Shem tool calls show
the same `tool` and `result` events as the loop's, refusals included.
The MCP server name `shem` is the harness's: `layer` refuses one of
yours by that name.

## Idempotency keys

```ts
yield* c.next().pipe(Idempotency.withIdempotencyKey("order-7"))
yield* Ch.runDrain(c.watch().pipe(                 // streams too
  Idempotency.withIdempotencyKey("w-1")))
// in an implementation:
const key = yield* Effect.service(Idempotency.IdempotencyKey)
```

A key you give makes a call of an actor's method one call (decisions
714, 780 and 796), on every provider. The actor keeps the call by
(method, key) in its table of calls by key: a window of the calls it
has ended most recently, written in the commit of the turn that ends
each one. `ShemProvider.CallTableBounds` bounds it, a `Context.Reference`
read when a provider is built: 1024 calls and 1 MiB of keys, elements
and ends unless set, a call whose elements and end pass 64 KiB kept
only as "ran". A Cloudflare Worker or a Golem component, which builds
no Layer, takes them as `host`'s option, each bound left out a default:
`host({ actors, callTableBounds: { count: 4096 } })`. The law:

- the same key while the first call runs attaches to it: it hears what
  the call has emitted, then the rest, and the call's end;
- within the window, the same key after its end hears the kept
  elements and the kept end, and nothing runs again; for a call kept
  as "ran", it hears `Unavailable` with reason `Unconfirmed` (the call
  ran, its end is not known), and nothing runs again;
- once the window has evicted it, the same key is a new call, and runs:
  a key you give carries no time of its first send that Shem could
  compare with the window (an actor's own requests do, below);
- the key is per method: the same key on another method, or another
  actor, is another call; a submission (`.submit`) and a call with one
  key are one call.

A call that attaches and leaves does not end the call; the call is
interrupted only when its first caller and every attached one has left.
Only a key you give counts: `Idempotency.withIdempotencyKey`, an
`Idempotency-Key` header that is not empty, or the CLI's
`--idempotency-key`. The key an implementation runs under, its own or
derived, is passed on to what it calls but makes no two of its calls
one: an implementation that calls a method twice makes two calls.
Shem's HTTP client sends a key it was not given as `Shem-Key`, which
names the invocation and dedupes nothing.

A trigger with a key you give is a call of that key too (ticket 141,
absorbed into 118 by decision 780): fire and forget (`.trigger`, `Prefer:
respond-async`) and a timed call (`.triggerAt`, `Trigger-At`), when it
fires. Two triggers with one key run the method once; a trigger with
the key of a call kept runs nothing; a call with a trigger's key
attaches to its run, or hears its kept end.

A function call with a key you give is one call per key too (decision
815, which supersedes decision 721's function part): an Effect call
(`Fn.client`, `.trigger`, `.triggerAt`) or an HTTP call of `/fn/<name>`
with an `Idempotency-Key`. So is each call an actor makes of a function
while it handles an invocation whose key was given (below): scoped by
that actor, carrying the time it first sent it. The function's
provider keeps a table of calls by key per function, as an actor does,
bounded by `ShemProvider.CallTableBounds` per shard: one shard per
(function, calling scope), all keys an outside caller gave sharing one,
each calling actor its own; a durable provider writes each shard to its
store. Memory, SQLite, Effect Cluster and Cloudflare keep it today (on
Cluster, an entity per shard, `ShemFnTable`, decision 868, provisional;
protocol 7; on Cloudflare, the function object that runs every call of
the shard, decision 1042, provisional); Golem's is still to come. The
law, per shard:

- the same key while the call runs attaches to it, and hears what it
  has emitted, then the rest and its end;
- the run is shared (callers attach to it, it outlives its first, and
  after a crash it may run again with none), so it runs with its
  host's services, never a caller's: its implementation's build
  context, a client of every function its host hosts, its own and its
  siblings' included, and the evidence of every actor its host hosts
  (`Actor.Available`), whether the function is registered or not. A
  service only its caller provides is not there. A call without a key
  runs in its caller's fiber and keeps its caller's services (ticket
  297, decision 1063);
- a call one per key that the run makes itself, while it runs, with
  its own function and key (from its own code, or a fiber it forked;
  directly, or through `ShemProvider.remote`, which goes through the
  same table on every provider), would attach to itself and wait for
  ever: it ends at once instead, `Unavailable` with reason `CallCycle`,
  `ran: true`, its `chain` naming the run and back to it, and the run
  goes on (ticket 283). A run that another run called is its own run
  here, not its caller's. A cycle
  through other parties (a run calling another function, or an actor,
  that calls it back with its key) is not detected, on any provider,
  and waits. No call carries the runs it is made inside, and carrying
  them on every provider's wire is a cost decision 800 weighs against;
  detecting it only where one provider sees the whole chain would make
  providers differ, which decision 391 counts as a bug;
- within the window, the same key after the end hears the kept elements
  and end, and nothing runs again; an end over `endBytes` is kept as
  "ran", and hears `Unavailable` with reason `Unconfirmed`;
- a call's end is recorded in the table, and written, before it is sent
  to anyone: a crash between the two leaves it kept, and the resend
  after the restart hears it; a record the store refuses is not kept,
  so the end is withheld and its callers hear `Unconfirmed`;
- a crash of the run, a result, error or element its Schema refuses to
  encode included, is reported once and ends the call interrupted: that
  end is recorded like any other, so the same key later hears the same
  interruption, and nothing runs again;
- a run whose every caller went away is interrupted and did not end:
  nothing of it is recorded, so the same key later runs it again (one
  declared `replay: "unsafe"` has its start recorded, and hears
  `Unconfirmed`);
- an actor's resend first sent at or below the shard's watermark (the
  first send of the newest call it evicted) whose key it no longer holds
  hears `Unconfirmed`, and nothing runs; a key an outside caller gave
  carries no first send, so the watermark never refuses it;
- a crash mid-run: a function safe to repeat (the default) runs again
  for the resend; one declared `replay: "unsafe"` has its start recorded,
  and written, before it runs, so the resend finds the start and hears
  `Unconfirmed`, and the function never begins a second time.

```ts
const Charge = Fn.define("charge", {
  argument: { order: Schema.String },
  result: Schema.String,
  replay: "unsafe"          // provisional name (decision 815)
})
```

A resend after a restart is the actor's next run of the call (ticket
27): the kept end is sent under the run that produced it, so an actor
that heard some of its elements hears the rest and the end, each once,
and one that heard none hears it all. The run's number is saved in the
actor's snapshot before the resend goes: if the store refuses that
save, nothing is sent, and the request waits for the next restart, so
two runs never share a number (ticket 170). Without a key you give, a
function call runs every time, as before; so does a call an
implementation makes under its own key. A call through the table runs
on its provider, with its host's services, never its caller's (above).

`TestRuntime` keeps the law too: a key given to `invoke`, or by Effect
code through `messageClient` (`Idempotency.withIdempotencyKey`), makes
the call one per (actor, method, key), kept while the actor's table
holds it (`rt.callTableBounds`, a provider's defaults unless set),
however far its clock moves:

```ts
const rt = new TestRuntime().register(counter)
rt.callTableBounds = { ...rt.callTableBounds, count: 1 }
const next = (k: string) => {
  rt.invoke(id, Counter.methods.next, undefined, k); rt.run()
}
next("k")          // 1
rt.advance(48 * 3_600_000)
next("k")          // 1: the kept end, two days on
next("k2")         // 2: the window now holds k2 only
next("k")          // 3: evicted, a new call
```

`rt.call(F, input, key?)` calls a function provided with `rt.provide`
as a client would, its end in the inbox (`<handle> = <result>`). With a
key, the same key while it is queued attaches to it, and after its end
hears the kept end, within `rt.callTableBounds`; without one, each call
runs.

Requests an actor makes while handling an invocation get keys derived
from its key, its method and how many requests it made before, so
replays, and calls retried with the same key, derive the same keys, and
two methods invoked with one given key derive keys of their own. Each
such request to an actor or a function is one call per key at its
callee too (decisions 780 and 815), scoped
by the actor that makes it, which keeps the time it first sent it and
sends that again with every resend. A resend after a restart, of a
request whose call has ended, hears the kept end, and nothing runs
again. One first sent before the newest call the callee's window has
evicted may be one it evicted, so it hears `Unconfirmed` and never
runs. Callers' clocks may differ: that can only make a call
`Unconfirmed` that need not be, never run one twice. A request derived
from a key an implementation runs under but was not given is not one
per key, so two calls under it each run, as above. A key travels as the
`Idempotency-Key` header, so `withIdempotencyKey` refuses one that
cannot arrive unchanged: not a string, empty, with a space or tab at
either end, or holding a control character or one past U+00FF.

## Durability

```ts
const env = app.pipe(Layer.provideMerge(ShemProvider.persistent),
  Layer.provide(ShemProvider.sqliteStore("shem.db")))
// keep an actor's id: its Schema encodes it
const IdJson = Schema.fromJsonString(Actor.idSchema(Harness.Harness))
const saved = Schema.encodeSync(IdJson)(Actor.idOf(h))
// after a restart
const h2 = Actor.fromId(Harness.Harness)(Schema.decodeSync(IdJson)(saved))
```

Each turn's state is snapshotted into the store, with the open routes; a
new provider restores actors on first use, and hosting an actor type
resumes its pending work (re-sending unfinished requests, to functions
and to actors, at least once, with the same idempotency key, each followed
by the elements its caller had sent it that the callee may not hold; a
request to an actor type hosted later waits for it). A function call
re-sent so runs again from the start, and a run again need not yield the
same elements (a model's stream does not), so its caller hears one run
only: each run is numbered, the count kept with the request in the
caller's snapshot, and the caller hears the first run it has an element
of, each element once and then that run's end; or, when a later run
begins after it had an element, interruption, once. The caller then
ends the later run as it ends any call it no longer waits on: the run is
interrupted at once (a receiving function waits for no more input, a
model's stream stops), and nothing of the call is kept. This is ticket
27's rule, kept on memory and SQLite as on Effect Cluster, Golem and
Cloudflare, and every provider that runs a call again (memory, SQLite,
Effect Cluster, Cloudflare) interrupts the later run so (on Cloudflare a
caller over HTTP that hears that interruption interrupts the call; on
Cluster the caller sends the call's entity an end, which interrupts the
run, and its kept input goes once the call is over). Golem never runs a
call again: it recovers a cut-off call's agent by replaying its oplog,
and the call goes on. A `trigger` is kept
in the store until its actor has applied it, as a triggered request is,
so one acknowledged before a restart is applied after it. Timers and
calls sent with `triggerAt`, an actor's and a function's
(`Fn.client(F).triggerAt`), are kept in the store too, so they fire
after a restart. A function call made with `triggerAt`, or triggered by
an actor (`trigger.<call>`), stays in the store until it has ended, so
one the process ended before or during runs after the restart (at least
once, with its idempotency key). It runs through the implementation of
its function in the new process: one built over the provider
(`Fn.implement`, intercepted or not), registered
(`ShemProvider.register`), or given to a host; until one is, it waits.
A `Store` without `ids` cannot list what it holds, so Shem names each
actor it stores in the store itself (one entry per actor, written once),
and hosting a type resumes those actors' pending work as with any store.

A `Store` reads synchronously and writes as an Effect: `save(id,
snapshot)`, `remove(id)` and `saveClients(json)` each return
`Effect<void, unknown>`, run at once. Each submitted invocation's record
is an entry of its own (`~receipt/<handle>`, deleted with `remove` when
its retention has passed; on SQLite a row of `shem_receipts`, indexed by
its deadline), so a write costs one record however many are kept; a
store without `ids` or `remove` keeps records in numbered slots
(`~receipt-slot/<n>`), a freed slot saved empty and used again. The
single clients entry (`saveClients`, `loadClients`) is read only to move
a store from before into entries of their own. A write that completes at once
(the memory and SQLite stores', on a free file) is used at once; one that
suspends (a file another process holds the write lock of) closes an
output gate until it ends. While it is closed, nothing that depends on
the write leaves: no reply, no request or element a turn sends, no later
delivery, and no other write, so every write is made in order, one at a
time, and a caller never hears of a turn before it is stored. A write
that fails, at once or late, by a defect or a typed error (a fencing
store's `Fenced`), refuses its turn: the actor goes back to its last
snapshot and nothing the turn made is sent, neither its state, its
sends, its timers nor its reply. The turn's message is then delivered
again, at least once, until a run of it is saved, and its caller hears
that run, on every provider (decision 481). On Golem no Shem store write
refuses a turn (an actor's state is its agent's, kept by Golem's oplog):
a turn cut short there is retried by Golem, and its caller hears the run
kept, its state applied once (`scripts/rerun-turn.mjs`). The pause between tries
starts at 200 ms and doubles, at most `ShemProvider.RefusedTurnWait` (a
`Context.Reference`, by default the provider's lease: the runners' on
Effect Cluster, and on memory, SQLite and Cloudflare, which have none,
the same 15 s, so one law has one default everywhere; Cloudflare reads
it from the `functions` Layer). A store that keeps refusing does not
hold the caller for ever: past `RefusedTurnWait` from the turn's first
refusal the caller hears `Unavailable` with the reason `StoreRefused`
and `ran: true`, once, whether it is Effect code or an actor, and the
message is still tried, so the call may yet be applied (make it again
only if the method is idempotent, or with the same idempotency key).
The wait is measured from the first refusal its current host sees; a
move (Effect Cluster: another runner takes the actor) or an eviction
(Cloudflare: the object leaves memory) starts it again. A refused
message holds the actor's later messages, so the one tried again goes
first, on every provider (on Cloudflare the object refuses the later
ones to their senders, which send them again, until it is stored).
Golem has no store write to refuse. An entry point that
writes before it answers (`Actor.create`, `submit`, `trigger`,
`triggerAt`) answers once its write is made, and fails if it is refused,
however late. A write no caller waits on refuses what it is for alike:
the provider's own moves of a store from before, as it starts, fail its
Layer whether the store refuses at once or late, and the Layer is built
only once they are made. A store reads its own writes, made or waiting.
A store whose reads show writes still waiting says which (`waiting(id)`:
the write of `id` it still waits to make, an Effect done once it is made
and failing if it is refused), so a provider that runs turns side by
side (Effect Cluster, where each entity has its own gate) makes a turn
that read such a value wait on that write before it writes or sends
anything, and refuses the turn (which then runs again) if the write is
refused: nothing leaves on a value the store may never hold. Cluster's
SQLite store gives it. On Cluster a send waits only for the writes it
follows: its own entity's writes and the waiting writes its turns
read, or, from outside any entity, the provider's own. A slow write of
one actor holds no send of another (ticket 305; CG-9 checks it, with
the mutant `gate-process-wide`). A store that shows only what it has made needs
none. `test/output-gate.ts` checks each over a store that holds a chosen
write (OG-8: `Unavailable` at the bound, and a store that recovers
after it applies the turn once); Cluster's `test/output-gate.ts` checks
the same of Cluster, and runs one refused turn, and one the store keeps
refusing (CU), on memory, SQLite and Cluster alike; Cloudflare's
`test/refused-turn.mjs` runs both there.

A `Store` may also offer `swap(id, expected, next)`, an atomic compare
and set. If the entry is `expected` (`undefined` meaning absent), it is
made `next` (`undefined` removes it), and the Effect answers `true`.
Otherwise nothing changes, and it answers `false`. The swap is atomic
against every writer of the store, in any process that shares it. The
in-process system does not use it. A provider that coordinates
processes through the store does: the Effect Cluster provider keeps its
protocol record that way, and it refuses to run on a store without
`swap`. `memoryStore` and `sqliteStore` have it (on SQLite, one
statement for each case), and so does `ShemCluster.sqliteStore`.

Several processes may open one `sqliteStore` file at once (two `shem`
commands on one store, or `shem serve` and a command beside it). The
file is in WAL mode, with `synchronous = full`, so a commit is on disk
when it returns. A write that meets another process's write lock is
tried again until it is made, never failing with "database is locked",
and no try waits for the lock inside SQLite: between tries the event
loop runs, so a process whose writes wait on another's lock goes on
answering (ticket 304). SQLite lets waiting writers in by polling, with
no queue, so under several writers one try could be starved past five
seconds while the others went on committing. So a writer can wait as
long as the others keep committing, and its write is made once they
pause. A process stopped while it holds the file's lock (a debugger, a
frozen VM, `SIGSTOP`) stops every other process's writes until it
resumes or dies, as on Cluster's SQLite store (decision 799). Only a
statement in autocommit is tried again: the store opens no transaction,
and any it opened would begin immediate, since a deferred transaction's
upgrade from read to write that meets the lock cannot be made by trying
the statement again.

A read never waits on a writer. It waits only while another connection
rebuilds the WAL's index, after a process ended in the middle of a
commit, which is rare and short: work over the WAL, measured at under
40 ms on one Mac for 4 MiB. A read blocks the event loop for at most
500 ms then, and past that it fails with "database is locked". The
bound covers that work at a hundredth of that disk's rate, and holds
only while the WAL stays near 4 MiB. Two things keep it there. The
store sets `wal_autocheckpoint` to 1000 pages (4 MiB), so the WAL is
copied into the file once it holds that much. And no reader starves
that checkpoint: the store's reads are single statements, each its own
transaction, and nothing of Shem's holds a read open on the file. A
process of your own that holds a long read transaction on the file, or
an entry far larger than 4 MiB, grows the WAL, and the bound grows by
the time it takes to read it. `receipts.removeDue` is a write, and
returns an Effect as the other writes do.

Reads see the store's own writes. A read on the reads' connection
after a write's Effect has completed sees it: in WAL mode each read is
a transaction of its own that starts from the last commit. While a
write is still being tried, the system's output gate holds every turn,
delivery and entry point behind it, and it lets go of an actor, a
record or a table it keeps in memory only once that write has
completed. So nothing in the system reads an entry from the store
while its own write to that entry is still waiting.

The store's connections close with its scope, and the last connection
to a file copies the WAL into it and deletes the `-wal` and `-shm`
files. So build the store in the scope it is used in (`Layer.build`,
or a layer provided to the code that uses it), not with
`Effect.provide` around a read of the service that hands the store
out of its scope: a store used after its scope closed is refused, each
call failing with "the SQLite store … was used after its scope
closed". A process that ends without closing the store (a crash, `kill
-9`) leaves them beside the file, and the next store to open it takes
them up: nothing committed is lost. Since SQLite does not tie a WAL to
its file, a WAL left beside no file is refused: a store whose file is
gone while its `-wal` or `-shm` file is still there fails to open,
naming them, and makes and deletes nothing. If the file was meant to be
deleted, delete the files it names too, and the store starts empty. If
it was not, put the file back. The refusal cannot see a file replaced
by a different one: a stale WAL beside a new `store.db` is taken up as
the new file's own. So to reset a store, delete all three:
`store.db`, `store.db-wal` and `store.db-shm`.

Its laws, which a store of your own must keep:

- **Atomic.** The comparison and the change are one step against every
  writer of the store, in every process that shares it. No write lands
  between them, so of two swaps from the same `expected`, at most one
  answers `true`.
- **All or nothing.** An answer of `true` means the entry is `next`; an
  answer of `false` means nothing changed. A swap that fails (a typed
  error or a defect, such as a full disk) is neither, and the caller
  may try again.
- **Exact.** The comparison is of the whole entry, byte for byte, and
  absence is a value of its own: `swap(id, undefined, v)` creates only
  if absent, and `swap(id, e, undefined)` removes only if the entry is
  `e`.
- **Read back.** A later `load(id)` gives what the last successful swap
  or write made.

A store without `swap` gives up atomic coordination between processes,
and nothing else: the in-process system runs on it as before (memory,
SQLite, `persistent`). It cannot run under the Effect Cluster provider,
which needs it to keep runners of two Shem protocols from running side
by side. That provider refuses to start on such a store, and says why,
rather than run unguarded.

```ts
const receipt = yield* c.add.submit({ by: 5 })            // durable; data
const call = yield* Invocation.attach(Counter)(receipt)   // any process
const ended = yield* Invocation.cancel(Counter)(receipt)  // {cancelled, end}
```

### Idle actors

An actor with no open work leaves memory, on every provider, and its
next message restores it from its snapshot. Effect Cluster passivates
its entity, Cloudflare evicts its object, Golem its agent; memory and
SQLite let its host go after `ShemProvider.IdleTime` (a
`Context.Reference`, 5 minutes by default, as Effect Cluster's actor
entities):

```ts
const env = app.pipe(Layer.provideMerge(ShemProvider.persistent),
  Layer.provide(ShemProvider.sqliteStore("shem.db")),
  Layer.provide(Layer.succeed(ShemProvider.IdleTime, "1 minute")))
```

- **Only idle actors go.** Open work holds an actor: an invocation it
  serves, a request it waits on (but a sleep), a message for it queued,
  being delivered or held behind a refused one, a turn waiting for its
  caller's room, or elements still to be sent a submitted invocation's
  record.
- **Nothing is lost.** On SQLite its snapshot is the store's, saved with
  its last turn; on memory one is kept for it. Its next message finds
  its state as it left it: going idle and coming back is not seen in
  any answer, only in what the process holds (`shem actors` and
  `shem inspect` list and read it as before).
- **A timer wakes it.** A sleep or timed trigger stays with the
  provider, and restores the actor when it falls due.

### A run asked to stop

A function run asked to stop keeps what it holds until it has ended,
on every provider (ticket 425). It is asked to stop when its caller is
interrupted, when every caller of its key has left, or when its
provider closes. What it holds is its call, its key's mark (a call one
per key) and, on Golem, its input slot. Its uninterruptible part, such
as a `WorkspaceLocal` write, runs to its end before any of that is
freed. So a next call of the key never runs beside it, and nothing
waits on it in silence:

- **Held until it ends.** Nothing the run holds is freed on the
  assumption that it ended. A provider closing waits for its runs'
  ends, as an Effect scope waits for its finalizers.
- **Reported at each mid-call bound.** A run asked to stop that has not
  ended within the provider's mid-call bound is logged at that bound,
  and at each one after it, until it ends: `shem: function <name>'s
  call <handle>, asked to stop <n> s ago, has not ended (still running,
  or its end lost): its key stays held`.
- **A caller that needs it does not hang.** A next call of the key
  waits for the end. If the end has not come one mid-call bound after
  the run was asked to stop, the call ends `Unavailable` with reason
  `RunUnended` and the same words; a call that comes later than that
  ends so at once. The bound is counted where the run is held, from
  when it was asked to stop, not from the call: the time the call
  takes to reach the run, and its answer to come back, is the
  machine's. It ran nothing (`ran: false`), so making it again later
  is safe.

On memory and SQLite the bound is `ShemProvider.MidCallBound`, a
`Context.Reference` read when the provider is built, 30 seconds by
default:

```ts
const env = app.pipe(Layer.provideMerge(ShemProvider.memory),
  Layer.provide(Layer.succeed(ShemProvider.MidCallBound, "10 seconds")))
```

Effect Cluster's is `midCallBoundOf` its sharding configuration (or
the runner's `midCallBound`): a call one per key whose every caller
left keeps its key in the function's table until its run has ended,
and the provider's stop waits for its runs. Golem's and Cloudflare's
are their `MID_CALL_BOUND` (Cloudflare's `host` takes `midCallBound`):
on Golem an owner that interrupted a call keeps the call's input slot
until its end is in, and on Cloudflare a run lost mid-answer runs again
only once it has ended.

### Receipts and their retention

A receipt's record is kept while its invocation runs and for the
retention after its end, then deleted. The retention is
`ShemProvider.ReceiptRetention`, a `Context.Reference` read when a
provider is built (24 hours when not given); Cloudflare's and Golem's
`host` take it as `receiptRetention`, as no Layer builds them. A
submission may ask for its own with `Invocation.withRetention`, up to
the provider's maximum, `ShemProvider.MaxReceiptRetention` (7 days when
not given; `maxReceiptRetention` on Cloudflare's and Golem's `host`).
Over HTTP the submission's `Receipt-Retention` header carries it, in
whole milliseconds; a value that is not is refused, 400. The
laws, the same on every provider:

- An attach that starts before the deadline (the end's time plus the
  retention) is the invocation's call: it hears every element and the
  end, however long it is read after the deadline.
- Over HTTP, one attach request waits at most `ATTACH_BOUND` (50 s) for
  the end, the same on every provider (decision 517). Past it, the
  router lets the invocation run on and answers "still running" (below,
  Events and HTTP). `Http.provider`, `shem attach` and the MCP server's
  `attach` then attach again until the end, so the caller still hears
  every element once and the end, and never a provider's own timeout.
  50 s is below the smallest request limit between a client and a Shem
  router: Golem cuts a raw HTTP handler at 300 s; nginx's
  `proxy_read_timeout` and AWS's Application Load Balancer's idle
  timeout default to 60 s; Cloudflare documents no limit for a Worker
  while its client stays connected (its 125 s applies to an origin, and
  is unverified for a Worker's answer); Node's `server.timeout` is 0.
  The bound is provisional. A long call costs one request per bound.
- An attach that starts at or after the deadline fails with
  `Invocation.ReceiptNotFound` (`{ actor, method, handle }`, in the
  attached call's error type), before any element, whether or not the
  record has been deleted yet: the deadline decides, not the storage.
  So does a receipt whose handle was never submitted, and one holding
  another method's or actor type's handle.
- A caller attached before the deadline reads on while it lives. Its
  runtime renews its lease regardless of how fast it reads. A caller
  whose renewals stop for `CALLER_LEASE` (10 s) is gone: its record
  follows the deadline, and if the caller returns, it hears
  `ReceiptNotFound`. So no reader holds a record for ever. On memory
  and SQLite the caller shares the provider's process and holds what it
  was given, renewed by being alive; on Cloudflare its request holds
  what it was given, and an aborted one holds nothing; on Effect
  Cluster it sends the record's owner (its `ShemCall` entity) a
  volatile `Renew` every `CALLER_RENEW` (1 s), which the owner writes
  as `~rlease/<handle>` under its shard's fence once less than half a
  lease is left, and the sweep holds the record while that lease is
  live, so a record survives a shard move while its caller's renewals
  reach the new owner within `CALLER_LEASE / 2 - CALLER_RENEW` (4 s);
  on Golem its router or agent renews the lease as it polls, touching
  while it holds what it has not read; a router holding a call waits on
  nothing else, waking a producer aside and handing a failure it meets
  at once to a sender, which writes it to the log (ticket 145).
- A record is never deleted before its deadline, and is deleted after
  it within the provider's scheduler lateness (as a timer fires, never
  early, late by what its provider's scheduler allows): memory and
  SQLite sweep at the deadline; Effect Cluster within 1 s of it, or
  within 2 s of a shard's taking when the shard changes hands (its
  README); Cloudflare at the object's next alarm; and Golem at the
  record's one look, set for the deadline, which its scheduler runs
  within about 2 s. That lateness is each provider's, not a promise
  Shem adds.
- The deadline is stamped into the record when the end is recorded. A
  restart keeps it, and a provider started past it deletes the record
  at once, whatever its own retention.
- `withRetention(effect, d)` keeps each record `effect` submits for `d`
  after its end; one asking more than the maximum is kept for the
  maximum; a provider whose default retention exceeds its maximum is
  refused when it is built. Left out, the provider's retention applies.
- Finding the records due costs what is due, not what is kept: memory
  holds the deadlines in a heap, SQLite in an indexed table, Effect
  Cluster in an indexed table of deadlines by shard, Cloudflare in
  marks keyed by deadline, and Golem in each record's own timer. An
  ended record leaves memory once it is saved (SQLite), and a startup
  reads only the records still running.

Records an earlier Shem version ended are not migrated: they get no
deadline. Shem had no release before this change. (Decided by: John.)
A store or Golem server used for development or tests before then is
wiped rather than carried over; the format of the single clients entry
from before is still read.

```ts
// a week, for receipts read by a nightly job
const layer = ShemProvider.host(counter).pipe(
  Layer.provideMerge(ShemProvider.persistent),
  Layer.provide(Layer.succeed(ShemProvider.ReceiptRetention, Duration.days(7))))
// one submission kept an hour, whatever the provider's retention
const receipt = yield* Invocation.withRetention(c.add.submit({ by: 5 }), "1 hour")
const call = yield* Invocation.attach(Counter)(receipt)
yield* call.pipe(Effect.catchTag("ReceiptNotFound", (e) => Effect.log(`gone: ${e.handle}`)))
```

Effect Cluster's runners each sweep only the records of the shards they
hold, and each deletion is fenced as any of the runner's writes is: a
runner that has just lost a shard to another has its sweep's deletions
refused, and the record stays for the shard's new holder.

Golem deletes a record's agent through its REST API, so its `host`
requires `cleanup`, and an agent whose `cleanup` gives no URL and token
refuses to start, naming what is unset (`SHEM_GOLEM_API_URL`,
`SHEM_GOLEM_API_TOKEN`). Releasing a receipt before its retention is
ticket 35.

A submitted invocation's actor keeps the elements and the end it sends
the invocation until the client record holding them is saved, and sends
them again when restored, so a store that refuses that save, and a
restart before the next, still lets the receipt hear each element once
and its end.
An attached call is the invocation's call: interrupting it (the caller
going away, an attached request aborted) interrupts the invocation, which
ends interrupted, and its record keeps that end, so every later attach of
the receipt, and every other attachment still waiting, ends interrupted
at once (on memory, SQLite, Effect Cluster, Cloudflare and Golem, and
through `Http.provider`). An end the invocation
reached before the interruption is its end. An attach that answers
"still running" at its bound has not gone away: it interrupts nothing.
Where the attach is served in another process (Cloudflare's actor
object), the bound is applied there: the attach ends there as left, in
one answer, so leaving never rests on a second message arriving before
the request's end (decision 662).
A receipt of any of the definition's methods attaches (a union of them
as a union of their calls). A receipt rebuilt from its parts attaches
only to an invocation of its own method and actor type: one holding the
handle of another method's invocation fails with `ReceiptNotFound`, as
one whose handle was never submitted does (on every provider that has
receipts, and through `Http.provider`). One limit:
a helper generic over a method key (`<K extends keyof D["methods"]>`)
cannot pass its receipt to `attach`; write it generic over the signature
instead.

`Invocation.cancel(D)(receipt)` interrupts a submitted call without
attaching to it, waits for it to end, and answers how it ended:
`{ cancelled, end }`, `end` the call's end as the wire spells it
(`{"result": ...}`, `{"error": ...}`, `{"interrupted": true}` or
`{"defect": ...}`) and `cancelled` whether this cancel ended it. The
law it keeps: once cancel has answered, every attach of the receipt,
and every attachment still waiting, ends as `end` says, wherever each
was made: on Effect Cluster an attachment waiting through one runner's
HTTP port answers `409 {"interrupted": true}` when the cancel goes
through another's. So for a call
still running (before its turn, mid-turn, mid-stream, parked on a
request, across a restart) `cancelled` is `true`, the end is
interrupted and the actor serves the invocation no more; an attachment
waiting keeps the elements it had. A call that had already ended
answers its end with `cancelled: false` and is not changed, so a
second cancel answers `cancelled: false` and the end the first left.
A handle never submitted, a receipt rebuilt with another method or
actor type, or one whose record is past its retention, answers
`{ cancelled: false, end: { interrupted: true } }` and interrupts
nothing; its `attach` fails with `ReceiptNotFound`. On memory, SQLite,
Effect Cluster, Cloudflare and Golem (Shem's own interruption, as a
caller that goes away, not Golem's `cancel-invocation`), and through
`Http.provider`, which sends the route (Events and HTTP, below); a
provider without it dies with an `Unsupported` defect, and its router
answers 501.

### Timed triggers

A call's `triggerAt(at, argument)` (an actor method's, `Fn.client(F)`'s)
answers once the provider keeps the timer, with its reference: where it
is kept and an opaque id the provider made, `{ actor: { actor, key },
method, timer }` or `{ function, timer }` (`Invocation.TimerRef`). The
id is not the idempotency key (the same key twice makes two timers, of
which, for an actor's method, one runs: a key you give makes them one
call when they fire), and
it is unguessable (`t-` and a random UUID on memory and SQLite): holding
the reference is what lets one cancel. `Invocation.cancelTimer(ref)`
drops the timer if it has not fired and answers `{ cancelled }`
(`Invocation.TimerCancelled`):

```ts
const t = yield* c.add.triggerAt(at, { by: 1 })      // {actor, method, timer}
const r = yield* Invocation.cancelTimer(t)           // {cancelled: true}
yield* Invocation.cancelTimer(t)                     // {cancelled: false}
```

The law it keeps: after `{ cancelled: true }` the call never runs, on
that provider, after any restart, at-least-once delivery included; after
`{ cancelled: false }` the call ran, runs, or never existed (it fired, was
cancelled before, or the id was never made; a provider that keeps a
fired timer's record may add `fired`, its time). A cancel never stops a
call that has begun. Nor does anything else: a triggered call (`trigger`
or `triggerAt`) has no receipt, since only a method call's `.submit`
makes one, so a function's triggered or timed call that has begun runs
to its end on every provider (memory, SQLite, Effect Cluster,
Cloudflare, Golem); `Invocation.cancel` stops a submitted call. Exactly
one of a cancel and the timer's firing has the timer, so a cancel raced
against the firing answers `true` exactly when the call never runs. On
memory and SQLite the timer leaves memory and then the store, and the
cancel answers once the store has the removal (a removal the store
refuses arms the timer again and fails the cancel). A provider that
gives no id keeps a timer no cancel reaches (its reference answers
`false`); one without `cancelTimer` dies with an `Unsupported` defect,
and its router answers 501. A composite's or an intercepted client's
`triggerAt` runs in the caller's process (Composition), and its
reference is cancelled there, by that process only. Pending timers are
listed by `shem calls --kind timed`, each with its reference: a
function's in any listing, an actor's with that actor and key in scope
(`shem calls <actor> <key>`), and by `shem inspect` (The command line). Timers
inside an actor
(`Timer.Sleep`, a durable schedule) are its own state, changed by its
methods, and not cancelled from outside.

By provider: memory and SQLite keep Shem's own timers (above); Effect
Cluster's id is the timer's message id (`Later.id`, a `RunAt`'s), Shem
records each pending timer in the store, and a cancel is a persisted
message to the entity that keeps it, handled in turn with the timer's
copies (Cluster's message storage is not read; its protocol is 2, so
stop every runner of protocol 1 before starting it); Cloudflare deletes
the timer from its object's storage in one write under the lock its
alarm holds; Golem keeps an actor method's timed call among the actor's
own timers, by its id, and a function's in a timed worker of its own,
whose `cancelTimed` and scheduled `run` Golem runs one at a time, the
cancel a record `run` reads first.

### Deploys

A deploy is a restart in which the code changed, and it moves every
actor to the new code: an actor it has not reached yet serves on its old
code, and nothing moves it sooner (decisions 509 and 512); once moved,
its next turn runs the new handlers, on its state read through the new
Schemas, and its open invocations, streams and pending requests go on
under the new code. Shem promises only that; some providers move every
actor at once, and the tests check only the promise. A function call in
flight ends with one run, of the old code or the new, or is interrupted
(the rule above). An actor type or function the new code no longer has waits for
a host or an implementation, as any request to one not hosted yet does.

Upgrading Shem itself across a deploy is no exception, and no
compatibility with earlier Shem versions is kept: a provider's own
agents speak their Shem's protocol to each other, so on Golem a call
between Shem's agents of two Shem versions is refused by name
(`ShemProtocolRefused`, the agent and method named), never read in
another shape, and no agent fails for it. An agent the deploy has not
moved yet has its calls refused until the deploy's move reaches it.

A Shem upgrade that changes a provider's protocol is a boundary. On
Effect Cluster and Cloudflare, work in flight across it may be lost: a
tell, a timer's call, an open call, a provider's own message; on Golem,
`shem deploy golem` drains it first (below), so nothing accepted is
lost. On every provider none of it is ever read in another shape; each
thing dropped is named in the log (the agent or entity, what it was,
both protocols); and a caller waiting for
a dropped call fails by name, `Unavailable` with the reason
`ProtocolRefused`, rather than waiting on; so does an operation of
yours that meets such an agent, such as cancelling a timer it keeps,
attaching to a receipt it holds or calling it (`ran: false`: nothing
was done; a refusal is never read as "no such actor"; the
`Unavailable` names your actor or function, and its `detail` the
call, the refusing agent and both protocols). On Golem a refusing
agent tells the call's origin, which ends the call; what meets such an
agent there is a kept timer or record, which its holder recovers. On
Effect Cluster every
persisted message carries its protocol and one of another is dropped,
its caller told; the first runner of a new protocol drops the working
records the earlier one left (calls, timers, read marks), named one by
one and counted by kind, while actors' snapshots keep their state. To
lose nothing there, let work drain before upgrading Shem: no open calls,
no timers due during the upgrade.

Each snapshot carries a fingerprint of the Schemas that wrote it. One
written by other code (or by a Shem from before fingerprints) is read
strictly: a key the current Schema does not declare is an error, not
dropped, since old code that dropped a newer field would lose it when it
wrote the state again. So adding an optional field reads the old states
as they are, but removing or renaming a field needs a transform from the
old shape:

```ts
const V1 = Schema.Struct({ n: Schema.Number, note: Schema.String })
const V2 = Schema.Struct({ n: Schema.Number })   // `note` removed
// V2 alone refuses a V1 state ("Expected no excess property"): read both
const State = Schema.Union([V2, V1.pipe(Schema.decodeTo(V2,
  SchemaTransformation.transform({
    decode: ({ n }) => ({ n }),
    encode: ({ n }) => ({ n, note: "" })
  })))])
```

An actor whose snapshot does not decode is not hosted, and its snapshot
is left as it was, for a deploy whose Schemas read it. Every caller of an
invocation open in it, and every later call, dies with `Unavailable`
naming the actor and why; anything else sent to it is dropped and
reported. `Unavailable` (`ShemProvider.Unavailable`) is the tagged error
Shem already fails with when it cannot reach what was called (the
`ShemProvider.remote` Layer's), carried as a defect, so a call's typed
error stays the method's own and `Effect.catchDefect` or the exit's
cause finds it. A method the new definition no longer has ends its open
invocations `Unavailable` ("no such method m") when its actor is next
hosted, and a new call of it so too (over HTTP a 404 that
`Http.provider` reads back as `Unavailable`); the rest of the actor goes
on. An argument, element or end that does not decode under the Schemas
of the code receiving it ends its call `Unavailable` too.

`Unavailable` carries two facts, each closed. Its `reason` (why) is a
tagged union, `UnavailableReason`:

| `_tag` | what it names |
| --- | --- |
| `NotHosted` | no implementation hosts the actor here (`detail?`) |
| `NotRegistered` | no implementation of the function (`detail?`) |
| `DefinitionDiffers` | the implementation was built from another definition |
| `NoSuchMethod` | the definition now running has no such method (`method`) |
| `StateUndecodable` | the actor's state does not decode (`detail`) |
| `ArgumentUndecodable` | its argument does not decode (`method?`, `detail`) |
| `ElementUndecodable` | an element does not decode (`from`: caller or callee) |
| `EndUndecodable` | the call's end does not decode (`method?`, `detail`) |
| `NotStarted` | it did not start in the first-call bound, and did not run |
| `Unconfirmed` | the provider cannot confirm the call's outcome (`detail`) |
| `StoreRefused` | the store kept refusing the call's turn (`detail`) |
| `ProtocolRefused` | its callee speaks another Shem protocol (`detail`) |
| `Exhausted` | the provider's pool is all in use (`resource`, `limit`) |
| `Deploying` | a deploy across Shem's protocol (`retryAfter`, seconds) |
| `RunUnended` | a run asked to stop still holds what it needs (`detail`) |
| `BackpressureCycle` | a cycle of waits for room on streams (`chain`) |
| `CallCycle` | a run's call one per key with its own key (`chain`) |

Its `ran` says whether the call had begun. It is `false` only where the
code proves the callee did nothing of the call, because it was refused
before any of its handler ran: an argument that does not decode, or a
method or actor that is not there when the call came. It is `true` where
the call may have run: an invocation open since before the deploy, or an
element or end of a call under way. The two are separate because one
reason comes either way: a removed method ends a new call of it
(`ran: false`) and an invocation of it opened under the earlier code
(`ran: true`). Two reasons fix `ran` (decision 596): `NotStarted` is
always `ran: false` (the provider knows the call never began), and
`Unconfirmed` always `ran: true` (the provider cannot confirm the
call's outcome: it may have run, in part). Neither is made with a `ran`
to give (`ShemProvider.notStartedFields`, `unconfirmedFields`), so a
`NotStarted` that ran does not type-check, and one on the wire does not
decode. `why` gives the reason in words, and the message has both.

`ran` is always about your own call. When a function you called dies of
an `Unavailable` one of its own calls met, you hear it passed on:
`kind`, `name` and `reason` still say what was unavailable (through a
chain, the innermost), `via: "callee"` says it was a call your call
made, and `ran` is `true`, since your call ran. Its message says so:

```text
Unavailable: a call it made, of the function stamp (Golem did not start
an agent the call needs in time; it may have run, in part)
```

So `via` set means `ran: true`, and `NotStarted` or `Unconfirmed`
without it keep their own `ran`. A passed-on `Unavailable` always keeps
`via: "callee"`, whatever its reason: an `Exhausted` or a `NotHosted`
your function's own call met reaches you marked as passed on, never as
if your call had met it (the unhappy property's via law, over every
reason). An actor's call that meets one hears
the end as interruption, as it hears any defect of its callee.

What it names is its `kind` and `name`: your actor or function
(`actor`, `function`, the definition's name: "the actor desk"), or,
where no call of yours owns what failed, a piece of Shem's own work
(`shem`, named as what it is, "Shem's record ShemInbox(...)"), as an
inspection listing meets one on Golem.

The retry law: a call that ended `Unavailable` with `ran: false` did
nothing, so making it again is as safe as making it the first time, for
any method (it is `Unavailable` again until code that serves it runs).
One with `ran: true` may have had its effects, so make it again only if
the method is idempotent, or with the same idempotency key
(`Idempotency.withIdempotencyKey`), which makes it the same call: run
once, its end heard by the retry ([Idempotency keys](#idempotency-keys)).
An `Unconfirmed` call, or one passed
on, is retried so, never blindly. On the wire and over HTTP the end
carries them all (`{ _tag: "Unavailable", kind, name, reason, ran,
via? }`). Every provider gives the same pair for the same case, as
its deploy tests check (`unavailable (ran): ...` and
`unavailable (not run): ...` in `deploys-app.ts`'s `describe`).

A caller is never left waiting for a callee that never starts. Each
provider bounds the wait for what a call needs to start (its first-call
bound), derived from how long a start lawfully takes there, and a call
past it ends `Unavailable`: `NotStarted` where the provider knows the
call never began, `Unconfirmed` where it cannot tell. Memory and SQLite refuse a
call to an actor or function that is not there before making it
(`NotHosted` or `NotRegistered`, `ran: false`), so they never wait.
Effect Cluster bounds a call from Effect code by the time a shard's
runner can take to be noticed gone and the shard taken on: twice the
lock's lapse, the runner check, the assignment read and the message
poll, 37 s under `shardingDefaults` (`ShemCluster.startBoundOf` gives it
for other settings). A call no runner has opened by then, its shard held
by none, is fenced in the store (`Store.swap`), so it never opens later:
`ran: false`. Cloudflare bounds a call's wait for its Durable Object's
answer, when it opens the call and whenever it reconnects after the
object was lost, at 60 s: twice the 30 s an object may hold off its
requests while it starts. The Worker cannot tell whether the object
opened the call, so there it is `Unconfirmed` (`ran: true`). Golem
fences a function's run in its pool inbox before its deadline; a run
whose refusing fence the inbox does not answer in time may yet begin, so
it too is `Unconfirmed`, as is a call whose worker or call inbox is
deleted by hand mid-call, and one whose router's poll of its inbox
fails or goes unanswered for 50 s (provisional). (On Golem, the detail
names a pool inbox's deletion only on a best-effort basis: Golem shows
no deleting state, so a poll that meets the inbox mid-deletion names its
own failure instead; the end is the same.) `NotStarted` means
literally that: the caller
had no element and no end of the call, and the provider knows it never
began. A call that has started is bounded too, by its provider's
mid-call bound: how long its caller waits to reach the call's host again
once it is lost (a Cluster runner gone with no runner holding its shard,
a Cloudflare Durable Object evicted and not reached again), derived as
the first-call bound is from how long the host lawfully takes to come
back. Past it, a caller that has had elements hears interruption, as a
caller whose run was lost after an element does on every provider, and
one that has had none hears `Unavailable` (`Unconfirmed`, `ran: true`:
the call had started, and how far it went is not known). The call itself
goes on where it runs, as one whose caller went away: it may run to its
end, its answer dropped, or a provider may stop it sooner, as Cloudflare
does once the caller's lease lapses (decisions 509, 512 and 1099).
`Unconfirmed` says the outcome is not known, not that the call has
ended. Effect Cluster's
is 47 s under `shardingDefaults` (`ShemCluster.midCallBoundOf`: the
first-call bound plus the 10 s a poll waits for news); Cloudflare's is
60 s (`MID_CALL_BOUND`), counting only the time the object is away. Each
runner or Worker can set its own, at most 15 minutes, the time an end is
kept for a caller away:

```ts
// Effect Cluster (code/shem-cluster): this runner's callers
ShemCluster.host({
  actors, sqlite, runner: { port: 4000 }, midCallBound: "2 minutes"
})
// Cloudflare (code/shem-cloudflare): this Worker's callers
host({ actors, midCallBound: "2 minutes" })
```

The case cannot arise on memory or SQLite, where a call's host is the
caller's own process. On Golem a function's worker can freeze, in a
Golem host call that never returns or busy in its own code, and no
timer of its own then fires; so can an actor's agent, in a turn. So a
started call's inbox takes its writer, the worker or the actor's
agent, for lost once it has shown no sign of life for 68 s
(`FIRST_START` plus the longest gap of the worker's watch,
`IN_RUN_CAP`), and its caller hears interruption or `Unavailable`
(`Unconfirmed`, `ran: true`) as above. A sign of life is the call's
begin, the writer's watch reading its lease, or an element or end it
writes, so the bound holds from the call's begin, whoever its caller.
An actor's call of a function has no inbox: its end comes to the actor
as a wire. There the worker's slot notes its signs of life, its begin
and a beat every 5 s while the run goes on, and the slot's watch ends a
call silent for 68 s for its actor, `Unavailable` (`Unconfirmed`,
`ran: true`), as an inbox would. So whoever calls a function, a router,
a worker or an actor, a worker that stops showing life is cut at the
same bound (ticket 146). A beat costs the claim agent about 22 KB of
oplog, almost all of it Golem's own record of the invocation, and costs
nothing when no call is in flight. While a call runs, its worker's
oplog grows too: about 0.8 MB every 5 s for a router's call whose
caller touches it, 185 KB for an actor's call (the Golem provider's
README has the figures). One limit: a beat names its call by the slot
and the slot's generation only. If a claim agent is deleted by hand and
made again, a beat from a worker of the old one can match a new call
that reaches the same slot at the same generation, and keep that call
alive while its own worker is frozen.
An actor's handler is synchronous: anything an actor waits for (an HTTP
call or an LLM call in a function, a timer) is a call whose answer comes
as a later turn, and a live actor waiting so is never taken as lost. A
turn itself waits only on Shem's own host calls, each with a sign of
life before it. An actor turn that never awaits for 68 s or more is
taken as lost, as a frozen one is (the law below).
The bound is fixed, not settable, and it does not cover a call that
Golem cannot create the agents for (the Golem provider's README).

One law covers long turns. An actor's handler is synchronous, so a
turn awaits only by ending; its next work is a later turn. A turn that
runs without awaiting for longer than its provider's mid-call bound is
taken as gone, and its callers hear `Unavailable` (`Unconfirmed`,
`ran: true`) naming the bound, or interruption if they had elements. A
call whose turns each end within the bound is live for as long as it
runs, and an attach to it answers "still running" at its bound
(decision 517). So keep long work in functions, or split it into
turns.

| Provider | A turn that never awaits |
| --- | --- |
| memory, SQLite | no bound: it blocks the process, callers included |
| Effect Cluster | the caller's mid-call bound (47 s by default) |
| Golem | 68 s, fixed |
| Cloudflare | the platform's CPU limit, not Shem's (below) |

On Effect Cluster the turn holds its runner's event loop, so the runner
answers no poll and its callers take it for gone. A caller that had not
yet heard the call start waits out the first-call bound first. The
second half does not yet hold there for turns run back to back with no
pause: such a call is taken as gone too (ticket 384). Cloudflare limits
a Durable Object's CPU time per request or message (30 s by default,
`limits.cpu_ms` up to 5 minutes); Shem does not emulate it, and an
object the platform evicts for it is a lost object, bounded by the
mid-call bound like any other.

Each provider moves to the new code its own way. Memory and SQLite: the
process restarts. Effect Cluster: runners are replaced one at a time, and
an actor moves with its shard, so old and new code run side by side until
the last old runner goes; your code may differ between runners, but
Shem's may not: a runner refuses to start beside a live runner of another
Shem Cluster protocol (`ShemCluster.ProtocolMismatch`), and the fix is to
stop every runner, then start the new version. The runners record the
protocol each speaks in the store, with its atomic compare and set
(`Store.swap`), so two runners of different protocols started at once
cannot both start (the Cluster provider's README). Cloudflare: each Durable
Object adopts the new Worker when it next starts. Golem keeps each agent
on the revision it was made with until it is updated, so Shem's deploy
(`npm run deploy` in `shem-golem`) moves every Shem agent to the new
revision by a snapshot update (Golem's manual update: the agent's
snapshot saved on its old code and loaded on the new, never a replay of
its history, which an agent of another protocol would refuse): actors,
function workers and Shem's own helpers (inboxes, senders, logs,
wakers). An owner and its wakers (an actor's, for its timers; a record's,
for its deadline) move as one: each waker after its owner, and none whose
owner stays behind, as a waker refuses a wake-up from an owner of the
other protocol and nothing would arm it again. It says loudly which it
could not move, a waker no owner accounts for among them: so a move
onto code built before decision 672's actor tag, which names an actor's
wakers, fails by name rather than splitting them from their actor. An
agent
mid-invocation (a function call running, a waker asleep) finishes on
the code it began with, and is moved when it ends. A call sent during
the move succeeds or fails by name (`Unavailable`, `ProtocolRefused`,
where it meets an agent of the other protocol); none waits on.
`npm run deploy -- --skip-agent-updates` skips that step, leaving each
agent on its revision until a later deploy moves it.

A Golem deploy across Shem's protocol drains first (decision 670).
It shuts a gate: every new request is answered 503, `Unavailable` with
the reason `Deploying` and a `Retry-After` (30 s), before anything of it
is read or sent, and Shem's own new work waits (a timer coming due, a
kept function call, a record's expiry). It then waits until nothing is
in flight: two looks, 3 s apart, find no Shem agent running, suspended
in a call or with invocations queued (but those the gate holds, an
actor's waker asleep until its timer's time), and no worker slot held, within
`--drain-bound` (120 s by default). Only then does it deploy, move every
agent, and lift the gate. So callers get 503 `Deploying` for up to the
drain bound and the move, and a timer due meanwhile fires once the gate
lifts. If the work in flight does not end within the bound, the deploy
deploys nothing, lifts the gate, names each agent still in flight with
how long it has been, and exits 1: run it again with a longer
`--drain-bound`, or let that work finish first. A deploy that does not
cross a protocol shuts no gate.

Such a deploy must go through `shem deploy golem` (or `npm run deploy`
in shem-golem): a bare `golem deploy` shuts no gate and moves no agent,
and its new code then answers every request 503 `Deploying` ("its move
not done") until a `shem deploy golem` has moved the agents and
recorded it. The gate is an environment secret, `shemDeploy`, that every
Shem agent declares, so `golem.yaml` gives each environment a default
for it (the `golem.yaml` that `shem deploy golem` writes has one for
`local` and `cloud`, and it refuses to deploy to an environment whose
manifest gives none, naming the lines to add):

```yaml
secretDefaults:
  local:
    shemDeploy: "{}"
```

Golem applies a default only to a secret with no value, never over one
the deploy wrote. Each request reads the gate once, a host call served
by Golem's executor, not an agent's RPC: about 4 ms a request idle and
17 ms under load, measured on Golem 1.6.5. Two limits. A deploy from a
revision whose Shem has no gate drains, but that code takes new work
all the while, so the first such deploy can still lose work in flight;
a rollback onto such a revision is the same (below). And how soon the
gate reaches every agent is measured, not guaranteed: Golem bounds
neither how soon a changed secret reaches an agent nor its scheduler's
2 s round, so the drain's two looks are 3 s apart, past both and past
the slowest reach measured, 400 ms under load.

`shem rollback golem` across a protocol goes through the same gate, by
the same code (decision 674): it shuts the gate and drains before its
switch (`--drain-bound` as for a deploy; a drain that does not end
switches nothing and exits 1), then switches, moves the agents and
lifts the gate. It knows the target's protocol from a record the deploy
keeps in the gate's secret, each deployment's protocol as its own
reapers answer; a target with no record counts as a crossing, said with
a warning.

What the gate's `moved` guarantees: a reader of protocol p is admitted
only while p ≤ `moved`. Every crossing, deploy or rollback, shuts the
gate with `moved` one below the target's protocol, and lifts it to the
target's protocol only once its move has finished and reported. So a
deploy or rollback whose process dies keeps the gate shut: the lease
lapses, but the target's code still answers 503 `Deploying`. Running it
again finishes the move: the deploy again, or `shem rollback golem
<deployment>` naming the deployment now current, which finishes the move
without a switch (naming the current deployment is otherwise a usage
mistake). A finished move opens the gate even when it left agents
behind: each is named, the command exits 1, and each keeps its own code
with its helpers (decision 672), wires across protocols to it refused by
the protocol guard (decision 509). The lift also records `kept`: the
component and revision of every agent the move left off its target,
whether queued mid-invocation, failed or held (decision 677). A reader
whose own component and revision `kept` lists is admitted past `moved`
once no lease is live. So an agent a rollback leaves above the target,
such as a waker held in its wake through the move, finishes that
invocation on its own code and then takes its queued update; without
`kept` it would wait behind the gate for good. A shut carries no `kept`.
A rollback onto code built before the
gate is said with a warning: that code reads no gate once it is current,
so nothing holds new work off while its agents move. One onto code built
before the actor tag is said too: the move cannot tell its wakers'
owners, so each waker fails the move by name.
An agent the deploy did not move serves on its old code, its calls and
its own timers included, until it is moved: the router does not check a
target's revision, and `shem deploy golem` exits 1 when the deploy
leaves an agent behind. An actor refuses a wire from a Shem helper of another protocol,
and says so, as Cluster refuses a runner of another protocol.
`test/deploys.ts` and the deploy property (`test/properties/deploys.ts`)
check this on memory and SQLite, and each provider runs the same cases.

## Providers

The same actors and functions run on every provider. Each runs actors
through the same host and function calls through the same executor
(`executeCall` in `shem/provider`): Effects and streaming Channels
alike, so harnesses run everywhere; a crashed implementation, a
function's or an actor handler's, is reported as a defect and its call
ends as interrupted, in one report on every provider: `<function>: a
defect; its call ends interrupted: <defect>`, or `<actor>/<key>
<method>: ...` for an actor (decision 636). A provider's own sink hears
that report as `executeCall` gives it, and adds nothing to it (ticket
173). A provider with a table of calls by key runs each kept run from
Effect code through `keptRun(f, hosted, actors)` from `shem/provider`,
`hosted` every function it hosts (its `hostFunctions`) and `actors` every
actor it hosts (its `hostActors`), so the run has its host's services and
never a caller's (ticket 297). What a streaming call's
caller holds unread is bounded the same
way on memory, SQLite, Cloudflare, Effect Cluster and Golem
(`internal/bounds.ts`, see Clients). A timer or a triggered call never
ends before its time on any provider: a fractional time is rounded up to
the whole millisecond a store keeps, and a provider waiting in Node uses
`sleepUntil(at)` from `shem/provider`, which waits again when Node's
timer fires a millisecond early by `Date.now()`.

An attach over HTTP leaves at `ATTACH_BOUND`, its invocation running on
(decision 517). By default `Http.handler` keeps the bound by its own
clock. At the bound it sets the call's `Leave.leaving` (`AttachLeave`
in `shem/provider`) and interrupts the call, and the provider lets the
invocation go where it would have interrupted it. A provider that
serves the attach in another process applies the bound there instead,
so that leaving is that process's one answer, never a message sent
beside the request's end, whose order the runtime may break (decision
662). It does so through `AtBound`, given to its port's `start`
(`atBound`), or, for an attach not built on a port, through the
`Leave` read from the call's context. Such a provider:

- takes the bound as the attach starts (`take()`, or `leave.taken =
  true`), and `Http.handler` then does not leave by its own clock;
- counts the bound (`bound`, ms) from the attach's start, and gives a
  reconnect only what is left of it;
- ends the attach exactly once: by its end (`end`) or by leaving
  (`left()`, or `leave.leaving = true` and the call ended interrupted),
  never both, and nothing is reported after either;
- calls `left()` only once the place serving the attach has let it go
  with its invocation running on, so that the request's abort, which
  follows, interrupts nothing.

The laws: an attach that left at its bound is answered "still running"
with the elements it gave; its invocation runs on, and an attach after
it hears its end. Cloudflare's actor object applies the bound itself
(`{"left":true}`); memory and Effect Cluster decide leaving in process
and keep `Http.handler`'s clock.

| Provider | Program side | Callers outside |
| --- | --- | --- |
| memory, SQLite | `ShemProvider.memory`, `.persistent` | `Http.handler` |
| Effect Cluster | `host` (`code/shem-cluster`) | its runners' `Http` routes |
| Golem | `host` (`code/shem-golem`) | Golem's `invoke`, `stream`, `ShemHttp` |
| Cloudflare | `host` (`code/shem-cloudflare`) | the Worker (`Http`'s routes) |

Effect programs (clients, `create`, `trigger`, `submit`, receiving
methods) run on the first two, the same program on either. A provider
lives as long as its Layer's scope: when that ends, its running calls are
interrupted and it writes nothing more to its store (a new provider over
the same store takes over), so keep the Layer for as long as its clients,
or an `Http.handler` built from it, are used. Effect code
anywhere reaches actors served behind HTTP (by `Http.handler`, an Effect
Cluster runner, the Cloudflare Worker, or the Golem app's `ShemHttp`
router) with
`Http.provider(url)`, a client-only provider: the ordinary client API,
calls and streams, keys and interruption, and, behind `Http.handler`, an
Effect Cluster runner, the Cloudflare Worker (which runs `Http.handler`
itself over its actors' objects) or the Golem router, `create`, receipts
and methods that receive. Golem's router honours keys and interruption
and streams each element as it is emitted (it polls the call's inbox
agent, and notices a caller gone once Golem ends the router, or once
its 10 s lease lapses); the Cloudflare Worker forwards keys and interruption (a
caller's going away reaches the actor under the `enable_request_signal`
compatibility flag, on by default from compatibility date 2026-11-17):

```ts
const env = ShemProvider.remote({ actors: [Counter] }).pipe(
  Layer.provideMerge(Http.provider("https://shem.example.com")))
```

`Http.provider` sends with the runtime's own `fetch` unless given one.
A Worker's, a browser's and Golem's QuickJS `fetch` set no deadline of
their own. Node's does: it cuts an answer whose headers take 300 s, and
a stream silent for 300 s. So in Node, give it `longFetch` from
`shem/node`, one shared undici dispatcher with neither limit (ticket
563, decisions 1185 and 1187). A call then waits as long as its
caller's own bounds say (an Effect timeout, interruption), and a
connection closed unanswered is still `Unavailable`. Under Bun, whose
`fetch` reads no dispatcher and ends a silent body at 300 s,
`longFetch` sends each request with `timeout: false` instead (ticket
581, decision 1188); it tells Bun by `process.versions.bun`. Only
`shem/node` imports undici, so no other runtime's bundle carries it:

```ts
import { longFetch } from "shem/node"

const env = ShemProvider.remote({ actors: [Counter] }).pipe(
  Layer.provideMerge(Http.provider(url, { fetch: longFetch })))
```

Golem and Cloudflare host actors for their platforms' callers, with the
exit and, for streaming methods, the elements in order. Golem's router
also takes a receiving method's argument and elements as an NDJSON body
read as it arrives (`{"argument": ...}`, then `{"element": ...}` lines),
answering NDJSON, and serves creation and receipts: a submitted
invocation's record is its inbox agent, kept while the invocation runs
and for the retention after its end (then deleted through Golem's REST
API), which holds its elements and its end, so a receipt re-attaches any
number of times until then, and a re-attached caller that goes away
interrupts the invocation. It serves its component's functions at
`/fn/<name>` too, and answers `Http.handler`'s statuses for every actor
type its component hosts or lists in `host`'s `remote` (the definitions
of actor types other components host): 404 for an id never created, 400
for an argument or key a definition refuses. It answers `Prefer:
respond-async` (202 once sent) and, with a `Trigger-At` header, keeps
the call in Golem until it runs: a function's as a scheduled invocation
of a new worker agent, an actor method's as a scheduled delivery to its
agent, each with the `Idempotency-Key`. A lookup or call of an id never
created leaves no agent behind (the one Golem makes to address it has
itself deleted, given `cleanup`). On Golem a function call runs on one
of its component's pooled worker agents (64 by default, never deleted,
each claimed for one call at a time), and its implementation uses the
whole client API there (calls and creations, other functions, receipts,
triggers), its definitions resolved against what its component hosts,
lists in `remote` or serves; its `triggerAt` (`Fn.client(F).triggerAt`,
made in a function's worker agent) is kept in one of 16 timer agents, a
Golem scheduled invocation of which runs the call at its time on a
pooled worker, through the implementation its caller saw, with its key.
Pooled workers and timer agents snapshot at the end of every
invocation, so a recovery replays at most the run under way, never an
earlier one: a resume that replayed a worker's whole history took 3.6 s
for 4232 entries, and could stop for good in an earlier run's record
(G69). Golem has no call by which an agent snapshots itself when it
chooses (G71), so the bound is the policy's, every invocation. On Golem
1.6.4 a count of more than one could be reset before it was reached
(G61); 1.6.5 counts per agent. A call's
inbox and its input are slots of the component's pool inboxes, never
deleted. The pools' sizes are one `host` option, `pool: { inboxes,
slots, workers }`: 16 inbox agents of 64 slots each and 64 workers by
default. They are capacity, not semantics. A call that finds every
slot, or every worker, held for its first-call bound ends `Unavailable`
with the reason `Exhausted` (`ran: false`; 503 with `Retry-After` over
HTTP, as any call that did not run is answered 503), and never runs on
an agent of its own. `Exhausted` means the provider heard every claim
agent of the pool answer that every slot was held: a claim the bound cuts
before then ends the call `NotStarted`, and no round of claims starts
that cannot finish before the bound. Golem keeps
every agent it makes, so its `host` can have a call's other helper
agents (its record, its waker) delete themselves through Golem's REST API
once the call ends, given `cleanup` (its URL and a token;
`cleanupFromEnv` reads them from the environment) and `deleteHelpers:
true`. That switch is off by default until Golem fixes two of its bugs
around deletion (G32, G38): helpers are kept, and a receipt still lapses
at its deadline. A function that awaits a Golem promise itself
(`Agents.Promises.await` in its own code) must complete it before it
returns, on any exit: Golem does not finish an invocation while an await
it started is pending (G52), so a run interrupted in one leaves its
worker suspended for good. Shem gives no other call to such a worker
(its slot waits until Golem says it is idle, and after 60 s the worker
is left, never deleted, and a fresh one takes its slot), but each one
left is an agent kept. Nor should the await be interrupted at all.
Shem interrupts a run that is cancelled, fenced or left by its caller.
An interrupted promise await stays open, and a later replay of its
worker can stop for good where Golem delivered its completion (G69). So
await a promise uninterruptibly, to its completion, and to stop it
early, complete the promise rather than interrupt its await. Shem
awaits and completes its own promises so, and starts no await of a
promise once its release has begun. An await that began before the
release still asks Golem for its result only later, so it never blocks
when the completion succeeds: the completion answers it at once. Nor
does it block on a failed completion: on Golem 1.6.5 a completion of
an agent's own promise either answers or traps the invocation, which
Golem then retries from its history. The failure never reaches the
code that could go on to wait (ticket 138). The same holds for a
function's own durable sleeps and calls: a cancel, a fence or a caller
gone interrupts the user's run, and a sleep or RPC cut that way is
recorded as cancelled, an ordering a later replay can fail to reproduce
(G69's fourth sighting). Shem's own loops inside a run (its input poll
and its caller watch) are never cut: they sleep in steps of 250 ms and
end at the next step once the run has ended. The Golem provider's page
has an example. Effect Cluster keeps every
wire as a persisted cluster message, so actors, function calls and
timers move to another runner when theirs ends; every runner hosts the
same actor types and functions, and each collects what finished (a
call's record once its caller has the end, processed messages after its
`retention`; `code/shem-cluster/README.md` has the rest). Its runners
keep Sharding's messages and Shem's store in one SQLite file through
`sqliteClient(path)` and `sqliteStore(path)`, which share one connection
per file per process: `node:sqlite` waits for a lock synchronously, so a
second connection writing during a transaction stopped the thread and
failed "database is locked". That connection runs in a worker thread,
so a commit's flush never stops the event loop (ticket 443); the store
reads on a read-only connection of its own. The worker starts from its
source inside Cluster's code, not from a file beside it, so an app that
hosts Cluster can be bundled into one file (esbuild, for one) with no
extra step. A worker that cannot start fails the store's open at once,
with an error naming it (ticket 464). A transaction's pages stay in
memory until its commit, so a statement writes nothing to disk while the
event loop waits for the worker. A transaction's memory is about the
size of what it saves, such as an actor's state (ticket 473). A call
the worker does not answer within 60 s ends the connection: it and
every later write of the store fail at once, naming the file and that
its connection is gone (ticket 474). A runner on that file stops: its
shards, its registration and its identity are released through a fresh
connection, and another runner takes its shards within seconds, though
its process lives on (ticket 478). A `ROLLBACK` that fails, after a
failed commit or statement, leaves the connection in no known state, so
the connection is discarded: its worker is stopped, which drops its
transaction, and a fresh connection is opened on the file in its place.
Each caller of the failed commit is answered with its failure, and no
later statement runs inside the dropped transaction (ticket 488). The
store's writes wait for another process's lock without blocking the
event loop: each is tried with no
busy timeout and tried again after a pause (2 ms, doubling to 50 ms), in
order, so a busy file holds the runner's output back but never answers a
caller with "database is locked". One file makes it a provider for one
node (decision 799): a process stopped while it holds the file's write
lock (a debugger, a frozen VM, `SIGSTOP`) stops every other writer, and
the runners wait: on one node a runner's lease is its process's life
(decision 819), so a slow or frozen file makes Cluster slower, never
makes a runner drop its shards or fail over. A runner holds a shard
until it releases it or its process ends (a runner in another process
is judged by its process id and start time; a hung process keeps its
shards until it is restarted, its callers hearing `Unavailable` at
their mid-call bound). Once the lock is let go each runner renews its
own locks within 4 s at the defaults, with no write lost or doubled. A write
of an actor or call waits no longer than its runner's lease of the
shard: once that lapses the write
is refused (`Fenced`) and the entity stops there. An actor or call has
one owner at a time there too, as on Cloudflare and Golem: a runner
whose shards another takes over (once it is found dead, or by time where
runners cannot be judged by process) writes nothing more of what it
held.
Each shard has a generation, moved on when a runner other than the last
takes it (or the last takes it back after its lease lapsed); an
activation takes it under a check that the shard's lock is this
runner's, and every write to Shem's store is a compare-and-set on it, so
the stale runner's writes are refused and the entity is stopped there
(`Fenced`). There, what a caller sends a function call is answered as it
comes, so an entity's mailbox never fills, and kept in Shem's store
until the call is over, so a run again gets all of it, however its
runner died; a later run heard as interruption is stopped; each call
numbers its own runs, so the store needs no atomic increment; and a
process stopped or killed before it tells its calls' records it went
away is noticed by its lease, ten seconds after it stopped renewing it,
and its calls still running are then treated as if their callers had
gone away: each invocation interrupted, so a process only stalled that
long hears interruption of invocations that were interrupted, never of
ones that run on; a call that had ended keeps its record, end and all,
for 15 minutes (as Cloudflare keeps an end for a caller away), so a
stalled process that resumes hears its end, as on memory and SQLite
(`ShemCluster.provider` needs the cluster's `MessageStorage` for this,
as well as `Sharding`). A function's `triggerAt` is a persisted message
too, kept until the call has ended, so it runs after a restart (at least
once, with its idempotency key), through the function's implementation
there, waiting until there is one, as on SQLite. A stream element that
arrives after its call's record was collected is dropped however late it
comes: the caller opens the record before it sends the invocation. On
Cloudflare, a function's implementation that triggers a function at a
time (`Fn.client(F).triggerAt`) has the call kept in its function
object's storage, its alarm set for its time, until the call has ended
(at least once, with its idempotency key, as on SQLite); and a submitted
invocation's record is kept in its actor's object, written with its
snapshots. A function's implementation there uses the whole client API,
as on memory: it calls and creates actors (the one awaiting it too),
calls another function (`ShemProvider.remote`, the implementation the
`functions` Layer builds or registers), streams, sends elements, submits
and attaches receipts, and triggers calls (one at a time is kept by its
actor's object). Its calls carry its key and are interrupted when it is;
one whose object is evicted mid-call runs the function call again, with
its key (at least once, as an eviction of the function object does).

## Policies, timers and budgets

```ts
yield* p({ item: "tea" }).pipe(Policy.retry(Schedule.recurs(3))) // derived keys
model.pipe(Model.withBudget({ resource: "llm-steps", perStep: 1 })) // steps spend
const slow = Fn.implement(Slow)(run, { timeout: "20 millis", retry })
calls: { timeout: Call.one(Timer.Sleep) }  // a core capability:
  // then request.timeout({ millis: 5000 }); its response is response.timeout
const budget = yield* Budget.Budget; yield* budget.spend("llm-tokens", 600)
Actor.permissions(impl) // { functions, calls, creates, core }: permissions
```

A policy applies to functions that answer one value (retrying a stream
would repeat elements its caller has seen); bound a stream with a timer.
`Fn.implement` refuses a `timeout` that is no duration of zero or more
(NaN, a negative number, a malformed string).

Options objects (`Harness.loop`'s, a policy, `Model.withBudget`'s,
`Http.provider`'s, `ShemProvider.remote`'s, the HMAC helpers', Cloudflare's
`host`) refuse a key they do not read, naming it and the key it may be a
misspelling of: a variable passes TypeScript's excess-key check, and the
key would otherwise be ignored. `Model.withBudget` refuses a `perStep`
that is no finite count. They refuse a value of another type too,
naming its option (a string of context files, a `retry` that is no
`Schedule`, a `fetch` that is no function), and options that are no
object; null reads as an option not given where it has a default. A
policy's `timeout` is any `Duration.Input`, a `DurationObject` (`{
seconds: 1 }`) among them, whose keys are checked.

An interceptor applies to what it is given (decision 347): to an
implementation's Layer, `Fn.intercept(F, around)(impl)`, it is
server-side, seen by every caller; to a client,
`Fn.intercept(F, around)(client)` or `Fn.intercept(client, around)`, it
is client-side, a client seen only by calls through it. `around(argument, next,
call)` runs in place of each call and may run `next` (the call as made),
`call(argument)` (the implementation with an argument of its own, as for
redaction), change the answer, or answer without either; neither runs
until it is run, and the rest of the implementation's Layer is kept. A
model's steps are a function, so they intercept the same way:

```ts
const checked = Fn.intercept(Price, ({ item }, next) =>
  Effect.tap(next, (n) => Effect.log(item, n)))(price)
const counted = Fn.intercept(Model.Step, (_argument, next) =>
  Ch.unwrap(Effect.as(Effect.log("a step"), next)))(model)
```

An actor's client is intercepted method by method,
`Actor.intercept(D, { m: around })(client)` (a partial record), or every
message at once, `Actor.interceptAll(D, (message, next) => …)(client)`,
whose interceptor is parametric in the message. Both are client-side and keep
the client's id; an intercepted call that answers one value keeps
`trigger` and `triggerAt` (run here) and has no `submit`. The laws
(identity, composition, `intercept` agreeing with `interceptAll`) are
checked in `test/intercept-clients.ts`.

An actor's implementation is intercepted by two functions (decision 349):
`before`, from a method's argument to its argument (failing as the method
fails), and `after`, from the argument and the method's outcome to its
answer. `Actor.before(D, "m", name)` and `Actor.after(D, "m", name)`
define them, `Fn.implement` implements them, and they are hosted beside
the actor as any function is, on any provider:

```ts
const Check = Actor.before(Desk, "quote", "desk.quote.check")
const guarded = Actor.intercept(Desk, { quote: { before: Check } })(desk)
const app = ShemProvider.host(guarded).pipe(Layer.provideMerge(
  Fn.implement(Check)(({ item }) => item === "secret"
    ? Effect.fail("unknown item" as const) : Effect.succeed({ item }))))
```

This is server-side: every caller goes through them, a turn's request
included. While one runs the call is parked, and its answer is logged as
any request's is, so a restart replays it. `after` sees the answer the
method gives, in its turn or a later one (a parked invocation's). The
implementation sees nothing of it: its state, calls and `serving` are
its own. `Actor.interceptAll(D, { before, after })` is the sum form, with
`Actor.beforeAll(D, name)` (from a message to a message of the same
method; another method's interrupts the call) and `Actor.afterAll(D,
name)` (for the methods answering one value). `{ before, after }`
intercepts a client too, and agrees with the same on the implementation;
an `around` intercepts a client only, since a method's turn changes state
and cannot be run again as `next` may be. A method implemented by
`Method.implement` is not intercepted on the implementation (its turns
are its machine's). Laws: the identity functions change nothing, and an
implementation intercepted twice runs the outer `before` first and the
outer `after` last (`test/intercept-server.ts`).

Clients compose (decision 340). Each operator takes clients and gives a
client, a composite: an anonymous value, client-side (nothing is
deployed or named), whose Schemas derive from its parts' and whose calls
need what theirs need. Operators are dual as Effect's are (`Fn.race(f, g)` or
`pipe(f, Fn.race(g))`). Definitions do not compose: they are addresses.
A definition is implemented with a composite by
`Fn.implement(F)(composite)`, a Layer needing what its calls need; the
types check it fits `F`:

```ts
const parse = Fn.client(Parse), price = Fn.client(Price)
const quote = Fn.andThen(parse, price)        // or pipe(parse, Fn.andThen(price))
yield* quote({ text: "tea" })                 // requires Parse and Price
const quoteFn = Fn.implement(Quote)(quote)    // Quote, by name, for others
const shown = Fn.map(price, Schema.String, (n) => `$${n}`)
const lookup = Fn.taggedUnion({ price, stock: Fn.client(Stock) })
const bound = Fn.provide(price, ctx)          // its calls run in ctx
```

| Operator | Like | Does |
| --- | --- | --- |
| `andThen(f, g)` | `Effect.andThen` | f, then g on its result |
| `orElse(f, g)` | `Option.orElse` | f; on its error, g on the same argument |
| `race(f, g)` | `Effect.race` | both; the first success answers |
| `zip(f, g)` | `Effect.zip` | both at once; `[a, b]` |
| `map(f, schema, h)` | `Effect.map` | f, then a pure `h` |
| `mapInput(f, schema, h)` | `Sink.mapInput` | a pure `h`, then f |
| `taggedUnion({ k: f })` | `Schema.TaggedUnion` | `{ _tag, argument }` routes |
| `cases(u)` | | a tagged union's parts |
| `provide(f, context)` | `Effect.provide` | f's calls, run in `context` |

`andThen` fails with either's error; `orElse` falls back on an error, not
an interruption; `race` answers with the first success, interrupting the
other, and when both fail the last failure is the error; `zip` ends at
its first failure, interrupting the other. The types refuse parts that do
not fit, inline or piped, streaming parts, and definitions given for
clients; composites nest. The laws (associativity, identities,
`orElse(f, f)` calling f twice, implementing a definition with a
composite changing nothing) are checked in `test/compose.ts` and `test/compose-more.ts`.

Actors' methods compose as functions. `Actor.fn(D, "m")` is method `m`
seen as a client whose argument is `{ to, argument }` (the actor's id,
and the method's argument) and whose result and error are the method's;
its calls need a provider and the actor. Every `Fn` operator then takes
it: `Fn.mapInput` fixes the actor, `Fn.zip` asks two; given to
`Fn.implement`, it implements a function by the method, at one actor or
at one chosen from the argument:

```ts
const add = Actor.fn(Counter, "add")
const addToA = Fn.mapInput(add, Schema.Number,
  (n) => ({ to: a, argument: { by: n } }))
const deposit = Fn.implement(Deposit)(Fn.mapInput(add, DepositArgument,
  (x) => ({ to: x.who === "a" ? a : b, argument: { by: x.n } })))
```

Both behave as the actor's client does (`test/compose-actors.ts`); a
streaming method is refused.

Actors' clients join in unions. `Actor.taggedUnion({ till,
stock })`, of two actors' clients, has the calls `till.pay`,
`stock.take`, and so on: each part's, prefixed by its key. It is
client-side and anonymous: no name, no id of its own, nothing hosted or
deployed; it is its parts, routed, each call going to the actor its
part's client names and needing what that client's calls need. Its
state is its parts', each keeping its own. `Actor.cases(desk)` gives
the parts back; parts may be unions; a part's key may not be empty or
hold ".". The laws (routing to the part, cases, the empty union as unit,
nesting associative up to renaming tags) are checked in
`test/compose-unions.ts`.

```ts
const desk = Actor.taggedUnion({
  till: Actor.fromId(Till)(tillId), stock: Actor.fromId(Stock)(stockId) })
yield* desk["till.pay"]({ amount: 3 })        // Till's pay, at tillId
```

A sleep that would end past the start of 2189 (as far as Cloudflare's
alarms reach), `Infinity` included, never ends. A recurring schedule is an
actor that waits on `Timer.Sleep` and repeats:
each wait is a durable timer, so the schedule survives restarts.

## Events and HTTP

```ts
yield* Stream.runForEach(ShemProvider.events, log) // every wire, process-wide
const handle = yield* Http.handler(Counter, Harness.Harness)
// POST /counter/<key>/next -> JSON; streaming methods -> NDJSON
const fns = yield* Http.handler(Price)            // POST /fn/price
const key = encodeURIComponent(Actor.idOf(c).key) // arg:{"start":0}
// POST /counter {"start":0}            -> 200 {"key":"create:..."}
// POST /counter/<key>/next/receipts    -> 202 {"actor":...,"method":"next","handle":...}
// POST /counter/<key>/next/receipts/<handle>  -> the call's answer
// POST /counter/<key>/next/receipts/<handle>/cancel  -> {"cancelled":true,"end":...}
// POST /counter/<key>/add/timers/<id>/cancel  -> {"cancelled":true}
// POST /counter/<key>/feed  '{"argument":{"scale":2}}\n{"element":1}\n'  -> NDJSON
```

Functions are served too, at `POST /fn/<name>` (an Effect Cluster
runner's port serves every function its `functions` implements; the
Golem router serves its component's functions; the Cloudflare Worker
serves every function its `functions` Layer implements, each call run in
a function object of its own and kept there as an actor's function call
is: one an eviction cuts off runs again, and its caller hears its real
end). The body is the method's argument as JSON (none
for a method without one). The key is the actor
id's key, URI-encoded: `arg:<argument as JSON>` (`arg:` for a
singleton), respelled canonically. (Names travel as they are: an actor's
name may not hold `/`, and no actor, method or function may be named `.`
or `..`, which a URL path resolves away, nor hold a lone surrogate, which
has no UTF-8 to percent-encode; `define` refuses them.) A key
holding `/`, `\` or a control character (which some gateways refuse in a
path, Golem's among them) may instead travel as `~` and its UTF-8 in
base64url; `Http.provider` sends it so, and every router reads both
forms. Statuses: 200 (result), 422 (error), 409 (interrupted, and a
call whose implementation crashed: its defect is logged on the host and
the call ends interrupted, on every provider, decision 636), 500 (a
defect of the server's own), 400 (a body that is not JSON or does not
decode, a key that does not decode, a body for a method that takes
none). An `Unavailable`
end, `{"defect": ..., "unavailable": {...}}`, is answered by whether the
call ran, not by its reason, so a status alone says whether sending the
call again is safe: 503 if it did not run (`ran: false`, such as
`NotStarted`, or `Exhausted`: the provider's pool for calls in flight is
all in use, its `resource` `inbox` or `worker` and its `limit` the
pool's size, which adds `Retry-After`; or `Deploying`: the provider is
deploying a change of Shem's protocol, its `retryAfter` the seconds to
wait, given as `Retry-After` too), 500 if it may have (`ran:
true`: `Unconfirmed`, or anything a call it made met, `via: "callee"`).
Every provider answers so (decision 635). The rest of the
client API has routes of its own. `POST /<actor>` creates an actor, its
body the constructor's argument, and answers `{ "key": ... }`.
`POST /<actor>/<key>/<method>/receipts` submits, its body the argument
(and the `Idempotency-Key` the invocation's, and `Receipt-Retention`,
whole milliseconds, its record's retention, capped at the provider's
maximum: any other value is 400, as `Http.provider` sends what
`Invocation.withRetention` asks), answering 202 with the
receipt (`{ actor, method, handle }`) once the invocation is kept;
`POST /<actor>/<key>/<method>/receipts/<handle>` re-attaches, answered
as the call is, or 404 with `{"error":{"_tag":"ReceiptNotFound",
"actor":{...},"method":...,"handle":...}}` when no record is kept (never
submitted, another method's, or past its deadline; a stream's
re-attach too, answered once its record is found), which
`Http.provider` fails the call with as `ReceiptNotFound`. A stream's
re-attach whose record goes under it after it answered 200 (its reader
stopped reading for longer than its lease past the deadline, or its
provider lost the reader's place and found the record past its deadline
on reconnecting) cannot change its status, so it ends with that same
body as its last line, after the elements it had (`{"element":1}`, then
`{"error":{"_tag":"ReceiptNotFound",...}}`); the invocation is not
interrupted, only that reader's view of it ends, and attaching again
answers 404. `Http.provider` fails the call with `ReceiptNotFound`
after handing on those elements, on every provider (memory, SQLite,
Effect Cluster, Cloudflare and Golem, decision 391).
A re-attach with no end within `ATTACH_BOUND` (50 s, decision 517)
answers "still running", its invocation going on, nothing interrupted:
202 `{"running":{"elements":0,"received":0}}` for a call that neither
streams nor receives, or, for one that does, that object as the last
line of its stream, after the elements it wrote
(`{"running":{"elements":n,"received":m}}`: `n` the elements written,
`m` the elements of the caller's that reached the invocation). The
caller attaches again: that answer gives every element again from the
first, so it skips the `n` it heard, and it sends again what it sent
after the first `m`. `Http.provider`, `shem attach` and the MCP server's
`attach` do this themselves, so their callers see one call.
`POST /<actor>/<key>/<method>/receipts/<handle>/cancel` interrupts the
submitted call, waits for its end and answers 200
`{"cancelled": <bool>, "end": <end>}` (`Invocation.cancel`, Durability,
above; a handle never submitted
`{"cancelled":false,"end":{"interrupted":true}}`); 400 a key that does
not decode, 404 an unknown actor or method, 405 any other HTTP method,
401 or 403 from a verifier, 501 where the provider cannot cancel. A method or function
that receives takes its body as NDJSON, read while the answer streams
back as NDJSON: `{"argument": ...}` first (left out for none), then one
line per element, `{"element": ...}` (a receipt's call: element lines only); a
line that is no element ends it with a defect line saying so, and the
body's end sends nothing more (no end of input is sent). Such a body
streams, so `Http.verified`, which reads a whole body, cannot check it.
`Http.provider` uses these routes: `Actor.create`, `.submit` and
`Invocation.attach` work through it, and a call that receives streams
its elements as the request's body, which needs a `fetch` that sends a
body as it is made (Node's does). An
`Idempotency-Key` header becomes the invocation's key, and one not empty
makes the call one per (actor, method, key) within the callee's window
([Idempotency keys](#idempotency-keys)); `Shem-Key`, which
`Http.provider` sends for a key not given, only names it. A client that
goes away (cancels the stream, aborts the request) interrupts the
invocation. A request with `Prefer: respond-async` to a method that does
not stream is fire and forget: 202 once its invocation is kept by the
server's provider (Cluster's and Cloudflare's routers answer it too;
`Http.provider`'s `trigger` and `triggerAt` send it, so such a call is not
tied to its request: a client that goes away after the 202 does not
interrupt it). A method or function that does not stream or receive is
triggered at a time with a `Trigger-At` header (an RFC 3339 date-time)
on its route
(`POST /<actor>/<key>/<method>` or `POST /fn/<name>`; for a function,
with none, now): the call is handed to the server provider's own
`triggerAt` (an actor's `trigger` with that time, a function's
`triggerFunction`), kept there until it has run, as
`Actor.client(A).m.triggerAt` and `Fn.client(F).triggerAt` keep it on
that provider, with the `Idempotency-Key` as its key, and answered 202
once kept (400 for a time that is none, an argument that does not decode,
or a method or function that streams or receives). Without `Trigger-At`,
`Prefer: respond-async` keeps its meaning above.

A 202 answering a `Trigger-At` carries the timer's id in a `Shem-Timer`
header and its reference as the body, `{"actor":{"actor":...,"key":...},
"method":...,"timer":"t-..."}` or `{"function":...,"timer":"t-..."}`
(Durability, Timed triggers, above); one without `Trigger-At` answers
`null` and no `Shem-Timer`. `POST /<actor>/<key>/<method>/timers/<id>/cancel`
and `POST /fn/<name>/timers/<id>/cancel`, no body, drop the timer if it
has not fired: 200 `{"cancelled":true}`, or `{"cancelled":false}` when it
is not pending (it fired, was cancelled before, or never existed); 400 a
key that does not decode, 404 an unknown actor, method or function, 405
any other HTTP method, 401 or 403 from a verifier, 501 where the
provider cannot cancel. The route is scoped to the timer's target, so a
router finds the object or agent that keeps it; a timer id is never
`receipts`, so `/fn/<name>/timers/<id>/cancel` never meets an actor named
`fn`'s routes. `Http.provider`'s `triggerAt` answers the reference the
server's `Shem-Timer` gives, and its `cancelTimer` sends the route.

Every 202 answering `Prefer: respond-async` carries `Preference-Applied:
respond-async` (RFC 7240), and, when the request had `Trigger-At`, a
`Trigger-At` header with the time kept, as
`Date.prototype.toISOString()` prints it. `Trigger-At` is read strictly
as an RFC 3339 date-time: `T`, `t` or a space between date and time,
seconds required, an optional fraction, and `Z`, `z` or a `±hh:mm`
offset, on a real date (no leap second), whose instant lies from
0000-01-01T00:00:00Z to 9999-12-31T23:59:59.999Z (so the echo always has
a four-digit year). Anything else (`1`, `Dec 24 2026`,
`2026-12-24T09:00Z`, `9999-12-31T23:59:59-23:59`) is 400 on any `POST`,
before the path is read or anything is looked up (only a method that is
not `POST`, 405, or a `GET` of an inspection route, below, comes first);
a valid one is read only on a method's and a function's route, and
ignored elsewhere. `Http.parseRfc3339(text)` is that parser, a `Date` or
`undefined`, for any server to share; the Cloudflare Worker reads it
before a `/fn/` request waits for its functions Layer, and its own `POST
/call` route, a method's, reads `Trigger-At` and `Prefer: respond-async`
as a method's route does.

`Http.provider`'s `trigger` and `triggerAt` send these headers and return
once the server answers that 202, so a call through it is kept by the
server, not by a fiber in the caller's process, and a caller that exits
at once loses nothing. A 202 without `Preference-Applied`, or a
`triggerAt`'s without the matching `Trigger-At` echo, is a defect: an
older server that ignores either runs the call now, and that must not
pass for kept. The call is kept behind `Http.handler`, an Effect Cluster runner,
the Cloudflare Worker (which runs `Http.handler` over its own provider:
an actor's call is a timer in its actor's object, a function's is kept
in a function object with its alarm), or the Golem router (a Golem
scheduled invocation: of the actor's agent for a method, of a new worker
agent for a function).

Shem's own Node servers (`shem serve`'s and a Cluster runner's HTTP
port) close an idle keep-alive connection only once it is idle. A
request sent on it as its idle timer runs, as one is after the server's
event loop stalls past that timer, is read and answered, not reset;
Node's own server would destroy the connection with the request unread.

A connection that is reset before any answer (a server closing a
pooled keep-alive connection as the next request goes out: `ECONNRESET`,
`EPIPE`, or Node's "other side closed") ends the request `Unavailable`,
`Unconfirmed`, `ran: true`, naming the actor or function: the server may
have had it. An attach is the one request sent once more, on another
connection, since attaching again is always lawful. A call, creation,
submission, trigger or cancel is never sent again by `Http.provider`; make
it again under the retry law (an idempotent method, or the same
idempotency key):

```ts
yield* c.next().pipe(Effect.catchDefect((d) =>
  d instanceof ShemProvider.Unavailable && d.reason._tag === "Unconfirmed"
    ? Effect.fail("unconfirmed" as const) : Effect.die(d)))
```

`Http.provider` sets no deadline of its own, as no other provider does:
a `trigger` waits as long as the server takes to answer. Bound the wait
with `Effect.timeout`; interrupting the wait aborts its request, and a
call the server had not yet answered for may or may not have been kept:

```ts
yield* c.add.triggerAt(at, { by: 1 }).pipe(Effect.timeout("10 seconds"))
```

```ts
Http.parseRfc3339("2026-12-24 10:00:00.5+01:00")   // 2026-12-24T09:00:00.500Z
Http.parseRfc3339("Dec 24 2026")                   // undefined
```

```sh
curl -X POST -H 'Trigger-At: 2026-12-24T09:00:00Z' -H 'Idempotency-Key: r1' \
  -d '{"to":"ops"}' http://localhost:8080/fn/remind   # -> 202 once kept
curl -X POST -H 'Trigger-At: 2026-12-24T09:00:00Z' -H 'Idempotency-Key: r2' \
  -d '{"by":1}' http://localhost:8080/counter/<key>/add   # -> 202 once kept
```

Webhooks: `Http.verified(verify)` wraps any fetch handler so only verified
requests reach it (others get 401); `Http.hmacSha256` verifies an
HMAC-SHA256 signature of the body's bytes, as most webhook senders sign:

```ts
const hooks = Http.verified(Http.hmacSha256({
  header: "x-hub-signature-256", secret, prefix: "sha256=" }))(handle)
const api = Http.mounted("/api")(handle)          // under a path prefix
```

A client of a verified endpoint signs each request:
`Http.provider(url, { headers: Http.signHmacSha256(signing) })` (also
`fetch`, to supply the transport). An `idempotency-key` among those
headers is dropped: each call's own key goes there. `Http.mounted(prefix)`
puts a handler under a prefix, so an API and webhooks share a server;
the prefix is read as a request's path is, each segment decoded and its
dot segments (`.`, `%2e`) resolved.

Inspection routes (decision 496) read what an application holds rather
than call it: `GET /<actor>?limit=<n>&after=<cursor>` lists a type's
live actors (`shem actors`, below), `{"actor", "actors": [{"key",
"created"?, "active"?, "turn"?}], "next"}`, in key order, `limit` 1 to
1000 (default 100), `after` the `next` of the page before (its last
key), `next` `null` on the last page, with `Cache-Control: no-store`; an
unknown type is 404, a bad `limit` or `after` 400. Live actors are an
application's data, so a router answers these routes only when given a
verifier, `Http.handler(...definitions, { inspection })` (Cluster's
`http: { port, inspection }`, the Cloudflare and Golem hosts'
`inspection`): without one they answer 403 `{"error":"inspection is not
enabled on this server"}`; with one they run under
`Http.verified(inspection)`, so a request it refuses is 401. `POST`
routes are untouched by it, and `GET` on any other path is still 405.
`Http.bearer({ token })` is the verifier for them: `Authorization:
Bearer <token>` (the scheme in any case), the token compared in
constant time (a body signature of a `GET` would be a replayable
constant). A provider that cannot serve such a route answers 501, with
`Cache-Control: no-store` and `{"error", "unsupported", "instead"}`
(the command line exits 5). Each provider lists natively (decision
496): memory and SQLite their actors, `created` and `active` stored in
the snapshot write they already make (two columns of `shem_actors`, a
field in memory); Cluster the store every runner shares, so any runner
answers; Cloudflare the account REST API's List Objects, each object
then asked for the name, times and turn it stores with each turn
(waking it), needing an account id and API token (`host`'s `api`, else
501); Golem the component's `Shem<D>` agents, from one paged
`workers/find` listing through its REST API (at most 10,000 of the
component's agents: beyond that, 501 unsupported, `instead` `golem
agent list`), each one's `created` its
`createdAt` (no `active`: Golem keeps no last-active time), without an
actor whose key is hashed into its agent id, needing `cleanup` (else
501), whose reaping keeps never-created ids out. Listing agents is an
administration API (decision 502): Shem lists only behind the
inspection gate, never when it delivers a call. Listing creates and changes nothing;
following `next` until `null` yields every actor that existed throughout
exactly once; `created` is never later than `active`.

`GET /<actor>?methods` lists a type's methods (`shem methods`, below),
behind the same gate: `{"actor", "methods": [{"name", "argument"?,
"result", "emits"?, "receives"?, "error"?}]}`, in the definition's
order, each part its Schema's JSON Schema (JSON Schema 2020-12, its
definitions under `$defs`), as `shem list <actor> --json` prints it:
`argument` left out for a method taking none, `result` `{"type":
"null"}` for one answering none, `emits`, `receives` and `error` only
where declared. The query's other parameters are not read. An unknown
type is 404. The router answers from the definitions it serves,
asking its provider nothing, so it is the same on every provider and
reading it wakes, makes and changes no actor. Its methods and Schemas
are the ones `Http.openApi` (`shem schema --openapi`) writes for the
same definitions: each method's call path, and its request and answer
bodies. A console or client reads it to call a running application's
methods without its module (decision 1200):

```sh
$ curl -s 'http://127.0.0.1:8787/counter?methods'
{"actor":"counter","methods":[{"name":"next","result":{"type":"number"}},
 {"name":"add","argument":{"type":"object","properties":{"by":{"type":"number"}},"required":["by"]},"result":{"type":"number"}}]}
```

(Numbers abbreviated here: a `Schema.Number` also allows the strings
`"Infinity"`, `"-Infinity"` and `"NaN"`, as the wire carries them.)
Laws: the methods listed are the definition's, each once, in its order;
each part is `jsonSchemaOf` of its Schema, so every value the Schema
encodes is accepted by it and decodes back to itself; the list names
exactly the methods of `Http.openApi`'s call paths for the type, each
with the same Schemas; reading it changes nothing.

`GET /<actor>?modes` lists the modes of the implementation the
router's provider hosts for a type (`shem modes`, below), behind the
same gate: `{"actor", "modes": [{"name", "kind", "target"?, "next"?,
"modes"}]}`, in the order the implementation declares them. A
definition states no modes, so the implementation is what answers:
`kind` is `data` (a Schema), `call` (a method or function called on
entry, its `target` `{"kind": "method", "actor", "method"}` or
`{"kind": "function", "name"}`) or `machine` (a `Mode.make`, its own
modes nested under it at any depth); `next` is there only where a
`next` rule states one, a mode's name or, for a tagged result, a mode
per tag. A move a handler makes with `enter` is code, not a rule, and
is not listed; a method machine's own modes (`Method.implement`) are
the method's, not the actor's, and are not listed either. A type
without modes answers `"modes": []`. The query's other parameters are
not read (`?methods&modes` is the method list). An unknown type is
404; a router whose provider does not host the type (an
`Http.provider` pointing elsewhere) 501, saying only the server
hosting it can answer. The router asks its provider for the hosted
implementation (`implementationOf`, which every provider in this
repository gives) and nothing else (decision 1094):

```sh
$ curl -s 'http://127.0.0.1:8787/order?modes'
{"actor":"order","modes":[{"name":"cart","kind":"data","modes":[]},
 {"name":"paying","kind":"call","target":{"kind":"method","actor":"payment","method":"charge"},
  "next":{"Paid":"paid","Declined":"cart"},"modes":[]},
 {"name":"review","kind":"machine","next":"paid","modes":[
  {"name":"waiting","kind":"data","modes":[]},
  {"name":"checking","kind":"call","target":{"kind":"function","name":"card"},"next":"waiting","modes":[]}]},
 {"name":"paid","kind":"data","modes":[]}]}
```

Laws: the modes listed are the implementation's, each once, in its
order, nested as declared; each `next` is the implementation's rule
for that mode, and a mode without one has none; the modes
`GET /<actor>/<key>` names an actor in are among them, at their depth;
reading it wakes, makes and changes no actor, the same on every
provider.

`GET /<actor>?permissions` serves the type's static graph behind the
same gate: `{"actor", "functions", "calls", "creates", "core"}`,
`Actor.permissions` of the implementation the router's provider hosts,
as it is (decision 1181). `functions` are the functions it may call,
`calls` the actor types whose methods it may call, `creates` the
actor types it may create, `core` Shem's own capabilities it uses
(`shem.sleep`). Each list is sorted, with each name once, from every
place a request is declared: the actor's `calls`, a method machine's,
its modes at every depth. Which actor of a type a call reaches is
chosen at run time, so no key is listed. The query's other parameters
are not read (beside `methods` or `modes`, the route is theirs); an
unknown type is 404, a provider that does not host the type 501, and
no actor is woken:

```sh
$ curl -s 'http://127.0.0.1:8787/order?permissions'
{"actor":"order","functions":["card"],"calls":["payment"],"creates":["shipment"],"core":["shem.sleep"]}
```

Laws: the body is `{actor, ...Actor.permissions(impl)}` for the hosted
implementation; each name is there once, sorted, however often it is
requested; reading it changes nothing, the same on every provider.

`GET /<actor>/<key>` shows one actor (`shem inspect`, below), read
from where its provider keeps it, behind the same gate: `{"actor",
"key", "turn", "readable", "reason"?, "state", "mode", "calls",
"serving", "timers", "outbox"}`, with `Cache-Control: no-store`. `state`
is the root's state as its Schema encodes it (`null` for none); `mode`
the mode it is in, `{"name", "state", "mode"}` (`state` `null` for a
mode that is a call, `mode` the one active within a `Mode.make` with
modes of its own); `calls` the requests it made that have not ended,
`{"slot", "key", "target", "handle"}` (a mode that is a call: its name
and `""`; a sleep is a timer, not a call); `serving` the invocations it
serves, `{"handle", "method", "caller"}` (an actor's id, `fn/<name>`,
or `external`); `timers` its scheduled wires, `{"at", "wire",
"method"?}` (`at` in ISO 8601, `method` for a call triggered at a
time); `outbox` the sends its provider stores and has not delivered,
`{"to", "wire"}`. A snapshot the code now running cannot read (ticket
13) is shown all the same: `readable` `false`, the stored tree as
`state`, and `reason`. A key its constructor refuses is 400, an unknown
type 404, and a key never created 404 `{"error":"no actor \"<actor>\"
with key \"<key>\""}`; inspecting creates nothing (an `arg:` key never
called stays 404) and changes nothing. Each provider reads its own
store: memory its hosts; SQLite the row and its timers; Cluster the
shared store, so any runner answers (its timers only those still in the
actor's stored outbox: a timer handed to Cluster's own message storage
is not listed); Cloudflare the object's storage (snapshot, alarm's
timers, stored sends, waking it); Golem the agent's own `inspect`
method, asked only once Golem's metadata says the agent is there, so no
agent is made for a key never created (each inspect is an invocation,
an entry in its oplog).

A loop harness's document also has `spend` (ticket 513, decision
1182): `{"unit": "steps", "limit", "prompts": [{"handle", "steps"}]}`,
`limit` its `maxSteps` and each prompt it is running, by the handle
`serving` lists, with the model steps it has taken (the step under way
counted). No other actor has the key, nor does an unreadable snapshot.
Steps are what a harness limits by itself; a `Budget` is a service of
the process, shared by every prompt that reaches it, so no harness's
spend is read from it and none is shown. Each provider reads it from the
snapshot as it reads the rest, in the same code, so it answers the same
on all of them (decision 391).

`GET /?calls` lists the calls the provider keeps for later (`shem
calls`, below), behind the same gate: submitted calls (receipts, running
or ended), triggered calls not yet applied, and calls at a time not yet
run, `{"calls": [...], "next"}` with `Cache-Control: no-store`. Each
call is `{"kind", "target", "handle", "status"}`: `kind` `submitted`,
`triggered`, `timed`, `open` or `unread`; `target` `{"actor", "key",
"method"}` or `{"fn"}`; `status` `running`, `pending`, or `ended` with `end`, its
tag (`result`, `error`, `interrupted`, `defect`; not its value); `at`, a
timed call's due time; `receipt`, a submitted call's, as `submit` gave
it; `idempotencyKey`, `submitted` and `ended` (ISO 8601). The root
carries it because no actor's name is empty. Its query: `actor` (calls
to actors of that type), `actor` and `key` (to that actor, adding the
invocations it serves now as `open`), or `fn` (that function's);
`state` (`pending`, the default: not yet ended; `ended`, receipts only;
`all`); `kind` (repeatable); `idempotency-key`; and `limit` and `after`
as for actors. On Golem, a queued call whose envelope names a protocol
this Shem does not read is listed as `unread`: `target` `{"agent",
"actor", "key"}`, its handle Golem's idempotency key, and `unread` its
reason (`protocol 4, unread`), never left out. So is one whose body
Golem left out for its size: `unread` `body not recorded by Golem
(<bytes> bytes) (G59: its start can't be matched)`, its handle the oplog
index it was queued at, listed while Golem's count of the agent's
pending invocations leaves room for it. A queued wake-up of Shem's own
(a control wire) is no call and is not listed. An actor's timed calls
are listed one actor at a time (`actor` and `key`), on every provider:
an actor's timers are kept with it, so a wider listing would wake
every actor to read them, and an
inspection does not. A wider listing leaves them out and says so in
`actorTimers` (`"an actor's timed calls are listed one actor at a time:
give actor and key"`), present where it could have held one (not for a
function, nor `state=ended`, nor kinds without `timed`). Timed calls come
first by due time, then the rest by handle, so paging repeats and skips nothing
kept throughout. A query it
cannot read is 400 (`state=ended` with a kind that is never ended, `fn`
with `key`, `kind=open` without a key, a key that does not decode), an
unknown actor or function 404. A triggered or timed call leaves the
listing once applied; a submitted one stays, ended, for as long as it
can be attached. Listing runs, applies and removes nothing. Each
provider reads what it keeps: memory and SQLite their client records
(which now store each receipt's idempotency key and its submission and
end times, in the write they already made), triggered requests and
timers; Cluster its receipts' records in the shared store (the key
stored with them) and, natively, the unprocessed requests of Effect
Cluster's message storage (`cluster_messages`, their submission time
their snowflake id's), so any runner answers; Cloudflare one actor's
object with no API, anything wider every object the account REST API
lists (else 501); Golem its receipts and its functions' timed calls,
which are agents, through Golem's REST API (`workers/find`, with
`cleanup`; else 501; past 10,000 agents 501 unsupported, `instead`
`golem agent list`), and one actor's timed calls from its agent.

`GET /?events` follows the calls as they are delivered (`shem events`,
below), behind the same gate: an NDJSON body, `Cache-Control:
no-store`, one line per wire delivered after the request, `{"at",
"actor", "key", "wire", "method"?, "handle"?, "end"?}`: `wire` `init`,
`invoke` (with its `method`), `call`, `element` or `end` (with `end`,
its tag: `result`, `error`, `interrupted`, `defect`); values stay out.
`init` marks a new actor: each creation puts exactly one, before the
actor's first turn, whoever creates it (an actor's request, Effect
code's `Actor.create`, `POST /<actor>`, `shem create`; ticket 404). An
argument actor (`arg:...`) is not created: its first line is the first
wire delivered to it. Elements and ends answered to a caller that is
no actor (an HTTP or in-process client) are reported under the actor
that serves the call (in `ShemProvider.events`, marked `toCaller:
true`).
`actor` scopes to a type, `actor` and `key` to one
actor; a query it cannot read is 400 (`fn`, a key without its actor, a
key that does not decode), an unknown actor 404. It is
`ShemProvider.events`, so memory and SQLite stream it; the rest answer
501 with what to use instead: a Cloudflare Worker's objects write every
event to their log as a line `shem-event {...}`, which `shem events
--wrangler <worker>` reads back (through `wrangler tail --format json`,
which may sample under load); a Golem actor's agent's oplog records each
wire delivered to it, which `shem events <actor> <key> --golem` follows
(through `golem agent oplog` on that actor's agent, from when the
follow begins, so never a creation, whose key is new: ticket 265; no
log line is written per call, decision 502); Effect Cluster has no
stream of its events yet (ticket 262).

An idle `?events` sends a blank line once it has sent nothing for 15 s
(`EVENTS_KEEPALIVE`; ticket 561, decision 1186, provisional). Whatever
sits between the server and its reader may cut a connection that stays
silent: a proxy or load balancer often at 60 s, Node's `fetch` at
300 s. The clock restarts with every line sent, and events that a
scoped follow leaves out do not count. Every reader skips the blank
line: `shem events`, the MCP server's `events` and the console. Only
`?events` needs one, since every call's answer ends within
`ATTACH_BOUND`.

`GET /<actor>/<key>/history` is one actor's turns (`shem history`,
below), behind the same gate, where the provider keeps a log of them.
Golem's router reads the actor's agent's oplog through Golem's host
oplog API (once its metadata says the agent exists: a key never created
is 404 and makes no agent; 501 without `cleanup`) and answers 200,
no-store, `{"actor", "key", "turns", "next", "starts"}`, a page by
`limit` and `after` (a turn). The rest keep none (memory, SQLite and
Cloudflare the latest snapshot; Cluster an actor's inputs until its
collector deletes them, an hour, and no states), so after 404 an
unknown actor and 400 a bad key each answers 501, `Cache-Control:
no-store`, `{"error", "unsupported": "history", "instead": "shem
inspect"}`.

`Http.openApi(definitions, options?)` describes these routes as an
OpenAPI 3.1 document, for client generators, API tools and agents: each
actor's create, each method's call, submit and attach, each function's
call; the bodies' JSON Schemas (the JSON side, as `shem list --json`
prints them, with their annotations; a Schema's definitions under
`components.schemas`); NDJSON for a call that streams or receives (its
schema is one line's, `{element}`, `{result}`, `{error}`,
`{interrupted}` or `{defect}`; for a body, `{argument}` then
`{element}`); the `Idempotency-Key`, `Prefer` and `Trigger-At` headers
(the last two only where a call neither streams nor receives); and each
status with its body: 200 or 202, 400 with `issues`, 404, 409, 422
only where an error is declared (a stream's error is a line), and 500.
Operation ids are dotted (`counter.add`, `counter.add.submit`,
`counter.add.attach`, `fn.greet`), with one tag per actor and
`functions`; examples are `shem describe`'s. `options` are `title` and
`version` (`info`; else `shem application` and `0.0.0`) and `servers`,
base URLs. The same definitions give the same document, so it can be
committed and diffed. Every provider's router answers the same routes,
so one document serves them all. No router serves it (an application's
API is not listed to anonymous callers): serve it yourself, behind your
verifier:

```ts
const doc = JSON.stringify(
  Http.openApi([Counter, Greet], { title: "counter", version: "1.0.0" }))
const openapi = Http.verified(partnerToken)(async () => new Response(doc,
  { headers: { "content-type": "application/json" } }))
const docs = Http.mounted("/openapi.json")(openapi)
```

The document says nothing of `Http.verified` (the definitions do not
know of it), nor of what only one provider adds: the Cloudflare
Worker's own `POST /call`, and its 503 with `Retry-After` while its
functions' Layer builds.

## The command line

The `shem` command calls an application's actors and functions from a
shell. Each command is one route of `Http.handler`: the target is
spelled as the route's path, stdout is the answer's body, and the exit
code follows its status, in process or against a deployment (`--url`).
The application module default-exports `Cli.app`, actor and function
definitions and the Layer that runs them, in one of two forms: without
its provider, `Cli.app(definitions, implementations)`, a Layer that
provides each actor type and each function and requires `ShemProvider`
and nothing else, so the command chooses the provider (`--provider`,
below); or with it, `Cli.app(definitions, layer)`, the Layer providing
the provider too. In both a missing implementation does not compile
(`Cli.Implements<D>` names what the first must provide):

```ts
// app.ts
import * as Cli from "shem/cli"
const implementations = Layer.mergeAll(ShemProvider.host(counter, ticker), greet)
export default Cli.app([Counter, Ticker, Greet], implementations)
```

```sh
shem call counter '{"start":0}' add by:=2      # 2
shem call ticker null count to:=2              # {"element":1}
                                               # {"element":2}
                                               # {"result":"done"}
shem call fn/greet name=Ada                    # "Hello, Ada!"
shem create counter start:=5                   # {"key":"create:..."}
shem trigger counter '{"start":0}' next --at 2026-12-24T09:00:00Z > t.json
shem timers cancel @t.json --yes               # {"cancelled":true}
shem submit counter '{"start":0}' next | shem attach @-
shem cancel @r.json --yes                      # {"cancelled":true,"end":{"interrupted":true}}
shem list counter --json
shem methods counter --url http://127.0.0.1:8787  # as served, with Schemas
shem describe counter add                      # in full, with examples
shem schema --openapi > openapi.json           # the HTTP surface, OpenAPI 3.1
shem doctor                                    # what is wrong, and a fix
shem mcp --allow-writes                        # MCP on stdio, for coding agents
source <(shem completion bash)                 # Tab completion
shem try counter add --count 50                # generated arguments, by shape
shem init hello                                # a new application in hello/
shem check -- call counter '{"start":0}' add by:=2
                                               # agree: memory, sqlite (exit 0)
                                               # 2
shem deploy cloudflare --yes                   # a Worker; prints its URL
shem calls --state all                         # what is kept: receipts, timed calls
shem events counter --for 10s                  # each call as it is delivered
shem history counter '{"start":0}' --golem     # its turns, from Golem's oplog
shem console --web                             # the console in a browser
shem deploy golem -L --yes                     # a Golem component; its URL
shem deployments cloudflare                    # its deployments, newest first
shem rollback cloudflare --yes                 # the one before made current
shem output-schema submit                      # the Schemas of submit's lines
shem skill --path                              # the skill for coding agents' folder
```

- **Commands.** `call <target> [argument]`, `trigger <target>
  [argument] [--at <time>]` (`Prefer: respond-async`, and `Trigger-At`
  for `--at`, RFC 3339 only; prints `null`, or with `--at` the timer's
  reference), `timers cancel <timer> [--yes] [--dry-run]` (drops a
  timed trigger before it fires, below), `submit <actor> <key>
  <method> [argument]` (prints the receipt), `attach <receipt>` (a JSON
  word, `@file` or `@-`; prints as `call` does), `cancel <receipt>
  [--yes] [--dry-run]` (interrupts a submitted call, below), `create <actor>
  [argument]` (prints `{"key": "create:..."}`), `actors <actor>` (an
  actor type's live actors, below), `methods <actor>` (its methods and
  their Schemas, below), `inspect <actor> <key>` (one
  actor, below), `calls` (the calls kept for later, below), `events` (calls as
  they are delivered, below), `history <actor> <key>` (one actor's
  turns, where kept, below), `console [--web]` (the same for a person,
  below), `list [actor]`,
  `describe <target> [method]`, `try <target>` (below), `check --
  <command...>` (one command on several providers, below), `schema
  --openapi`, `targets [--json]`
  (the named targets, below), `serve` (the application on a port,
  below), `dev` (`serve` that reloads on change, below), `restart`
  (the application behind them stopped and started again, below),
  `deploy cloudflare` (a Worker, its URL printed, below), `deploy golem`
  (a Golem component, the router's URL printed, below),
  `deployments cloudflare` and `rollback cloudflare [to]` (its
  deployments, and an earlier one made current, below), `init` (a
  new application, below), `doctor`,
  `mcp` (MCP for coding agents, below),
  `completion <shell>`, `output-schema [command]` (the JSON Schemas
  of every line `shem` writes, below) and `skill [--path]` (the skill
  for coding agents, below). `-h`,
  `--help`, `<command> --help` and `help [command]` print the usage on
  stdout (exit 0); `--version` prints Shem's version; `shem` alone
  prints the usage on stderr, and a mistake one line and where the
  usage is (exit 2). A streaming target cannot be triggered (refused
  with the module; over `--url` without it, stopped), and only an
  actor's method can be submitted. A receipt with no record (never
  submitted, or deleted after its retention) fails with
  `ReceiptNotFound` (exit 2), as over HTTP (404).
- **Targets.** `<actor> <key> <method>`, or `fn/<name>` for a function
  (no actor name holds a `/`).
- **Keys.** JSON is the constructor's argument (`'{"start":0}'`,
  `'"alice"'`), `null` a singleton, and a key as Shem prints it
  (`arg:...`, `create:...`) passes as it is. Any other word is refused,
  a bare word shown quoted (`'"alice"'`).
- **Arguments.** One form, or none: a JSON word (`'{"by":2}'`, `-1`: a
  negative number is never a flag; a word that starts with `-` and is no
  JSON number, `-Infinity`, is read as flags and refused naming the whole
  word), `@file`, `@-` (stdin), or httpie's
  pairs, `name=text` (a string) and `name:=json` (raw JSON), flat. Two
  forms, a name given twice or an empty name is a mistake; a field the
  Schema does not name is dropped as it decodes. `--` ends the flags.
- **The module.** `--app <module>`, else `$SHEM_APP`, else
  `"shem": {"app": "./dist/app.js"}` in the nearest `package.json`
  (resolved against its folder). A `.ts` module loads under Node's type
  stripping when its relative imports name `.ts` files (Node does not
  rewrite a `.js` specifier) and its syntax is erasable.
- **Output.** stdout is the answer's JSON, indented on a terminal and
  compact in a pipe; a void result prints `null`. A stream prints one
  compact line per element, `{"element": ...}`, then `{"result": ...}`.
  An error, interruption or defect (a stream's last line too) goes to
  stderr as one line of JSON, with `shem`'s own messages (`shem: ...`),
  among them what the application and its provider log (a handler's
  defect, an `Effect.log`: `shem: <level>: <message>`, one line each,
  `kind` `note` with `--json`), never on stdout. A reader that stops
  early (`| head`) is not an error.
- **Errors.** Every Shem router names what is wrong (`no actor "x"`,
  `counter has no method "x"`, `no function "x"`) and sends `issues`
  (Standard Schema's `{ message, path }`) beside `error` for an argument
  or key that does not decode (`Expected number, got "x"` at `["by"]`).
  With the module loaded, `shem` adds a line saying what exists, and the
  closest name to a typo (`shem: counter has: next, add; did you mean
  next?`); a 404's `unavailable` (for `Http.provider`) is not printed.
- **`--json` and `output-schema`.** `--json`, a flag every command
  takes, prints a command's document as JSON (`list`, `describe`,
  `try`, `check`, `targets`, `serve`, `dev`, `init`, `doctor`,
  `deploy cloudflare`, `deploy golem`, `--version` as `{"version"}`)
  and turns each of
  Shem's own stderr lines into one JSON line, `{"shem": <the same
  text>, "kind": ...}`, the kind one of `mistake` (exit 2), `hint`,
  `note`, `step`, `cut-off`, `unreachable`, `not-started`,
  `not-shem` (exit 3), `unsupported` (exit 5), `failed`,
  `unexpected` and `warning` (a warning of Node's own, its `name`
  and `code` beside the text: with `--json` every stderr line has a
  shape, ticket 289); stdout, the wire's bodies and the exit codes do not
  change. `shem output-schema` prints one JSON Schema 2020-12 document
  of every command's stdout and stderr lines (the shapes shared under
  `$defs`: `Receipt`, `End`, `Error`, `Issue`, `Unavailable`,
  `Unsupported`, `Message`, ...); `output-schema <command>` one
  command's entry (`deploy cloudflare` by its words), `--list` the
  commands (`--json`: an array); an unknown command is exit 2. It reads
  no module and calls nothing. The Schemas are Effect Schemas in
  `cli/outputs.ts` (`Cli.outputSchema()`); every command in the tree
  has an entry (a command without one does not compile), and the tests
  check every line each command writes against its entry, so a command
  added later documents its output with it.

  ```sh
  shem call counter '{"start":0}' nxt --json
  # {"error":"counter has no method \"nxt\""}
  # {"shem":"counter has: next, add, fail, reset, feed; did you mean next?","kind":"hint"}
  ```

- **`list`** prints each actor with its key's type and each function
  with its signature, an actor's methods, or one function (`fn/<name>`):
  `add { by: number } -> number`, with `emits`, `receives` and `error`;
  `--json` gives each
  Schema as its JSON Schema. It reads the module, so it needs one.
- **`describe <actor> [method]`, `describe fn/<name>`** shows one target
  in full: its signature, description and JSON `meta`, whether it can be
  triggered, streams or receives, each part as `list` writes it with its
  Schema's title, description, examples and default, an example key and
  argument, and the `shem call`, `shem trigger` (`shem create` for an
  actor) and `curl` lines that call it (`$SHEM_URL`, or `--url`'s base;
  a receiving method's `curl` sends NDJSON through `printf`). An example
  is the Schema's first `examples` annotation that encodes, else the
  smallest value Effect's arbitrary generates from a fixed seed, shown
  only if it decodes; it satisfies the Schema, not the implementation.
  None made (no generator, filters rejecting every value): `<argument>`
  and why. `--json` gives one document, the Schemas as `list --json`'s
  and `commands` as the text's lines. It reads the module only: the
  Layer is never built and nothing is sent.
- **`schema --openapi`** prints the application's HTTP surface as an
  OpenAPI 3.1 document, `Http.openApi`'s (see Events and HTTP): `info`
  from the `package.json` nearest the module (its `name` and `version`)
  and Shem's version as `x-shem-version`; `servers` from `--url` (or
  `$SHEM_URL`), else none. Indented on a terminal, compact in a pipe;
  the same definitions print the same bytes, so CI can check a committed
  copy (`shem schema --openapi | diff - openapi.json`). The format flag
  is required (`--openapi`, the one format: Shem's own JSON Schemas are
  `list --json`); it reads the module only, and takes no `-H`.
- **`try fn/<name>`, `try <actor> [<key>] <method>`** calls one target
  `--count` times (default 100), one call at a time, with arguments
  generated from its Schemas by Effect's arbitrary from `--seed` (a
  fresh one when absent, always printed; the same seed gives the same
  arguments in the same order). It first covers each shape class of the
  argument's type, to a bounded depth: each union member and literal,
  `true` and `false`, an empty and a non-empty string, an empty and a
  one-element array or record, an optional field or element absent and
  present, and the bounds a filter declares (`minimum 1`, `length 3`);
  a value of a class no generated value has is made by changing one at
  that place. Then random values until `--count`; with fewer calls than
  classes, the classes not reached are named on stderr. `<actor>
  <method>` creates a fresh actor per case (`POST /<actor>`), its
  constructor's argument generated too; `<actor> <key> <method>` calls
  the one actor in order, its state carried. stdout is the report: a
  line per class (a case counts under every class its argument has) with
  its calls and counts by outcome (result, typed error grouped by value,
  interruption, defect, refused, timed out, a stream stopped at
  `--max-elements`, default 100), then each finding: a defect, an
  interruption try did not ask for, a 400 to a generated argument
  (refused) or a call past `--timeout` (default `10s`), with its case,
  seed, shape, argument (and key) and the `shem call` line that repeats
  it (a fresh actor's as the actor its key makes, `arg:`); `--json`
  gives one object (`target`, `seed`, `count`, `classes`, `findings`).
  try interrupts none of its calls, so an
  interruption is a crash (a crashed implementation ends its call
  interrupted, on every provider; so does a result, error or element
  its Schema refuses to encode, a crash of the call, reported as one,
  on every path, a table of calls by key's included) or a provider
  stop: its finding reads
  `interrupted, not by try (a crash or a provider stop; see the host's
  log)`, the same on every provider. A defect finding is the server's
  own 500 without `unavailable`, its own failure; in process (memory,
  SQLite) the host's log is
  try's stderr, where the crash is a `shem:` line. An `Unavailable` (a
  503, or a 500 or a stream's last line carrying `unavailable`) is the
  provider's state, never a finding, whether its call ran or not: each
  is listed apart (`N calls unavailable (not exercised)`, then
  `unavailable: case 3 (seed 1), true: fn/slow Exhausted (ran: false)`;
  in `--json`, `unavailable`, each with its case, shape, input, `kind`,
  `name`, `reason`, `ran` and `via`). Exit 1 if any finding, else 0;
  6 when every call was unavailable (nothing exercised). On
  memory in process it asks nothing; with `--url`, `--target` or a persistent
  store it asks on a terminal (`[y/N]`) and needs `--yes` off one, and
  says on stderr how many fresh actors it left. It needs the module
  (the Schemas), and refuses a receiving target and a Schema with
  nothing to generate from (a `Schema.declare` without an arbitrary)
  (exit 2); an application that stops answering part way exits 3 with
  the partial report, 401 or 403 exits 4.
- **`check [--providers <list>] -- <command...>`** runs one `shem`
  command (everything after `--`, without `shem`) on each of several
  providers, each a fresh instance (a new store, a new Miniflare, in a
  folder of its own under the system's temporary folder), concurrently,
  and says whether they agree: the same stdout, stderr and exit code.
  `--providers` takes `memory`, `sqlite`, `cloudflare-local` and
  `golem-local`, comma-separated, or `all` (memory, sqlite and each
  provider whose package is installed beside the module and whose
  checks pass, the others left out with a note); default
  `memory,sqlite`. The command runs as `shem --provider <name>` would
  run it, stdout a pipe (compact JSON). Before comparing, the values
  that differ by nature become numbered placeholders, consistently
  within a run: keys made by `create` (`create:#1`), receipt handles
  (`handle:#1`), timer ids (`timer:#1`) and the times a timer reference
  prints, and a cut-off call's `--idempotency-key` (`key:#1`); so a run
  that prints one key twice differs from one that prints two. Nothing
  else is: an error's words and JSON, the order of stream elements and
  the exit code must agree. `shem: note:` lines are shown on stderr
  (named by provider) and not compared, nor is a crash's log line, a
  function's or an actor handler's (`shem: error: <what crashed>: a
  defect; its call ends interrupted: ...`), which only a host in process
  prints (decision 636); every other stderr line is. stdout is the verdict:
  `agree: memory, sqlite (exit 0)` and the common output, or `differ:`
  and the parts that differ, the providers grouped by identical output
  with each group's exit code, and a line diff of each differing part
  against the first group's; `--json` gives one object (`command`,
  `agree`, `differ`, `runs` with each provider's `exit`, `stdout`,
  `stderr` and `ms`, `groups`, and `failed`, the providers that did not
  start). Exit 0 when they agree, whatever the command's own exit code;
  1 when they differ; 2 a usage mistake (nothing after `--`, an unknown
  provider, a module that includes its provider, `--url`, `--target`,
  `--provider`, `-H` or `--app` in the command, a command that does not
  run a call against an application: `check`, `serve`, `dev`,
  `deploy`, `rollback`, `restart`, `mcp`, `completion`, `help`,
  `doctor`, `targets`, `init`, `--version`; or one that reads only the module:
  `list`, `describe`, `schema`); 3 when a provider could not start (its
  tool or package missing, a timeout: `--timeout`, default `60s`, `5m`
  for golem-local), named on stderr, the others still reported on
  stdout. `--keep` leaves each store and prints where (memory keeps
  nothing); without it nothing is left behind. `check -- try <target>
  --json` compares the findings of the same generated calls (`try`
  asks nothing there: the store is check's own): given no `--seed`,
  check picks one and gives it to every provider, says it in a note
  (`note: try's seed <n>, the same on every provider`), and its
  `--json` verdict's `command` carries `--seed <n>`; a `--seed` given
  is used as it is. A difference
  that is a documented limit (Durability) is reported all the same.
  Limits: one command per instance, so `create` then `call` the key, or
  `submit` then `attach`, cannot be compared yet (the receipt names an
  instance gone); golem-local starts a throwaway Golem server for each
  run unless `--golem-server` names one (default timeout 5 minutes).
- **`--url <base>`** (default `$SHEM_URL`) calls a deployment, printing
  and exiting as in process; the module is optional and its Layer never
  built; it must be `http://` or `https://`. `-H 'Name: value'`
  (repeatable; a name twice sends both values) sends a header, with
  `User-Agent: shem/<version>`; a signature over the body comes from
  `Cli.app(definitions, layer, { headers })`, `Http.provider`'s
  `headers` (`Http.signHmacSha256`), sent first. A `--url` command
  waits as long as its own bounds say (`--for`, `--limit`, the call's
  end, Ctrl-C). A slow answer or a quiet `shem events` is not cut at
  Node `fetch`'s 300 s, nor Bun's (tickets 562 and 581,
  `longFetch`), and a connection the server closes is still lost
  (exit 3).
- **Named targets.** `--target <name>` (default `$SHEM_TARGET`; no
  default target otherwise) on every command takes a deployment's
  `url`, `headers` and `app` from `shem.json`'s `"targets"`, or from
  `"shem": {"targets"}` in a package.json, found walking up from the
  working folder (the nearer wins; both in one folder is a mistake).
  A target has `url` (`http://` or `https://`), `headers`, `provider`
  (with a `url`, the platform it runs on: `cloudflare`, `golem`,
  `cluster`, `http`) and `app` (resolved against the file's folder).
  `${NAME}` in `url`, a header's value or `app` reads the environment
  variable when the target is used (`$${` is a literal `${`; an unset
  variable is a mistake, nothing sent). A literal credential (a header
  such as `Authorization` without `${...}`, a password in the `url`) is
  warned about on stderr each time; a URL's user and password are sent
  as Basic authorization. Flags over the target over the environment:
  `--url` over its `url` over `$SHEM_URL`, `--app` over its `app` over
  `$SHEM_APP`, and a `-H` replaces its header of that name. An unknown
  target (with the closest name), an unknown key (with the closest
  key), a target with neither `url` nor `provider` and a file that does
  not parse are mistakes. A target without a `url` runs in process
  on its `provider` (`memory`, `sqlite[:file]` resolved against its
  file, `cloudflare-local`, `golem-local`); `--provider` replaces it,
  and a target with a `url` plus `--provider` is a mistake.
  `shem targets [--json]` lists each target's name, `url`, `provider`,
  header names (never values) and file.
- **Idempotency.** Each call carries a key, fresh unless
  `--idempotency-key` (or `-H 'Idempotency-Key: ...'`, not both) gives
  it. A key given is the call's: an actor's method called again with it
  within the callee's window is the same call, which runs once and
  whose end the retry hears ([Idempotency keys](#idempotency-keys)); a
  fresh key is a new call. A call cut off (a signal, a connection lost
  after sending) prints its key on stderr, so a retry with it hears the
  first call's end rather than run it again.
- **`--provider`** chooses where a module without its provider runs: `memory`
  (this process; nothing outlives the command, said on stderr), `sqlite`
  (`ShemProvider.persistent` over `.shem/store.db` beside the package.json
  naming the module, else in the working folder), `sqlite:<file>`,
  `cloudflare-local` (the module bundled as a Worker with `shem-cloudflare`'s
  `hostApp` and run on Miniflare, storage in `.shem/cloudflare/`, its Durable
  Objects SQLite-backed as a deploy's are; a store an earlier, key-value-backed
  cloudflare-local wrote is refused, exit 2, saying to move it aside; a Node
  module a Worker lacks stops the bundle, exit 3 naming the import; the
  runtime's diagnostics, workerd's warnings, go to
  `.shem/cloudflare-runtime.log`, and its other stderr lines arrive as note
  lines, `shem: workerd: ...`; the Worker's inspection routes are open to a
  command in process and, under `serve`, follow `serve`'s rule, below),
  `golem-local` (the module generated as a Golem component, as `shem deploy
  golem` generates it, into `.shem/local/golem/`, standalone, the app
  `<name>-local`, deployed with Shem's Golem deploy to a local server, requests
  sent to its router: `--golem-server <url>` reuses a running one, which keeps
  its agents, its HTTP API on 9006 or `$SHEM_GOLEM_HTTP`'s port; without it a
  throwaway server is started and stopped for the command, said in a note; the
  build is deployed only when the server's current deployment is another one:
  each build's hash is its deployment's version label, `shem-local-<hex>`, and
  a command whose label the server already runs deploys nothing, said in a
  note; the `golem` CLI, the server, its start and the deploy each exit 3 when
  they fail).
  The choice: the flag, else an in-process target's `provider`, else
  `$SHEM_PROVIDER`, else package.json's `"shem": {"provider"}`, else `memory`
  (`sqlite` for `serve`). A module with its provider refuses `--provider` (exit
  2) and ignores the two defaults with a note; `--provider` with `--url` (or a
  `url` target), an unknown name (the names listed), `sqlite:` without a file
  and `cluster` (run shem-cluster's runners, then `--url`) are mistakes. A
  provider that cannot start (Miniflare or `golem` missing, a bundle that fails,
  a `--golem-server` that does not answer) is exit 3. The module's form is found
  when it starts: its Layer is built with a stand-in provider, and one that
  reads it leaves its provider out, unless built again with none it yields its
  own (a provider merged beside implementations that read one optionally). `try`
  runs on it too; `list`, `describe` and `schema` read definitions only.
  Providers are found as their packages' launchers, `shem-cloudflare/local` and
  `shem-golem/local` (`Cli.LocalProvider`), resolved from the module's folder.
- **Memory.** In process, the application lives as long as the command:
  on `ShemProvider.memory`, what `create`, `submit` and `trigger` leave
  ends with it (`shem` notes so on stderr, pointing at `--provider
  sqlite` and `serve`), and on
  a persistent store a timer (`trigger --at`) fires only while some
  process runs the application.
- **`serve`** runs the module's `Http.handler` on a port until it is
  stopped, so every other command reaches it with `--url` and what they
  leave, and timers, live while it runs (on a store, across its
  restarts; work due while none ran fires at the next start). `--port`
  (default 8787; 0 picks a free one), `--host` (default `127.0.0.1`),
  `--ports-file <file>` (written atomically once listening, removed on
  a stop: `{"url", "port", "host", "provider", "store", "app", "pid"}`),
  `--json` (that object as the one line on stdout). stderr gets one
  line, `shem: serving ./dist/app.js at http://127.0.0.1:8787 on
  sqlite .shem/store.db (Ctrl-C stops)`. A module without its provider
  is served on SQLite (`.shem/store.db` beside the package.json naming
  it), or `--store <file>`, `--memory` (said on start; `store` null) or
  `--provider`; `serve` holds the store while it runs, so a second
  `serve` over it exits 3 and an in-process command over it exits 2,
  each naming the URL and pid (a holder killed is taken over). A module
  with its provider is served on its own Layer's (`store` is `null`: the
  Layer chooses it), and the store flags and `--provider` are refused
  for it (exit 2). It verifies no request: bound to
  loopback, it answers only requests whose `Host` is `localhost`,
  `127.0.0.1` or `[::1]` (403 otherwise, against DNS rebinding; no flag
  turns this off), and another host (`0.0.0.0`) is warned of on stderr.
  SIGINT, SIGTERM or SIGHUP (its terminal closed) closes the listener,
  cuts open exchanges (a client exits 3 with its key) without
  interrupting their calls, and closes the provider's scope, leaving
  pending work in the store; exit 0 (a second signal: 130). It does not
  watch its parent: under `nohup` or a process manager it outlives the
  shell that started it (only a `serve` that `dev` started ends with
  `dev`). A module is served in a process of its own behind the one
  that holds the port (as `dev` serves each version), so `restart` can
  stop or kill it and start it again; an application given to `Cli.run`
  runs in `serve`'s own process and is not restarted. A port in use,
  or a Layer that fails, is exit 3;
  `--url`, `--target`, `-H` or an unknown flag, exit 2 (`$SHEM_URL`
  and `$SHEM_TARGET` are left alone). For memory, SQLite and
  Cluster there is no platform to deploy to: `shem serve --host 0.0.0.0`
  in a container is a SQLite application's deployment, with no request
  verified (Cluster runners serve HTTP themselves). The inspection
  routes are open bound to loopback, off with `--no-inspect` (403), and
  beyond loopback answer only through the module's verifier,
  `Cli.app(definitions, layer, { inspection: Http.bearer({ token }) })`
  (403 without one, 401 for what it refuses; `--inspect` is no flag).
  A reverse proxy in front of a loopback `serve` exposes them as it
  exposes calls: give it `--no-inspect`.
- **`actors <actor> [--limit n] [--after cursor] [--json]`** lists the
  live actors of a type (created, or brought to life by a call to an
  `arg:` key) from `GET /<actor>`: each key on its own line, in key
  order, as Shem prints keys (ready for `call`); with more than
  `--limit` (1 to 1000, default 100) a stderr line `shem: more: --after
  <cursor>`; `--json` the route's document. It creates and changes
  nothing; a type with none prints nothing (exit 0). `fn/<name>`, an
  unknown type with the module loaded (with what the application has),
  a `--limit` out of range or a cursor that is no key is exit 2; in
  process on memory it prints nothing and a note pointing at `serve`.
  Over `--url` it sends `-H` (or a target's headers): 401 or 403 exit 4,
  501 or a Shem 405 (a deployment from before these routes) exit 5.
- **`methods <actor> [--json]`** lists an actor type's methods from
  `GET /<actor>?methods`, as the running application serves them: a
  line per method, its name and signature (`add { by: number } ->
  number`, a result taking none read as `null`, then `emits`,
  `receives` and `error` where declared); `--json` the route's body.
  It wakes and changes nothing, on every provider alike. `fn/<name>`
  (a function's signature is `list fn/<name>`'s), no actor, or an
  unknown type (with the module loaded, with what the application has;
  over `--url`, the 404) is exit 2. Over `--url` it sends `-H` (or a
  target's headers): 401 or 403 exit 4; a Shem from before the method
  list (whose `GET /<actor>?methods` is the listing) or a Shem 405 exit
  5.

  ```sh
  $ shem methods counter --url http://127.0.0.1:8787
  next -> number
  add { by: number } -> number
  ```

- **`modes <actor> [--json]`** lists the modes of the implementation
  a running application hosts for an actor type, from `GET
  /<actor>?modes`: a line per mode, its name, its kind (`data`, `call`
  and what it calls, `payment.charge` or `fn/card`, or `machine`), and
  `-> <next>` (or `-> {Tag: mode, ...}`) where a `next` rule states
  one, a machine's modes indented under it; `--json` the route's body.
  A type without modes prints none and a note on stderr. `fn/<name>`,
  no actor, or an unknown type is exit 2, as for `methods`. Over
  `--url`: 401 or 403 exit 4; a Shem from before the route (its
  listing's answer) or a 501 exit 5.

  ```sh
  $ shem modes order --url http://127.0.0.1:8787
  cart data
  paying call payment.charge -> {Paid: paid, Declined: cart}
  review machine -> paid
    waiting data
    checking call fn/card -> waiting
  paid data
  ```

- **`inspect <actor> <key> [--json | --state]`** shows one actor from
  `GET /<actor>/<key>`: its id and turn, then a line or more each for
  its state (as its Schema encodes it), mode (`counting 21`, a nested
  one after `>`), open calls (`slot key -> target  handle`), the
  invocations it serves (`method from caller  handle`), timers and
  outbox, `none` for an empty part, and for a loop harness its spend
  (`3 of 16 steps  <handle>` per running prompt, or `no prompt running,
  16 steps each`); an unreadable snapshot first says so, with the
  reason. `--json` prints the route's document, `--state`
  only the state's JSON (for `jq`); both together are exit 2. The key is
  given as `call` takes it (`'{"start":0}'`, `create:...`, `null` for a
  singleton). It creates and changes nothing; a key never created is
  exit 2 (404) with a hint; `fn/<name>` (functions have no instances)
  and an unknown type with the module loaded are exit 2. In process on
  memory a note points at `serve` (its own run has no actors: 404); on SQLite,
  starting the application resumes pending work first, and a note says
  how much (inspect itself changes nothing). Over `--url` it sends `-H`:
  401 or 403 exit 4, 501 or a Shem 405 exit 5.
- **`calls [<actor> [<key>] | fn/<name>] [--state s] [--kind k]
  [--idempotency-key key] [--limit n] [--after cursor] [--json]`** lists
  the calls the provider keeps for later, from `GET /?calls`: one line
  each, its kind, its status (an ended one's end, a timed one's due
  time), its target and handle, timed calls first by due time, then the
  rest by handle:

  ```text
  timed      2026-12-24T09:00:00.000Z fn/remind  ft-...  timer t-5c1e...
  submitted  running   counter create:7d7e... next  c-8a2e...
  submitted  error     counter create:7d7e... fail  c-91be...
  ```

  A listing wider than one actor leaves the actors' timed calls out and
  ends with `shem: note: an actor's timed calls are listed one actor at a
  time: give actor and key` on stderr (`actorTimers` with `--json`).

  No argument: the whole application; `<actor>`: calls to that type;
  `<actor> <key>`: to that actor, with the invocations it serves now
  (`open`); `fn/<name>`: that function's. `--state` is `pending` (the
  default: not yet ended), `ended` (receipts whose calls ended, each
  with its end's tag) or `all`; `--kind` (`submitted`, `triggered`,
  `timed`, `open`, `unread`; repeatable) and `--idempotency-key` filter; `--limit`
  and `--after` page as `actors` does (a `more:` line on stderr when
  more remain). `--json` prints the route's document, each submitted
  call's `receipt` ready for `attach` (`jq -c '.calls[0].receipt' | shem
  attach @-`) and each timed call's `timer` reference, while it can be
  cancelled, ready for `timers cancel` (`jq -c '.calls[0].timer' | shem
  timers cancel @- --yes`; the text line ends with `timer <id>`). It is
  read-only. Exit 2 an unknown kind or state,
  `--state ended` with a kind that leaves the listing once applied,
  `fn/<name>` with a key, `--kind open` without a key, a bad `--limit`
  or cursor, an unknown actor or function (with a hint), a key that does
  not decode; 3 no application answered; 4 401 or 403; 5 a 501 (a
  provider that cannot list that scope: Golem without `cleanup`,
  Cloudflare beyond one actor without its API token) or a Shem 405. On
  Golem it lists receipts (its helper agents, by one `workers/find`
  listing), calls at a time, whether made through the router or by
  `triggerAt` inside an agent (a function's from the component's timer
  agents; an actor's from its own timers, one actor at a time), each
  with its timer reference until it fires or is cancelled, and
  triggers waiting in an actor's invocation queue (read from its
  agent's oplog). In
  process on memory it lists nothing, with a note pointing at `serve`;
  on SQLite, a timer already due may run as the application starts, and
  leave the list before it is read (a note says how much work starting took up).
- **`events [<actor> [<key>]] [--limit n] [--for duration] [--wrangler
  worker | --golem [-- golem args...]]`** follows the calls as they are
  delivered, from `GET /?events`: one JSON line each on stdout (the
  route's line), until `--limit` lines, `--for` passes (exit 0 either
  way), Ctrl-C (130), or the reader of stdout goes away (`| head -1`,
  exit 0). Nothing delivered before it started is printed. `<actor>`
  scopes to a type, `<actor> <key>` to one actor. `--wrangler <worker>`
  runs `wrangler tail <worker> --format json` and prints the event lines
  the Worker's objects log; `--golem` (with `<actor> <key>`) follows that
  actor's agent's oplog, `golem agent oplog <agent> --format json` and
  then, every half second, `--from` the entry after the last read
  (passing the words after `--`, `-L` for a local server), and prints
  each `deliver`'s wire and each element or end handed to a caller that
  is no actor, once its invocation is over; a key with no agent exits
  2. Exit 2 `fn/<name>`,
  an unknown actor (with a hint), a key that does not decode, a bad
  `--limit` or `--for`, `--wrangler` with `--url` or `--golem`,
  `--golem` without a key, words after `--` without `--golem`; 3 no
  application answered, the stream was lost, or Wrangler or Golem is
  missing or failed (their stderr passes through); 4 401 or 403; 5 a 501
  (Cloudflare, Golem, Cluster: it names what to use) or a Shem 405. In
  process on memory nothing else delivers, so it exits 5 naming `serve`;
  on SQLite it prints what the store's pending work delivers while it
  runs (work resumed as the application starts may come before it
  listens).
- **`history <actor> <key> [--limit n] [--after turn] [--golem [--raw]
  [-- golem args...]]`** shows one actor's turns, oldest first, where
  its provider keeps a log of them: each turn's number (from 1, where
  the log starts), time, input wire (an invoke's method and argument),
  the wires it sent (`-> end {"result":2}`; `to` `external` for a
  caller that is no actor) and its state after; `--json` the page,
  `{"actor", "key", "turns", "next", "starts"}`, `next` the turn to give
  `--after` (`null` on the last). Only Golem keeps one, each agent's
  oplog: over `--url` its router reads it (Golem's REST API, with
  `cleanup`'s credentials), and
  `--golem` runs `golem agent oplog <agent> --format json` on
  the actor's agent (the words after `--` passed on) and maps each wire
  it applied (its `shem-event` line, the value from the `deliver` that
  carried it) and the snapshot after each invocation (the state after
  its last turn; `{"omitted": <bytes>}` where Golem left the body out;
  a call whose envelope names a protocol this Shem does not read,
  `{"unread": "protocol 4, unread"}`, a turn or wire sent of its own,
  and an event `"wire": "unread"` in `shem events --golem`; Shem's own
  wake-ups, the control wires core's `GOLEM_CONTROL_WIRES` names, such
  as a `~tick` or a kept end's `~receipts`, no turn, no wire sent and
  no event, as on Cluster and Cloudflare, a timer one fires a turn of
  its own and a `~later` shown sent as the wire it carries);
  `--raw` prints Golem's entries unmapped. Memory, SQLite and
  Cloudflare keep the latest snapshot only, Cluster its inputs for an
  hour and no states: in process it exits 5 with the reason (at once,
  without opening the store, when `--provider` names memory or SQLite),
  and their routers' `GET /<actor>/<key>/history` answers 501 (exit
  5). Read-only. Exit 2 `fn/<name>`, an unknown actor, a key that does
  not decode, an actor never created (404) or an agent Golem does not
  have, `--limit` out of 1 to 1000,
  `--raw` without `--golem`; 3 no application answered, or Golem's CLI
  missing or failing; 4 401 or 403.
- **`console [--web] [--port n] [link]`** shows a person what `actors`,
  `inspect` and `events` print (ticket 189): the actor list, one actor's
  detail (its header, a State tab with the state raw and an Events tab
  with its own calls) and the live tail, kept up to date. It runs the
  shem-console package (Effect UI): in the terminal on Bun 1.3.14 or
  later (OpenTUI's FFI), or with `--web` as a server on 127.0.0.1 that
  prints the URL to open, with a secret for this session, once
  (`--json`: `{"url", "origin", "port"}`). The first load trades the
  secret for an `HttpOnly` cookie and drops it from the address bar.
  Every request's `Host` and `Origin` are checked. The server adds the
  headers to what it forwards, so the browser never sees the token. It
  reads the inspection routes only, so it needs a running application
  (`--url`, a target's url, or `$SHEM_URL`) and the module, for the actor
  types. The web console's headers (`-H`, a target's) reach its process
  in `$SHEM_CONSOLE_HEADERS`, never on a command line. The package is found
  at `$SHEM_CONSOLE`, else as `shem-console` from the working folder,
  else beside Shem in a checkout; Bun at `$SHEM_CONSOLE_BUN`, else `bun`.
  A `$SHEM_CONSOLE` folder with no `package.json` is the only place
  looked in: the command fails (exit 2), naming the variable, the
  folder and the file it looked for, quoted (ticket 400).
  Keys: `j`/`k` or the arrows move, `g`/`G` the ends, Enter opens, `1`
  and `2` the tabs, `R` reads again, `p` pauses the tail, `n` shows the
  actors arrived since the list loaded, `:` the palette (`actors`,
  `actors <type>`, `events`), Esc back with the cursor where it was,
  `q` quits. Read-only.
  The terminal draws by palette index, so the terminal's theme applies,
  in 256 colours, 16 or none (ticket 333). It reads `$COLORTERM` and
  `$TERM`; `$SHEM_CONSOLE_COLORS` (`256`, `16`, `none`) overrides them,
  and `$NO_COLOR` turns colour off. In 16 colours and none, the cursor
  is reverse video. Every status keeps its glyph and word. Plain text is
  the terminal's own foreground in every mode, never a fixed white
  (ticket 394).
  The terminal console (ticket 336):
  - **connects with a token you never type:** `shem console --url
    https://shop.example --token-env SHEM_TOKEN` reads the token from
    `$SHEM_TOKEN` and sends it as `Authorization: Bearer`. `shem console`
    hands the headers (the token, `-H`, a target's) to the console's
    process on a pipe, its descriptor 3, and takes the token's variable
    out of its environment, so `ps` shows the token in no process of the
    console's;
  - **remembers its connections:** each one opened is saved in
    `~/.config/shem/console.json` (`$XDG_CONFIG_HOME/shem`, or
    `$SHEM_CONSOLE_HOME`), mode 600 in a folder of mode 700, with its
    name, URL, types, production and read-only flags and the name of its
    token's variable, never the token. `.shem/console.json` in the
    working folder holds the project's, which the console reads and
    never writes. With no `--url` (nor a target or `$SHEM_URL`), `shem
    console` opens the connection used last, `--connection <name>` a
    saved one by name, and a link naming a connection
    (`?connection=prod`) the saved one of that name. With none to open it
    shows its first run: how to connect, and where connections are saved;
  - **opens a link** given as its argument, the same route the web
    console's address names: `shem console
    '/actors/order/o-1?tab=events&connection=prod'`;
  - takes `--name` (the connection's name), `--production`, `--no-color`
    and `--read-only`, which turns every write off: the header says
    "writes off", and the client refuses a write without sending it;
  - keeps a list it has shown when a reload fails: the rows stay, stale,
    under the failure, and the header says the connection is lost until
    `R` reads again;
  - restores the terminal (the alternate screen left, the cursor shown,
    raw mode off) when it quits with `q`, on `SIGINT`, and when it
    crashes, which also prints one line saying what failed and exits 1.

  Without Bun on the `PATH` (or in `$SHEM_CONSOLE_BUN`), `shem console`
  prints one line naming Bun 1.3.14 and `shem console --web`, and exits 1.
  The terminal's colours are theme roles (ticket 338), each a palette
  index: focus and live in clay (256-colour 173), ok in sage (2), defect
  in rose (1), caution in gold (3), dim in muted (8), and plain text in
  the terminal's own foreground. In 16 colours clay has no index, so focus
  is reverse video; with no colour every role is the terminal's own. A
  marked row is underlined and carries `•`. `SHEM_CONSOLE_GALLERY=1 shem
  console` opens the component gallery on the connection in place of
  the console, a developer's view of every component on live rows: the
  status chips and the four states (loading, error, unsupported, empty),
  key caps, breadcrumb, tabs, copy-as-command, sparkline, toast and job
  row, the table (`j`/`k`, `g`/`G`, `Space` marks) and the tree (`l`
  opens, `h` closes), and a dialog with its typed confirmation (the key's
  last five characters). `]` and `[` page, `Tab` gives the keys to the
  table or the tree, `R` reads again.
  The terminal never draws data raw (ticket 337). Actor keys, state and
  events, server error bodies and connection names pass through one
  escape before they are drawn. Controls and escape sequences show as
  `\x1b` or `\x07`. C1 controls, bidi overrides and isolates, and
  zero-width characters show as `\u009b` or `\u202e`. A tab is two
  spaces. A newline is `\n` on a line. Width is measured on the escaped
  form, wide characters included, and a long value is cut to its field
  with `…`. So data cannot move the cursor, clear the frame, set the
  window title or colours, write the clipboard (OSC 52) or hide a link
  (OSC 8): only the host sets the title and colours. `y` on an actor
  copies the `shem inspect` command its State tab prints, escaped, and
  nothing else. The terminal runs no app renderer: State is drawn as
  JSON, and C13's renderers arrive with ticket 193.
  The terminal's frame (ticket 339) has two header rows. The first holds
  the connection's name and URL, `writes off` when writes are off, the
  live word (`● live`, `○ paused`, `◐ stale`, or `◌ connecting` before
  Shem first answers), a job's progress where a
  job service answers, and the connection's state. The second holds the
  focused view's five keys from the core's key table, then `: view`,
  `a agent` and `q quit`. When narrow, the view's keys drop first. Below
  them are the breadcrumb (`local › cart › <key>`), the body and the
  command line on the bottom row (`:`, and messages). The body is a
  stack: `Enter` opens, `Esc` goes back, `-` returns to the view shown
  before. At 140 columns or more an actor opened from the list stands
  beside it, and `o` gives it the full width or splits it again. `a`
  opens the agent's pane, the right third at 140 or more and the bottom
  third below. `Tab` moves the keys to the next panel (list, detail,
  agent) while no field has them, and the focused panel's border is in
  clay. The provider and version join the header with tickets 253 and
  258, the failing checks with 277, and the defect count with 250.
  The terminal's keys (ticket 340) are the core's key table
  (`src/core/keys.ts`'s `consoleKeys`), one table for both hosts. A row
  that only one host has is marked there: `q` quits and `Tab` walks the
  panels in the terminal, and `F6` (the latest toast) is the web's, a
  key the terminal leaves out. No key writes on its own. Each write key
  (`c` invoke, `r` retry, `b` rewind, `e` edit, `f` fork, `x` cancel,
  `H` hold, `u` undo) opens its dialog, or says on the command line why
  nothing opens: writes are off on the connection, or Shem serves no
  such write yet. On a list the write keys are the list's own (ticket
  200) and act on its marked rows, else the focused one: there `c` with
  no row opens New actor, whose argument field comes with ticket 359,
  and `c` on a row, on marked rows of one type or on an actor's screen
  opens Invoke (ticket 461, `src/core/invoke.ts`, both hosts). Invoke
  reads the type's methods from `GET /<actor>?methods`, then you pick
  the method (in the definition's order; one method is picked at once)
  and fill a form made from the argument's JSON Schema
  (`src/core/schema-form.ts`: text, numbers, integers, booleans, null,
  choices, constants, objects with optional fields, arrays, and
  `anyOf`/`oneOf`). The value is checked against the schema before it
  is sent, and the frame step follows, with `shem call` as its command,
  one line per actor. The answer is checked against the method's result
  schema, or its error schema for a typed error (Shem's 422). Where
  Shem does not serve the list (its listing answers, or a 404 or a
  501), `c` keeps decision 967's note, and `shem call` does the call.
  The answer decides this, not the provider's name. A
  write key on a list with no row says so on the list's top line. The
  list's keys follow Settings' remap like the frame's. On the web every
  write's dialog is drawn in the dialog frame (ticket 208,
  `src/core/dialog-frame.ts`, drawn by `src/web/dialog-view.ts` as a
  modal `dialog`, so the browser traps the focus): G-UI's Confirmation
  table per action and connection (`confirmationOf`; an unknown reach
  counts as reaching a function, decision 1152); the guard it sends,
  and while Shem serves none (`GUARD_SERVED` is empty until ticket 242)
  the sentence that it runs even if the actor changed since the view,
  with the view's age (decision 1151); the stale note and `R`, which
  reads again (`FrameRead`) and keeps what was typed; Reason, or Reason
  (audit), which fills the argument's `reason` (decision 1154); the
  printed command, copied by `y`, and the MCP call marked not served;
  and the answer, sent once (`FrameWrite`): done, a refusal with Open
  turn N and Preview again (decision 762), or a 501, unsupported, which
  turns the action off on that connection (`unsupportedWritesAtom`).
  The dialog's button, or on
  production its typed word, is the second step, and only then does the
  request leave. An open dialog traps the focus: the keys outside it do
  nothing until it closes. `Esc` undoes one thing per press, in this
  order: the palette's field, a dialog, a menu, the message, the agent's
  pane, then the view. A focused field takes every printable key. Only
  `Esc`, `Enter` and `Ctrl-K` (the palette, like `:`) act while one has
  it. Each focus move gives the focus to its renderable with
  `OpenTuiCommand.focus`. Settings' remap of single keys (C39) is data,
  `KeyMap`, given as the console's `keymap`. A remapped key acts at
  once, its old key does nothing, and a key mapped to `null` is off. The
  bottom row shows the last message and, on the right, the web status
  bar's facts from the same model: `local · events on · journal not
  served · writes on · updated just now`. `events …` shows only while
  a screen's events stream is asked and has not answered. A screen
  that opens no stream, such as Connect, says nothing of events
  (ticket 451). The key hints keep the same law (ticket 475): a hint
  is shown only when its key can act on the screen as it is. A list
  with no rows offers no move and no open; moving needs a second row;
  `n` shows only while arrivals wait. An empty Deploys offers `R
  refresh` and `esc back`, a version's detail `esc back` alone, and
  the terminal's Connect and Deploys, which point to the web console,
  `esc back` alone.
  The web console's address is a deep link (ticket 190, C7):
  `/actors/<type>/<key>?tab=events&connection=<name>` opens that actor
  on its Events tab. `/events` opens the tail and `/` the list, each
  part URI-encoded. The link opens on the connection it names. The
  breadcrumb starts with that name: `local` on loopback, else the
  URL's host. A link that names another connection opens the list with
  a note saying so, never that connection's actor.
  On both hosts the connection's state (ticket 559) is `● connected`,
  `◌ reconnecting` while an events stream that ended is asked again, or
  `✗ lost` with why the last try failed. A stream stays open however
  long the application is quiet: the console's request for it has no
  body timeout, where Node's and Bun's `fetch` end a body silent for
  300 s. One that ends anyway is asked again after 1, 2, 4, 8 and 16 s,
  each answered try starting the waits over; so is one answered with a
  5xx other than 501, a proxy's 502 or a server's 503 (ticket 574),
  whose words `lost` then gives. A 501 (not served) or a 4xx is an
  answer, as on every other request. The state is the stream's own
  (ticket 575): while the stream is being asked again or is lost,
  other reads that answer don't change it, until the stream is heard.
  After a try that got no answer at all, another read answering ends
  that wait early, as the same try, and a refresh (R) ends any wait.
  After the last try the stream is parked, not ended: a refresh (R, in
  both hosts) asks it once more, and once heard the gap is named.
  `?events` keeps no history, so once the stream is heard again the
  state reads `● connected · not
  shown 10:02:01–10:02:09 UTC` (from the loss to the answer; the web
  chip's title says it in full): the wires delivered in between are not
  shown.
  The web console's frame (ticket 195) holds every screen: a top bar
  (the connection's switcher, its production band and a lock when its
  writes are off; the breadcrumb, each part a link; the live indicator,
  `● live`, `○ paused` or `◐ stale` (`◌ connecting` before Shem first
  answers) with when it last heard Shem; the
  user menu), a sidebar (Actors and each type with its count, Events,
  and Checks and Jobs marked not served until they exist) and a status
  bar (the connection with what it serves, the job chip once a job
  service exists, when it last updated, key hints). The identity the
  user menu names is the connection's: a JWT bearer token's `sub`,
  any other token by its fingerprint (`token 0a1b2c3d`, never the
  token), else the OS user; Shem itself keeps no identity. A count past
  10 000 actors, or where listing is unsupported, is `—`, never a
  sample's. `/actors/<type>` is one type's list (palette:
  `actors <type>`). Opening a view adds a history entry; Esc, the
  browser's back and forward, and a dialog over a view replace it, so
  back returns to the view before with its cursor. At 1 120 px (140
  columns) or wider an actor opens beside the list, split by a
  separator the arrow keys move; narrower, it replaces the list, and
  Esc returns to it with its cursor kept. A long key is cut with `…`,
  the whole key in the heading's tooltip. The status bar drops key
  hints whole, the last first, rather than cut one. `o`
  toggles full width, `a` the agent panel (not served yet), Ctrl-`\`
  the sidebar, and `p` pauses the list. Below 1 200 px the header folds
  behind `⋯` and the agent panel overlays the content. The connection's
  status chip never widens the header past the window (ticket 560). Its
  mark and word (`✗ lost`, `● connected`) stay whole. What follows
  them, a reason or a `· not shown …` gap, is cut with `…` to the room
  left, and the chip's tooltip holds all of it.
  Overview (ticket 198, C4; `/overview`, `:overview`, the sidebar's
  first entry) shows the connection at a glance, each card from its own
  source and failing alone: the actors by type (the counts `shem actors`
  gives; past 10 000, or where the provider refuses the listing, as
  Golem does with 501 and `instead`, the card says so and no count is
  a guess; none at all says how to call one), the recent defects (the
  last ten calls the events stream ended `defect` or `interrupted`,
  which is how a crash ends its call, since Overview opened: Shem keeps
  no journal), and Status, Checks and Version marked not served. On a
  connection on loopback it offers Restart, which asks first and then
  sends `POST /.shem/restart`, as `shem restart` does; an answer
  without the route's `shem-restart` header is said not to be a serve
  or dev. The server forwards that header.
  The terminal draws the same Overview (ticket 344) as one scrolling
  view in the list's panel, at 80×24 and wider, from the same core
  screen. Its rows are its focus stops, in order: each type (`Enter`
  opens that type's list), each recent defect (`Enter` opens the
  actor, and the write keys act on it as on a list's row: `c` opens
  Invoke on it), then Restart (`Enter` asks,
  `Enter` again restarts, `j` or `k` away cancels). `j` and `k` walk
  the stops and the view scrolls to keep the focused one shown. While
  more of the view is below, its last row says `↓ more below`, and no
  card's heading is left at the foot without its content (ticket 426);
  on the last stop the view shows its end, Version included. A check
  card's query line joins the stops when the checks engine serves
  cards (ticket 277).
  The terminal's Actors list (ticket 345, C5 to C7 and C11) draws the
  web list's core screen. Its first line is the query bar, `/` and the
  query with its count on the right (`30 match`). `/` focuses it, `Tab`
  completes the token from the types and fields (up to six choices
  below the bar, `↑` and `↓` to pick), `Enter` runs it, and `Esc`
  leaves it. A malformed query keeps the last one that ran, and its
  error line has a caret under the token at fault (`showing the query
  before the error`). Below the bar the list says where the query ran
  (`filtered here, over all 87 loaded: the provider does not filter
  yet`), its count and its sort. `Space` marks a row with `▌` in the
  gutter, and the foot then shows the marked count and the write keys
  (`r x b H e f`), which act on the marked rows. `*` is "all matching",
  which reads `load all to act` until Shem filters a listing. `n` shows
  the rows that arrived while the cursor was away from the top (`1 new
  · show`). Each column is as wide as its header (its sort arrow and a
  state column's remove button too) or its cells, whichever is wider,
  so no header is cut. The columns drop in the web's order when narrow (open,
  version, mode, last activity, turn, then the state columns, the last
  added first), never the status, type, key or sort column. A note
  names the columns hidden. `d` on two marked rows of one type compares
  them: each state path with both values, the differing ones marked
  `≠`. `Enter` on a differing path adds `state.<path>` to the list as a
  column, and refuses rows of two types. On Cloudflare, where every
  listing wakes each Durable Object, the list asks before it lists
  (`Enter` lists, `n` not now) and says how many requests it makes. On
  Golem past 10 000 agents it shows Golem's own refusal (`instead:
  golem agent list`). Both come from the provider's traits, not its
  name. The palette saves and opens views: `:save orders` saves the
  list's query, sort and columns and prints its link (`shem console
  '/?q=type%3Aorder&connection=local'`), `:views` names them, and a
  view's name (or `:view orders`) opens it. They are kept in the web
  console's `console-views.json`, so a view saved on one host opens on
  the other. Both hosts read each type on its own (ticket 520): a type
  the server can't list is named above the other types' rows in Shem's
  words (`support is not served here: no actor "support"`), its
  sidebar count and the total read `—`, and the list fails whole only
  when no type can be read.
  Events (ticket 221, C10; `/events`, `:events`, the sidebar's entry)
  is the live tail of every actor: time, actor, wire (init, invoke,
  call, element, end), method, handle and end, newest first. It keeps
  the newest 1 000 wires and says how many arrived in the last minute
  and at what rate, by the wires' own times: `showing 1 000 of 1 920
  in the last minute (cap)`, `● live · 32 wires/s`. `p` pauses (what
  arrives is held and counted, `12 new since`) and resumes; `j`, `k`,
  `g` and `G` move, which pauses too, and Enter opens the actor. `/`
  focuses the filter, the query language over a wire's own fields
  (`type`, `key`, `wire`, `method`, `handle`, `end`: `wire:end
  end:error,defect`), which applies to the wires kept and to each that
  arrives, with its count (`40 match`); Enter gives the keys back.
  Where the provider serves no stream, `GET /?events` answers 501 (or
  404 on an older Shem). Golem and Cloudflare get an unsupported state
  that names what to use instead, and the console reads nothing more:
  on Golem an inspect wakes the agent, and on Cloudflare a listing wakes
  every object. Elsewhere (Cluster, an older Shem) it lists the first
  60 actors and polls their `inspect` within C11's budget (60 reads a
  minute, every 5 s, stretched to 60 s at most). Each change of turn it
  sees is a row (`polled`, `turn 3 → 5`), under a note saying so (on
  an older Shem, "This Shem has no events route" and its answer). An
  actor created after the screen opened is not polled. When narrow
  (ticket 432) the table keeps its columns inside the card, as the
  Actors list does: each column is as wide as its header or its widest
  cell drawn, whichever is wider, so no header is cut (ticket 439; a
  long method or handle is cut with …, its full text in the title),
  the actor takes the rest, and where they still do not fit the handle
  goes first, then the method, then the end, named by a note
  (`1 column hidden at this width: handle`). TIME, ACTOR and WIRE always stay. While
  Events streams, an actor created on it has the sidebar's counts read
  again (decision 1136), at most once in 2 s, not on their 30 s
  refresh. The live Actors list does the same from the stream its
  arrivals already read, with no second connection (ticket 433).
  Where a provider's listing wakes every object or has a cap, the
  stream reads no counts: the sidebar says their age under Actors
  (`counted 40 s ago`).
  Deploys (ticket 225, C20; `/deploys`, `:deploys`, the sidebar's
  entry) is the versions the actors ran on, newest first: version,
  deployed, by, commit, change, the actors last on it and the defects
  since, fitted to the card. `j` and `k` move, Enter opens a version's
  detail (`/deploys/<version>`), and `R` reads them again. What a
  connection says follows `shem deployments`: SQLite, memory, Cluster
  and a local Worker (Miniflare, a Cloudflare connection on loopback)
  keep no code versions, so they show "no deployments" and ask
  nothing. A deployed Worker and any Golem server keep them, but Shem
  lists them only from the command line (`shem deployments
  cloudflare`, `shem deployments golem`, `-L` on a local Golem
  server), so Deploys says "not served yet" and names that command,
  until Shem serves them over HTTP (ticket 429). The changed handlers,
  the actors a version cannot read and the defects since are marked
  unknown until Shem reports them (#250, #258). Beside the list is the
  provider's rollback note in its own words (Cloudflare: code only;
  Golem: by the deploy's move; SQLite, memory and Cluster: not
  there). Deploys offers no rollback yet (ticket 428), and none of its
  keys writes. The terminal says Deploys is on the web console for
  now (ticket 369).
  The web console's server (ticket 191) also:
  - **holds more connections**, from `$SHEM_CONSOLE_CONNECTIONS`, a
    JSON list of `{"name", "url", "types", "production", "headers",
    "provider"}`.
    Each browser tab is its own session, on the connection its address
    names, and reaches it as `/connections/<name>/shem/<route>`. The
    server adds that connection's headers, and two tabs on two
    connections never share one;
  - **hosts modules in memory**, from `$SHEM_CONSOLE_HOSTED`, a list of
    `{"name", "app", "role", "env"}`, each a `shem serve --memory`
    child that stops with the server. Role `connection` (the default)
    lists it as a connection (C1); `preview` is an older module beside
    the current one, for a rollback preview (C20); `whatif` is a
    private copy, never listed, where `POST /console/whatif` with
    `{"type", "argument", "method", "input"}` makes a fresh actor,
    calls the method once and answers `{"key", "status", "answer",
    "turn", "state"}` (C28). A hosted module gets the server's
    environment less every secret: no connection's headers, no model
    key;
  - **serves live views as server-sent events**,
    `/connections/<name>/events` (`?actor=`, `&key=`), one upstream
    per connection and scope shared by the tabs, each event with an
    id. A tab that drops comes back with `Last-Event-ID` and is sent
    what it missed, none twice. One that missed more than the last
    1 000 kept is sent a `gap` event first. A slow tab is written only
    as its socket drains, so it holds the server to one socket's
    buffer;
  - **proxies the model**, given `$SHEM_CONSOLE_MODEL_URL` and
    `$SHEM_CONSOLE_MODEL_KEY` (both or neither): `POST /console/model`
    is forwarded with the key added, and every secret it holds is
    redacted from what goes to the model and from what comes back;
  - forwards `GET` and a `POST` of JSON (a write), and refuses
    anything else (405), a `POST` that is not JSON (415), and a body
    over 1 MiB (413). The page itself is still read-only;
  - answers the job routes, `/console/jobs`, with 501 "not served"
    until the job service exists;
  - exits when the `shem console` that started it is gone, even killed.

  The web console's Connect (ticket 197, C1 to C3; `:connect`, the
  switcher's Connections link, or `/connect`) lists every connection:
  the one it was started on and `$SHEM_CONSOLE_CONNECTIONS`', the
  modules it hosts, then the saved ones, yours before the project's,
  each name once. Two headings split them by what the files hold
  (ticket 448): "Found, not saved" for the ones held for this run
  only, and "Saved connections" for the ones a file holds. The lede
  reads from the saved list. Each card shows its colour, where it is,
  where it is saved, when it was last used and whether its writes are
  on. `j`/`k` move through both lists, Enter shows a connection's
  capability map and Enter again opens it in the tab, `n` opens the
  form, `R` asks again. A first run (nothing saved) offers the Shem
  found on this machine and opens the form:
  - **add a connection:** a URL, a local `shem dev`, or a module served
    in memory for this run (never saved). A URL names its actor types,
    its token's environment variable (never the token; the server reads
    it), a colour band, writes (off until turned on) and production (on
    for any URL off this machine). Test asks it first; Add saves it in
    your file. A file that holds a token is refused, never read;
  - **the capability map (C2):** what the connection serves, asked once
    per route (`list`, `inspect`, `history`, `methods`, `calls`,
    `events`, `writes`; `methods` is `GET /<actor>?methods`, a GET, so a
    read-only connection asks it too, and a 200 with no `methods` list
    is an older Shem's listing: not a route): on, off in Shem's own
    words with what to use instead (a 501), not a route in this Shem
    (an older one: Connect names what it lacks before you open it), or
    not asked. Until Shem lists what it
    serves (ticket 253) the map is probed from today's routes and marked
    "probed". Every screen decides what to show from the map, never from
    the provider's name. A token whose writes Shem refuses (401, 403) is
    shown as a reader's: writes cannot be turned on. A read-only
    connection (`--read-only`, or saved with writes off) sends nothing
    but GETs, so its writes are not asked and show as off (read-only).
    On Golem, where an inspect applies an agent's queued update first,
    the map inspects no actor: its inspect and history are not asked;
  - **a connection that cannot connect** says why, with the request that
    met it: no answer, the token refused, inspection off, or not a Shem
    answer;
  - **pinned notes (C3):** the project file's `notes`, `[{"target":
    {"type", "key"}, "text", "by", "at"}]`, show in the header of the
    actor they name, or of every actor of a type. The console reads the
    project file and never writes it: a team pins a note by committing
    it.

  The server answers Connect at `GET /console/settings` (the listing),
  `GET /console/settings/probe?connection=<name>` (a map), and `POST
  /console/settings/test` and `/console/settings/add` with `{"spec":
  {"name", "kind", "url", "module", "types", "tokenEnv", "colour",
  "writes", "production"}}`. A saved connection is held, its token read
  from its variable, the first time a tab names it.

  The console's lists filter with one query language (ticket 199, C6),
  parsed, printed, completed and evaluated in its core, so both hosts
  read a query alike; its canonical text is what saved views, job ids
  and the agent keep. A term is a field, an operator and a value
  (`type:order`, `turn>40`, `since:24h`, `key~o-48`,
  `state.total=""`, `error~"total.toFixed"`); a space is and, a comma
  is or within a term, and `-` negates the whole term. The fields are
  `type`, `key`, `status`, `mode`, `turn`, `since`, `activity`,
  `version`, `attempt.version`, `attempt`, `error`, `handler`, `check`,
  `kind`, `job`, `result`, `forked`, `runner` and `state.<path>`, each
  with its operators and values. Completion offers fields and values
  as you type; an error points at its token by column, and a term not
  yet finished is no error. Laws: print then parse is the identity,
  and the canonical text (terms and values sorted, duplicates dropped)
  is stable. No provider filters yet (ticket 251), so a list reads one
  page (200 actors at most, with each `inspect` when the query reads
  state or mode), filters it itself and says so ("filtered on this
  page only"); fields whose data Shem does not serve yet (status,
  versions, attempts, checks, jobs, runners) are named as not
  filtered.

  The web console's Actors list (ticket 200, C5, C7, C11) reads a page
  of 1 000 actors a type, 10 000 at most, newest activity first. Its
  rows fill the window down to the status bar, and those past the fold
  scroll, the cursor's row kept in view (ticket 415). A
  header's button sorts by its column (`?sort=key` in the address,
  `-key` descending). `/` focuses the query (`?q=`). The column field
  adds a `state.<path>` column (`?cols=`), as does "add as column" on
  State. Space marks the focused row, `x` clears the marks and `*`
  marks every row loaded; with marks, "All N matching" reads "load all
  to act" until a provider filters (ticket 251), and status, version
  and open receipts read "not served" until Shem serves them (ticket
  250). `d` on two marked rows of one type compares their states side
  by side, each path that differs marked (`?compare=`). `c` with no row
  is New actor, and the focused row takes the write keys (`r`, `b`,
  `e`, `f`, `H`); their dialogs arrive with tickets 208 to 217, and
  until then the list names the write and sends nothing. Beside an
  open actor the list keeps mark, type, key, turn, the state columns
  and the sort column. A narrow list never scrolls sideways: it drops
  the built-in columns first (open receipts, version, mode, last
  activity, turn), then the state columns added, the last first,
  always keeping status, type, key and the sort column, and a note by
  the count names what went (ticket 422). Type is as wide as its
  longest value, 24 characters at most, beside the actor too, and the
  key takes the rest (ticket 424). "Save view" names the
  list's query, columns and sort; the sidebar lists the views saved
  on the connection, and each opens its list. A view is its link, `/?q=type%3Acart&sort=key&connection=local`,
  which "Copy link" copies. The server keeps views in
  `console-views.json` beside the saved connections, or the file
  `$SHEM_CONSOLE_VIEWS` names, mode 600, through `GET` and `POST
  /console/views` (the whole list, checked; 400 otherwise).

  The web console's actor detail (ticket 202, C12) has a header with
  the actor's status, id (copied by its button), turn, mode, version and
  actions. The tabs are `1` State, `2` History, `3` Modes, `4`
  Invocations, `5` Timers, `6` Outbox, `7` Graph and `8` Agent, and `9`
  is the actor's live Events. Below 1 200 px the receipts and
  provider fold out of the header, and in a narrow pane the web's tabs
  wrap onto a second row (decision 1108).

  The terminal's detail (ticket 347) draws the same screen
  (`actorScreenOf`) with the same keys. Its header has the status and
  title on one line, and the facts on the next with the write keys on
  the right (on a line of their own where they do not fit). It folds
  where the detail has fewer than 120 columns inside its border: turn,
  mode and version stay, the rest go behind `⋯ 2`, and the keys go
  behind More. The tab strip keeps every digit and never cuts a word
  (ticket 528). Where the labels don't fit, the shown tab keeps its
  whole name and the others show their digits, as at 80 columns. Where
  even that doesn't fit, every tab shows its digit. The terminal draws
  State, History and Events (`TERMINAL_TABS`). Each other tab names the ticket that
  brings it (350 for Invocations, 351 for the rest), and owns no key
  until then, so the header keeps `x cancel` there. The write keys and
  `y` are the frame's on every tab. On Golem it asks before it
  inspects, as the web does.
  The web draws idle as `◦ idle`, so the status chip never starts with
  the separator `·`; the terminal keeps `· idle` (decision 1109).

  A band names the actor's trouble, and a link with no tab opens at it:
  - an unreadable snapshot opens State;
  - a timer more than a minute past its time opens Timers, with that
    timer focused;
  - a defect opens History at its attempt;
  - a stuck receipt, a slow turn or a backlog opens Invocations;
  - over budget opens Agent.

  A link that names a tab (`?tab=timers`) opens there. The attempt shows
  beside the turn only when it came after the last stored turn.

  Until Shem serves an actor's status (tickets 250 and 258), the status
  (idle, active or unreadable) and the version come from `inspect` and
  read "as inspected". So the troubles shown are the two `inspect` can
  name: unreadable, and an overdue timer.

  On Golem an inspect applies a queued update first (decision 514), so
  the detail asks before it opens an agent ("Opening inspects this
  agent": Enter opens, Esc goes back) and sends no inspect until then.
  Until ticket 261 lets it read a queued update without one, it asks on
  every Golem open.

  The header's verbs and the More menu name their write and send
  nothing until their dialogs land (tickets 208 to 217).

  The web's Invocations tab (ticket 206, C17) reads the calls Shem keeps
  for the actor, as `shem calls <actor> <key> --state all` lists them
  (`GET /?calls`). It shows what the actor serves, its ended receipts
  (newest first) and the calls it holds. Enter on an invocation shows
  its sequence: the call from its caller, the calls held while it runs,
  and its end. The keys then move over its steps, and Enter on a step
  opens the receiving actor's History. `v` shows the steps' times
  instead: a waterfall, offset by start, within a minute, or Durations
  past it. `h` gives the keys back to the invocations.

  The tab says what it cannot show yet. Shem interrupts no invocation
  from outside (ticket 247), so `x` and each running row's Interrupt
  are disabled, with that reason, and the footer shows `x` greyed with
  it. The times are the receipt's, submitted to ended, until richer
  events (ticket 249). A step opens History, not the turn that took it,
  until the turn journal (ticket 241).

  The web's Modes, Timers, Outbox, Graph and Agent tabs (ticket 207,
  `src/core/actor-tabs.ts`) draw what `inspect` holds:
  - **Modes** shows the mode the actor is in, lit, with any mode within
    it. `v` shows the same as a list, for a screen reader.
  - **Timers** lists the actor's scheduled wires by due time, a late
    one flagged. DUE is the time of day for today, else the date and
    minute, with the full timestamp as its title (ticket 521). A call
    triggered at a time (`shem trigger --at`) has a Cancel, disabled
    with its reason until ticket 216 (`shem timers cancel` does it
    now). A `Timer.Sleep` has no timer to cancel, so it reads
    "can't cancel", with the reason as its title.
  - **Outbox** lists the sends stored and not delivered.
  - **Graph** lists the actor's neighbours now: the calls it holds, the
    callers it serves and its outbox targets. Enter opens an actor one.
    Beside them is its type's static graph, read from `GET
    /<actor>?permissions` through the core client (ticket 550). It
    shows what the implementation declares in `Actor.permissions`:
    the functions it calls, the types it calls, the types it creates,
    and the Shem services it uses. Each kind is labelled, and a kind
    with no names says it declares none. A router that doesn't host
    the type says so in Shem's words, with its `instead`. An unknown
    type and an older Shem without the route each say so.
  - **Agent** shows a harness actor's transcript (its state's
    `history`), each tool call expanded with Enter, the prompts running
    and the calls they hold. Its budget is a loop harness's `spend`
    from `inspect` (ticket 551): a bar for each running prompt, named
    by its handle, with its model steps out of the limit (`3 of 16
    steps`). A prompt at its limit says so, `16 of 16 steps · at
    limit`, and the bars' tracks line up (ticket 557). An idle loop
    harness says `no prompt running, 16 steps each`. An actor with no
    `spend` key is not a loop harness, so it says `no step budget`.
    `x` opens the Interrupt dialog: a call of the harness's
    `interrupt`, which names each prompt, the running tool calls, and
    a Spend row with the same steps.

  Each tab says what it cannot show yet, and reads it through its own
  reader (`LoadModes`, `LoadGraph`, `LoadSpend`), so each route swaps
  one reader in when it lands. `LoadSpend` reads `inspect`'s `spend`
  and `LoadGraph` reads `?permissions`, both through the core client.
  Shem serves no type's modes and transitions yet (ticket 511). The
  modes path
  needs the turn journal (ticket 240). Cluster's `inspect` lists no
  timers (ticket 263), and its Timers tab says so.

  The cost notice (C11): before a scan that wakes many actors, the
  console says what it costs. On Cloudflare each listing request wakes
  every Durable Object of the namespace, so the list asks first ("List
  them", "Not now") with its count of requests and wake-ups, then reads
  again only by hand (`R`), and the sidebar's counts read nothing on
  their own. On Golem a listing wakes no agent, past 10 000 agents it
  answers 501, and the list never inspects rows, since `inspect` wakes
  the agent. Memory, SQLite and Cluster wake nothing, and nothing asks.
  Until Shem reports its provider (ticket 253), a connection names it:
  `"provider"` in a `$SHEM_CONSOLE_CONNECTIONS` entry (`memory`,
  `sqlite`, `effect-cluster`, `cloudflare`, `golem`), or shem-console's
  `--provider`. Unnamed, it is a store that wakes nothing.

  Its views stay live (ticket 275, C40, C11). A write the console
  makes invalidates every view that shows what it wrote: the actor's
  header, band and open tab, the Actors list, and the counts in the
  sidebar, the header and Checks. Each one reads again at once. The
  list keeps its rows and its cursor, and new actors wait behind
  "N new". A write lost before its answer may have landed, so it
  invalidates too; a refused one does not. Changes made elsewhere
  come from the events stream where the provider has one. Where it
  has none, the console polls `inspect` within a budget of 60 reads a
  minute, every 5 s, stretched up to 60 s, and refuses a poll past
  that before its first read. On Golem it never polls, because each
  `inspect` wakes the agent: R reads again by hand. Laws: a write that
  lands is shown by every view showing it, and by no other actor's
  view. A view never reads less than every change it has heard.

  Exit 2 no URL or module for `--web`, `--port` without `--web`,
  `--connection` or `--read-only` with `--web`, `--token-env` naming an
  unset variable or given with no `--url`, an unknown saved connection, a
  saved-connections file that is not one, a malformed
  `$SHEM_CONSOLE_CONNECTIONS` or `$SHEM_CONSOLE_HOSTED`, half of the
  model's pair, or shem-console not installed; 1 Bun did not start
  (use `--web`); else the console's own exit code.
- **`cancel <receipt> [--yes] [--dry-run]`** interrupts a submitted
  call (`POST .../receipts/<handle>/cancel`, the receipt a JSON word,
  `@file` or `@-`), waits for it to end and prints
  `{"cancelled": <bool>, "end": <end>}`, exit 0 whenever the call has
  ended; an attachment that was waiting ends as `end` says (interrupted:
  exit 1, a stream's elements kept). When it cancelled nothing (the call
  had ended, or the handle was never submitted) stderr says `shem: the
  call had already ended; nothing was cancelled`, so `shem cancel @r.json
  --yes | jq -e .cancelled` fails then. Off a terminal it needs `--yes`;
  on one it asks `cancel <actor> <key> <method> <handle>? [y/N]` on
  stderr. `--dry-run` prints `{"dryRun":true,"route":"POST ..."}` and
  sends nothing (`--yes` with it is a mistake). In process on memory a
  receipt from an earlier command answers `cancelled: false`, with a
  note. Exit 2 no receipt, one that is not JSON or not a receipt,
  `fn/<name>` (functions have no receipts), a key that does not decode,
  an unknown actor or method (with the module, refused before sending);
  3 unreachable; 4 401 or 403; 5 a provider that cannot cancel (501).
- **`timers cancel <timer> [--yes] [--dry-run]`** drops a timed trigger
  (`trigger --at`, `Trigger-At`, `triggerAt`) before it fires, through
  `POST /<actor>/<key>/<method>/timers/<id>/cancel` or `POST
  /fn/<name>/timers/<id>/cancel`, the reference (what `trigger --at`
  printed) a JSON word, `@file` or `@-`. It prints `{"cancelled":true}`
  when the timer was pending and is dropped, so its call never runs
  (after any restart too), or `{"cancelled":false}` when it was not (it
  fired, was cancelled before, or never existed), with `shem: the timer
  was not pending (...); nothing was cancelled` on stderr; exit 0 either
  way, so read `cancelled` (`| jq -e .cancelled`). A timer whose
  reference was lost is found by `shem calls --kind timed --json` (an
  actor's by `shem calls <actor> <key> --kind timed --json`). Off a
  terminal it needs `--yes`; on one it asks `cancel the timer <id> of
  <target>? [y/N]` on stderr. `--dry-run` prints
  `{"dryRun":true,"route":"POST ..."}` and sends nothing (`--yes` with it
  is a mistake). In process on memory a reference from an earlier
  command answers `false`, with the memory note; on SQLite one command's
  timer is cancelled by the next. `shem timers` alone is a usage
  mistake. Exit 2 no reference, one that is not JSON or not a timer
  reference, a key that does not decode (400), an unknown actor, method
  or function (404; with the module, refused before sending); 3
  unreachable; 4 401 or 403; 5 a provider that cannot cancel (501).

  ```sh
  shem trigger fn/remind to=ops --at 2026-12-24T09:00:00Z > t.json
  # t.json: {"function":"remind","timer":"t-91aa..."}
  shem timers cancel @t.json --yes   # {"cancelled":true}
  shem timers cancel @t.json --yes   # {"cancelled":false}, exit 0
  ```

- **`dev`** is `serve` that reloads the application when its sources
  change, over the same store: each reload is a deploy (the Deploys
  guide), so actors keep their state and pending work resumes. It
  takes `serve`'s flags, plus `--watch <path>` (repeatable; default
  the module's package folder, less `node_modules`, `.git`, `.shem`,
  the store it serves on, wherever it is, and, with a build, the
  built module's folder) and `--build <cmd>`
  (default `"shem": {"build": ...}` in package.json, else none; run
  in the package folder before the first start and after each quiet
  moment, its output on stderr; a change during a build gives one more
  build after it, never two at once). Each version runs in a `shem
  serve` process of its own (Node caches modules, so new code loads
  fresh only in a new process) behind dev's port, which stays the
  same, with the same `Host` check; the module is checked (it loads,
  and is `Cli.app`) before the running version stops, and requests
  during the swap wait. The front adds no time limit to what it relays
  (ticket 564): `?events` on a quiet application, a receiving call's
  stream and an answer that takes many minutes last as long as their
  client and the version do. Node's `fetch` would cut each at 300 s.
  A build or load that fails keeps the previous
  code serving (`shem: reload failed: <first line>; still serving the
  previous code`); a Layer that fails leaves none, every request
  answered 503, an `Unavailable` `NotStarted` (`ran: false`) naming the
  actor or function its path addresses, else Shem's `version switcher
  (shem dev)` (a `shem` client exits 1; `shem try` lists it unavailable),
  until the next good change. A call in flight is cut (its client exits 3 with its
  key) and its work resumes under the new code. stderr: serve's start
  line, then `shem: reloaded in 1.4 s (build 1.1 s)` per reload; with
  `--json`, stdout gets `{"reloaded":true,"ms":1400}` or
  `{"reloaded":false,"stage":"build"|"load"|"start","error":...}` per
  reload. On `ShemProvider.memory` each reload starts empty, noted.
  Exit codes as `serve`'s; a `--watch` path that does not exist or an
  empty `--build` is 2, a first build or start that fails 3. Keep the
  store out of what is watched (`.shem/` is left out). A module
  without its provider is served as `serve` serves it (`.shem/store.db`
  by default; `--store`, `--memory`, `--provider` given to each
  version's serve; on memory each reload starts empty); such a choice
  for a module with its own provider is refused at once (exit 2).
- **`restart [--crash] [<actor> <key>]`** tests recovery on demand:
  the application behind a `serve` or `dev` (`--url`) stopped and
  started again over the same store, through an admin route no
  deployment's router has (`POST /.shem/restart`). Without `--crash`
  it stops as a signal stops `serve` (finalizers run); with it, its
  process is killed (no finalizer, no last write). The port, URL and
  `--ports-file` stay, requests meanwhile wait, and it returns once the
  new application answers: `{"restarted":true,"crash":true,"ms":355}`.
  A call in flight is cut (its client exits 3 with its key) and its
  work resumes in the new application. One actor: on SQLite not
  offered (exit 2, naming the whole-application form); on Golem, with
  `-L`, `-C` or `-E <env>` instead of `--url`, `golem agent interrupt`
  then `resume` (`simulate-crash` with `--crash`) on the actor's agent.
  One actor's answer carries `"cut"`, the same on every provider
  (decision 708): whether a turn was under way and the restart cut it,
  decided from what happened, never from a read before the restart. A
  call waiting on a function is not a turn, and gives `"cut": false`.
  When nothing was cut, a note says so. An actor's answer does not mean
  its invocation has ended: it answers before its invocation's tail, so
  a restart right after an answer may cut that tail and report
  `"cut": true`. A non-local environment needs `--yes`, and
  `--dry-run` prints the commands and runs nothing. Exit 2 no `--url`,
  a server without the route (`shem: <url> is not a shem serve or dev
  (deployments have no restart route)`), memory, or a bad key; 3 the
  server cannot be reached, the new application did not start (then
  503, an `Unavailable` `NotStarted`, until restarted again), or the
  application behind `serve` on golem-local refused one actor's restart
  (502, naming why); 1 a Golem command that failed. On
  cloudflare-local (`serve --provider cloudflare-local`) the whole
  application is Miniflare stopped and started over its kept
  storage, and one actor is its object evicted (graceful and `--crash`
  alike: what it had not committed is lost; a call in flight on it
  reconnects and hears its real end), answered
  `{"restarted":true, "actor", "key", "cut", ...}`. On golem-local
  (`serve --provider golem-local`) one actor is its agent on that
  server interrupted and resumed, or (`--crash`) a simulated crash,
  answered with `"cut"` as the Golem form is; a Golem command that
  fails exits 3. Who can restart one actor, and how each provider
  decides `"cut"`:

  | Provider | One actor restarted | `"cut"` from |
  | --- | --- | --- |
  | Golem, golem-local | interrupt, then resume | its oplog |
  | Golem, `--crash` | `simulate-crash` | `null` |
  | cloudflare-local | object evicted | its turn count |
  | the others | not offered | |

  On Golem, `"cut"` is whether the agent's oplog records an
  interruption after the index read before the command (Golem drops an
  interrupt of an idle agent and records nothing). With `--crash` it is
  `null`: Golem keeps no record of a simulated crash, so whether it cut
  an invocation cannot be told. On cloudflare-local it is whether a turn
  of the object's was under way, read in the same synchronous step as
  its abort; this relies on the Worker and the object sharing an
  isolate, as they do in Miniflare. Memory, SQLite, deployed Cloudflare
  and Effect Cluster offer no one-actor restart.

  The law for a cut turn is that its work resumes, with its effect once,
  and its caller hears its answer. Golem replays the turn and finishes
  it. On cloudflare-local the object keeps a caller's invoke, in a write
  of its own, before its first turn, so a restored object runs a turn
  cut before its write again, once, when the caller reconnects; a caller
  that stops the call before that has it dropped. On a store,
  the whole application's answer counts what the new application
  found kept and took up, `"kept": {"requests", "triggers", "timers",
  "functionCalls"}`: requests re-sent
  (submitted calls not yet delivered, and actors' requests), triggers
  to apply, timers armed, and function calls kept (triggered, or at a
  time).
- **`init [dir]`** writes a small working application into a folder
  (the working folder by default, made if missing): `package.json`
  (`"shem": {"app": "./dist/app.js", "provider": ...}`, scripts
  `build` and `test`), `.npmrc`, `.gitignore`, `tsconfig.json`, a
  `README.md`, `src/definitions.ts` (an actor `counter`, made with
  `{ start: number }`, with methods `next` and `add`, and a function
  `greet`), `src/implementations.ts`, `src/app.ts`
  (`Cli.app(definitions, implementations)`, without its provider) and
  `test/app.test.mjs` (each called through `shem` on memory); then it
  prints the files and the next commands (`cd hello && npm install &&
  npm run build && npm test`, `shem call counter '{"start":0}' next`,
  `shem serve`). `--provider` names where it is meant to run:
  `memory`, `sqlite` (the default), `cloudflare` or `golem`. Every
  template writes the same module; the choice sets package.json's
  provider (`memory`, `sqlite`, `cloudflare-local`, `golem-local`) and
  adds what its deploy uses: for `cloudflare`, shem-cloudflare,
  esbuild, Miniflare and Wrangler, and `shem deploy cloudflare` among
  the next commands; for `golem`, shem-golem and the Golem Effect SDK
  at shem-golem's version, and `shem deploy golem`. Those deploys
  write their own config (`wrangler.jsonc`, `golem.yaml`) the first
  time, from the package's name. While Shem is not on npm, `shem` (and
  a provider's package) is a `file:` dependency on the package running
  `init`, installed as a copy (`install-links=true`), and `effect` the
  version it uses. `--name <package>` names the package (default: the
  folder's name made one npm takes), `--dry-run` lists the files and
  writes none, and `--json` prints `{"dir", "provider", "files",
  "next"}` (`"written": false` with `--dry-run`, `"replaced"` naming
  the files `--force` writes over). It never prompts, installs or
  builds. Exit 2 a folder that is not empty (listing what is in it)
  unless `--force`, which writes the template's files over those of the
  same name and leaves the others; an unknown provider, a `dir` that is
  a file, a name npm refuses, or `--app`, `--url`, `-H` or
  `--golem-server`. Exit 1 a write that failed (`shem: cannot write
  ...`), naming the files written before it.
- **`deploy cloudflare`** deploys a module without its provider to
  Cloudflare as a Worker and prints its URL alone on stdout, for
  `--url` (`export SHEM_URL=$(shem deploy cloudflare --yes)`). It
  generates the Worker entry (shem-cloudflare's `hostApp`, as
  cloudflare-local's), bundles it with esbuild as cloudflare-local
  does into `.shem/deploy/cloudflare/` (rewritten each time, not to be
  edited), starts the bundle once on Miniflare (a startup that throws
  is exit 3, before any upload), and runs `wrangler deploy`, Wrangler's
  output passed through on stderr. With no Wrangler config it writes
  `wrangler.jsonc` once: the name, `main` the bundle, compatibility
  date and flags `nodejs_compat` and `enable_request_signal`, the
  binding `SHEM` to `ShemActor`, and that one class declared in
  `exports` with `"storage": "sqlite"` (Cloudflare's declarative form
  for new Workers), which holds every actor and function, so adding or
  renaming an actor type changes nothing in it. From then on the config
  is yours: never rewritten, only checked for that binding and the
  class, declared in `exports` or by a migration (exit 2 without
  either); a `main` other than the bundle is your own
  entry, deployed as it is. The name: `--name`, else the config's,
  else package.json's `name` made a Worker's. `--entry <file>` bundles
  an entry you wrote instead (the module not read); `--dry-run
  [--outdir <dir>]` writes the entry, bundle and new config to the
  outdir (default `.shem/deploy/cloudflare/dry-run`), runs `wrangler
  deploy --dry-run`, prints the outdir and uploads nothing;
  `--temporary` deploys to Wrangler's temporary account (Wrangler
  4.102.0 or later), its claim URL on stderr; `--json` prints
  `{"provider":"cloudflare","name","url","version","temporary"}`
  (`claimUrl` and `expires` with `--temporary`); `--target <name>`
  records the URL in that target. On a terminal it asks first (name,
  account, a new config); `--yes` skips that, and off a terminal is
  required. The generated entry verifies no request: anyone with the
  URL can call the application, which `deploy` warns of on stderr.
  The work is shem-cloudflare's (`shem-cloudflare/deploy`, found in
  the project's dependencies) and Wrangler's, which must be installed.
  Exit 2 a usage mistake (a module with its provider, one importing a
  Node module a Worker lacks, no module, no name, a config without the
  binding, Wrangler or shem-cloudflare missing, `--url`, `--provider`,
  `--outdir` without `--dry-run`, `--dry-run --temporary`); 3 the
  Worker did not start or Cloudflare was not reached; 4 Wrangler not
  signed in or refused; 1 another refusal of Wrangler's. `shem deploy`
  alone or with another word is a mistake naming `cloudflare` and
  `golem`; memory, SQLite and Cluster have no platform and name `shem
  serve`.
- **`deploy golem`** deploys the application's Golem component with
  Shem's Golem deploy (shem-golem's deploy library, `shem-golem/deploy`,
  found in the project's dependencies and called in process; `npm run
  deploy` in shem-golem runs the same) and prints the
  router's URL alone on stdout (`export SHEM_URL=$(shem deploy golem -L
  --yes)`). It does more than `golem deploy`: Golem keeps each agent on
  its revision and loads new code lazily (minutes, on Golem 1.6.1 on
  macOS), so the deploy holds the switch until each changed component's
  new revision has loaded (else switches back and forward), checks the
  revision, and moves Shem's actor agents to it. It needs the `golem`
  CLI (Golem 1.6) and shem-golem in the project. It generates the
  component from the module (without its provider): `golem.yaml`
  written once in the project, the user's from then on (its component
  in `.shem/deploy/golem`, the HTTP API deployment serving the router,
  `ShemHttp`), and `.shem/deploy/golem/` rewritten on every deploy (the
  Golem application, rooted there so the project's `package.json` keeps
  its `effect`; the entry hosting the module with shem-golem's
  `hostApp`; the module bundled with `Cli.app` alone; `effect` pinned
  to 4.0.0; the permission cards from its actors). `--entry <file>`
  deploys an entry of the user's as that component; a `golem.yaml`
  whose components have folders of their own is deployed as it is.
  `-L`, `-C` and `-E <env>` pass through to `golem deploy`
  and pick the environment the URL is read from (its `domain`, or its
  `subdomain` on the local server or cloud, path `/shem`);
  `--skip-agent-updates` leaves the agents on their revisions (said on
  stderr); `--drain-bound <s>` bounds the drain of a deploy across
  Shem's protocol (120 s by default; its callers get 503 `Deploying`
  meanwhile, decision 670); `--plan` runs `golem deploy --plan` only
  and prints Golem's plan; `--json` prints `{"provider":"golem","environment","url",
  "deployment","components","agents":{"moved","skipped","failed"},
  "held"}` (`window` when the fallback ran; `{"provider","plan"}` with
  `--plan`); `--target <name>` records the URL. It asks on a terminal;
  `--yes` skips that, and off a terminal is required. On the cloud,
  `SHEM_GOLEM_API_URL` and `SHEM_GOLEM_API_TOKEN` give the REST API the
  deploy uses (said when unset). Exit 2 a usage mistake (`-L`, `-C`,
  `-E` together, `--plan --skip-agent-updates`, a module with its
  provider, no `golem.yaml` or one without the router, `golem` missing
  or not 1.6, shem-golem missing, off a terminal without `--yes`, or a
  build that left a Golem Effect SDK other than the one Shem supports,
  2.0.5, as Golem 1.6.5's check may: both versions named, nothing
  deployed; or a `golem.yaml` that gives the environment no default
  for the deploy gate's secret, `shemDeploy`: the lines to add said,
  nothing deployed); 3 no
  Golem server answered (`golem server run`), or the application did not
  start on Golem (its Layer failed as the component initialized: said
  with why, at once; a deployment switched back from stays so, with the
  `golem deploy --revision` that switches forward); 4 credentials
  refused; 1
  the deploy failed (the earlier deployment current, with the `golem
  deploy --revision` that switches forward, then `shem deploy golem`
  again to move the agents), or an agent was left on its old code (each
  named, in `agents.failed`; the URL still printed), or the work in
  flight did not end within `--drain-bound` (each agent still in flight
  named with how long; nothing deployed).
- **`deployments golem [-L | -C | -E env]`** lists the deployments
  Golem keeps of a `golem.yaml` environment (Golem's REST API, through
  shem-golem's deploy library), newest first, one line each: the
  deployment revision (its id, which `golem deploy --revision` takes),
  when (or `-`), `current` on the current one, and its version label.
  `--json` prints an array of `{"id", "created", "current", "message",
  "revisions"}`, `revisions` each component's revision in it. It reads
  no module; a generated component is read where `deploy golem` roots
  it. Exit 3 Golem not reached, 4 credentials refused, 2 a usage
  mistake.
  **`rollback golem [to]`** makes an earlier deployment current
  (Golem's rollback, which loads nothing; `to` a deployment revision,
  default the latest before the current), then moves Shem's agents to
  it with the deploy's own move: each agent not on the component's
  revision in that deployment, newer or older, is updated to it
  (`--skip-agent-updates` leaves them). Across Shem's protocol it shuts
  the deploy's gate and drains before the switch (`--drain-bound <s>`,
  120 by default; a drain that does not end switches nothing, exit 1),
  and lifts the gate once the move has finished; `to` naming the
  current deployment finishes a move a rollback left when its process
  died after its switch (decision 674). It prints the deployment now
  current with `agents` (`moved`, `skipped`, `failed`, `undecodable`);
  `--dry-run`
  prints the one it would make current with `"dryRun": true`. It asks
  on a terminal; `--yes` skips that, and off a terminal is required.
  State is not rolled back: a moved actor whose snapshot the earlier
  code cannot decode is not hosted and answers `Unavailable`; the
  rollback asks each moved actor's `inspect` (which wakes it, its
  update applied first) and names each such actor on stderr and in
  `agents.undecodable`. Exit 1 Golem refused the switch, an agent was
  left, or an actor's state does not decode (each named), 2 a usage
  mistake, 3 Golem not reached, 4 credentials refused.
- **`deployments cloudflare`** lists the Worker's deployments (`wrangler
  deployments list --json`), newest first, one line each: the version
  it serves (its id), when (RFC 3339), `current` on the current one,
  and its message. `--json` prints them as an array of `{"id",
  "created", "current", "message"}` (`message` null when there is
  none; a split deployment adds `versions`, each id and percentage).
  **`rollback cloudflare [to]`** makes an earlier deployment current
  (`wrangler rollback <version> --message <m> --yes`) and prints the
  deployment now current as one such object (always JSON). `to` is an
  id as `deployments` prints it, or its start (four characters or
  more, naming one); left out, the latest deployment before the
  current that serves one version whole, as Wrangler picks.
  `--message` is the rollback's (default `shem rollback`); `--dry-run`
  prints the deployment it would make current with `"dryRun": true`
  and changes nothing. It asks first on a terminal (the Worker and
  the deployment); `--yes` skips that, and off a terminal is required.
  The Worker is `--name`, else the Wrangler config's name, else
  package.json's, as for `deploy`; neither command reads the module,
  so both work from a folder with only `wrangler.jsonc`. **State is
  not rolled back**: code goes back, every actor keeps its state, and
  each Durable Object takes up the earlier code when it next starts;
  an actor whose snapshot the earlier code cannot decode (its state
  Schema changed since) answers `Unavailable`, so moving back past such
  a change is not possible. `rollback` says so on stderr. Exit 2 a
  usage mistake (`to` naming no deployment, or the current one; no
  earlier deployment; off a terminal without `--yes`;
  `--skip-agent-updates`, which is for Golem; `--url`, `-H`,
  `--provider`, `--app`, `--target`; Wrangler or shem-cloudflare
  missing); 3 Cloudflare not reached; 4 Wrangler not signed in or
  refused; 1 the rollback refused (Cloudflare refuses one across a
  change of the Durable Object classes, which for Shem is only the
  first deploy's). There is no local form: Miniflare keeps no
  deployments. Memory, SQLite and Cluster have no deployments and
  name `shem serve`.
- **`mcp`** serves the application to a coding agent over MCP on stdio
  (Effect AI's `McpServer`, as `Mcp.serve`), until the client closes
  stdin (exit 0, the Layer's scope closed): `claude mcp add shem --
  npx shem mcp --allow-writes`. Generic tools, each a command with a
  fixed input: `list` and `describe` (with a module; `readOnlyHint`),
  and, only with `--allow-writes` (Shem cannot tell a read from a
  write), `call`, `trigger`, `create`, `submit` and `attach`; without
  it they are not listed, and one called by name is a tool error naming
  the flag. A target is `function`, or `actor`, `method` and exactly
  one of `key` (the constructor's argument as JSON) or `id` (`create:...`).
  A result's `structuredContent` is the answer with its `status`
  (`{"status":200,"result":2,"idempotencyKey":...}`; a stream
  `{"status":200,"elements":[...],"result":...}`; `create` `{"status":200,
  "key":...}`; `submit` `{"status":202,"receipt":...,"idempotencyKey":...}`;
  `trigger` with `at` adds its timer's reference as `timer`),
  the text content the same JSON; anything not done is `isError` with the
  wire's body and status (and `hint` on a 404), a mistake in the input a
  400, `{"unreachable":...}` for a `--url` not reached. A stream past
  `--max-elements` (default 1000) stops being read, interrupting the call
  (`"truncated":true`); a receiving method takes `elements`; a client's
  cancellation interrupts the call. In process (on `--provider`'s
  choice, for a module without its own) the Layer is built once
  and lives as long as the server (what `create` leaves lasts the
  session); over `--url` each tool is a request, and without a module
  `list` and `describe` are not offered. stdout carries only JSON-RPC;
  the application's logs (a crash logged on the host, decision 636, its
  own `Effect.log`) are `shem:` lines on stderr. Exit 2 a usage mistake
  at start (no module and no `--url`, `--max-elements` under 1,
  `--json`, `--idempotency-key`, `--at`), 3 the Layer failed (one
  line, before serving), 130 a signal. The inspection tools, read-only
  and offered with or without a module, are `actors` (`actor`, `limit`,
  `after`), `methods` (`actor`: `{"status", "actor", "methods"}`, the
  route's body; the `call` tool takes each as its `method`), `inspect`
  (`actor`, and `key` or
  `id`) and `calls` (`actor` with `key` or `id`, or `function`;
  `state`, `kinds`, `idempotencyKey`, `limit`, `after`), each its
  command's `--json` answer with its `status`; a router without an
  inspection verifier is a tool error, status 403, saying inspection is
  off. `events` (`actor`, `key` or `id`, `wait` seconds, default 5, at
  most 60, and `limit`) answers `{"status": 200, "events": [...],
  "waited"}`, the events that arrived within its wait.
- **`skill [--path]`** prints Shem's skill for coding agents,
  `skills/shem/SKILL.md` in this package (the
  [Agent Skills](https://agentskills.io/specification) format: front
  matter `name` and `description`, then a loop of `doctor`, `list`,
  `describe`, `serve` and `--url`, `actors`, `inspect`, `calls` and
  `events`, `call`, exit
  codes, `--json` and `output-schema`, `try`, `check`, `mcp`, and never
  deploying unless asked), byte for byte, so it matches the installed `shem`; `--path`
  prints its folder: `mkdir -p .claude/skills && cp -r "$(shem skill
  --path)" .claude/skills/` installs it for Claude Code, and `npx skills
  add jdegoes/shem` for other agents. It reads no module and calls
  nothing (exit 0; 2 an unknown flag). The website serves it at
  `/shem/skills/shem/SKILL.md`, listed in `llms.txt`. A test runs every
  command line of its examples against the test application and fails
  when a command is not mentioned in it, so each new command adds its
  line there.
- **Exit codes.** 0 done (a result, a receipt, a call sent, an actor
  created); 1 the call failed (an error, interruption or defect); 2 a
  usage mistake (the command line, 400, 404); 3 no application answered
  (it did not start, its Layer lacking an implementation too, `--url`
  cannot be reached or was lost, or the answer is not JSON); 4 not
  authorized (401, 403); 5 not supported here (501, or a Shem 405 to an
  inspection route); 6 (`try` only) every call was unavailable, nothing
  exercised; 130 a signal (0 for `serve`, whose normal end
  a signal is). A defect is said on stderr, never
  stdout.
- **`doctor [--json]`** checks the setup the next command would use,
  found the same way, one line per check, `ok`, `warn`, `fail` or
  `skip`, a fix under each warning or failure: `node` (24 or later),
  `config` (`$SHEM_APP`, `$SHEM_URL`, package.json's `"shem"`, the
  target), `module.found` (and by which rule), `module.loads` (a `.ts`
  module's `.js` specifiers named), `module.app`, `versions` (one copy
  of effect; shem's peer range; a provider package's effect pin),
  `layer` (built, then closed), `definitions` (each hosted or
  implemented, `Http.handler` starts), `provider` (memory warns; a
  SQLite store's file opens for writing; for a module without its
  provider, built over memory, the one `--provider` chooses, checked
  and not started: sqlite's store writable, not made, not held by a
  `serve`; cloudflare-local's packages installed; golem-local's CLI and
  server, then its missing component generation; a choice a command
  refuses fails), and with `--url`, `url` (a
  `GET /` answered 405 as Shem), `url.auth` (401 or 403 fails) and
  `url.definitions` (with a module: a create or call whose body is not
  JSON, 400 served, 404 not; nothing runs). With `--url` the Layer is
  not built. stdout is the report (`--json`: `{"ok", "checks": [{"id",
  "status", "message", "fix"}]}`); exit 0 if no check failed, 1 if one
  did, 2 for a mistake in its own command line.
- **`completion <shell>`** prints a completion script for `bash`,
  `zsh`, `fish` or `powershell` (`source <(shem completion bash)`;
  `shem completion zsh > "${fpath[1]}/_shem"`; fish's in
  `~/.config/fish/completions/shem.fish`): commands, flags, the shells,
  and files after `--app` and `@`. In bash, zsh and fish it completes
  targets too, from the module found as any command finds it: actors and
  `fn/<name>`, `null` for a singleton's key (no other key is guessed),
  then an actor's methods. That loads the module on each Tab but never
  builds its Layer or sends a request; a module that does not load, or
  not within half a second, completes nothing and prints nothing. The
  script is effect/cli's (`Completions.generate`) over the command tree,
  so a new command completes with its flags; it is the same for every
  application.
- **Limit.** A method or function that receives cannot be called yet
  (its body is NDJSON): with the module, `call`, `trigger` and `submit`
  refuse it
  (exit 2); with `--url` alone the deployment refuses the plain body
  (exit 1).

`shem` is built on Effect's `effect/cli` and runs on
`@effect/platform-node-shared` (`Cli.main`); `Cli.run(args, { app })`
runs a command line in process, over the `Console`, `Stdio` and
`ConfigProvider` services a test provides.

## Handlers

A handler takes one context object and returns its outputs, or
`{ state, do }` to change state too, or `undefined` to ignore the input.
It sees the state from before the turn. A turn is atomic: a handler that
throws (or an output that does not encode) changes nothing and is a
defect, and the invocation it belongs to ends as interrupted.
A reaction with any other key, such as `does` for `do`, is a compile
error, on the handler's line (for a one-turn method, where the actor's
config is given), and still that turn's defect at run time (decision
393).

| Handler | Hears | Context |
| --- | --- | --- |
| `start` | I was created | `argument` |
| `received` | (a method, a handled call) an element for me | `element` |
| `emitted.<call or mode>` | a call (or my mode) emitted | `element`, `key` |
| `response.<call or mode>` | a call (or mode) ended | `response`, `key` |
| `ended.<method>` | (actor) one I serve ended, not by me | `outcome`, `key` |
| `stop` | (not the actor) I am being removed: my last turn | `reason` |
| `methods.<method>` | (actor) a one-turn method was invoked | `caller` |

`start` runs once, when the machine is created (not when it is
restored), before any other handler of it. With a `state` declared, it
returns `{ state, do? }`: it is required when the state's type excludes
null. An actor's first state is worked out from it when the actor is
created (with no calls open and no ancestors), so an `on.start` that
throws, or a first state that does not encode, refuses the creation; a
method's or mode's state is null until its `on.start` runs. Every
handler also sees `argument` (a one-turn method's is the method's). A
machine without a `state` holds its argument: its handlers see no
`state`, and answer outputs only. `response` and `outcome` are `Exit` values; `key`
names a `Call.many` call (or the mode). A linked call's end is no
`response`: its machine ends with it. A **signal** is a fact the
runtime tells a machine about itself and its calls (it started, an
element arrived, a call emitted or ended, an invocation it serves ended,
it is stopping), named after Akka Typed's signals.

A handler that could never run is refused when the implementation is
built: `received` where nothing is received (a method that receives
nothing, a callee that emits nothing), an actor's own `stop` or
`received`, a `response` for a mode written as a Schema (it only holds
data, and never ends), an `on` key that is no handler, a record key that
is no part of a machine. (An `emitted` handler for a call that emits
nothing is let be, and never runs: on a slot typed as a union it is meant
for the member that emits.) Write an `emitted`, `response` or `ended`
table as an object literal: one held in a variable typed with an index
signature (`Record<string, H>`) is not checked at each key, as TypeScript
does not compare an index signature with optional properties, so a
handler typed for one call's response may hear another's. A one-turn
method's `argument` is its own (the method's), and `caller` its
invocation's handle.

The context also has `state`, `calls` (handles of my open calls),
`mode` (my current mode's `{ mode, state, handle }`, or undefined;
`state` is read-only, and absent for a mode that is a call), `serving`
(actor: handles of my open invocations, by method), `caller` (a method's
machine: my handle on the caller), `callee` (a handled call: my handle on
the callee), `provided` (what my ancestors provide), `self` (my actor's
id), `request` (`request.<call>(argument)`), `trigger`
(`trigger.<call>(argument)`), and the operations. A `Call.many` slot's
handles and each method's `serving` are records keyed by invocation id: a
handle read by a key that is not there is undefined, though TypeScript
types an index signature's read as present, so check one read by a key
before using it.

## Operations

| Operation | Effect |
| --- | --- |
| `request.<call>(argument, to?, { key }?)` | start a call (`to`: actor id) |
| `trigger.<call>(argument, to?)` | send to a call, and hear nothing back |
| `emit(v)` | emit an element (my `emits`, or my `emit` Schema) upward |
| `succeed(v)` | end my own invocation with its result |
| `fail(e)` | end my own invocation with an error (if it declares one) |
| `send(h, v)` | send an element to an invocation I made |
| `enter(mode, argument?, to?)` | switch to a mode (none if it takes none) |
| `emitFor(h, v)` | emit an element on another invocation I serve |
| `succeedFor(h, v)`, `failFor(h, e)` | end another invocation I serve |
| `interrupt(h)` | interrupt one I made (it goes: no `response`) or serve |
| `park()` | (a one-turn method) keep my invocation open past the turn |

A streamed call hears only what is emitted on its invocation after it
opens: an element emitted before it opened, to the invocations served
then, is not replayed to it. Calls reach an actor in no set order (see
[Requests inside actors](#requests-inside-actors)), even from one caller,
so a caller that must hear an element waits until the actor serves its
invocation (an answer the actor gives from `serving`), not for a while.

## Calls and modes

| Constructor | Meaning |
| --- | --- |
| `Call.one(x)` | at most one call at a time, started with `request` |
| `Call.linked(x)` | exactly one, lives and dies with me |
| `Call.many(x)` | any number, keyed by invocation id: fan-out |
| `Call.handled(F, { … })` | handlers of its own (inside one, many, linked) |

Each call sits under its own string literal key. For fan-out, one
`Call.many` slot holds any number of calls, each under its own key:

```ts
calls: { search: Call.many(Search) },
on: {
  start: ({ request }) =>
    ["tea", "milk"].map((q) => request.search(q, { key: q })),
  response: { search: ({ key, response }) => [] } // key names the call
}
```

A linked call starts with me, from `startWith`, a function of my
argument. `x` is a function's definition, an actor's method,
`Actor.create(D)`, or `Call.handled(F, { … })`: a call that hears its
callee's elements (`received`), may emit its own (`emit`), and ends
with its callee unless it ends first.

A machine's `modes` are what it is, not what it calls: exactly one
active at a time, or none, switched with `enter`. A mode is a Schema (a
mode that holds data; `Schema.Void` for one that holds nothing, entered
as `enter("idle")`), a function's or method's definition (a mode that
is a call: entering starts it, leaving interrupts it), or
`Mode.make({ argument, result, emit, state, calls, modes, next, uses, on })`,
a mode with behavior and calls of its own. Leaving a mode interrupts
its calls, so they never answer after it. A mode's response and elements
arrive at `on.response.<mode>` and `on.emitted.<mode>`; a mode and a
call may not share a name:

```ts
const desk = Actor.implement(Desk)({
  state: Schema.Struct({ log: Schema.Array(Schema.String) }),
  modes: {
    idle: Schema.Void,
    reviewing: Review,
    counting: Mode.make({ argument: Schema.Number, result: Schema.Number,
      on: { start: ({ argument, succeed }) => [succeed(argument * 2)] } })
  },
  next: { counting: "idle" },                      // counting ends: idle
  on: {
    start: ({ enter }) => ({ state: { log: [] }, do: [enter("idle")] }),
    response: {
      reviewing: ({ state, response, enter }) => ({
        state: { log: [...state.log,
          Exit.isSuccess(response) ? response.value : "failed"] },
        do: [enter("counting", 21)] }),
      counting: ({ state }) => ({ state: { log: [...state.log, "counted"] } })
    }
  },
  methods: {
    submit: ({ argument, enter }) => [enter("reviewing", { doc: argument.doc })],
    status: ({ mode, succeed }) => [succeed(mode?.mode === "counting"
      ? `counting ${mode.state}` : mode?.mode ?? "none")]
  }
})
```

- **Moving.** A mode cannot move its parent: it ends, and the parent's
  `on.response.<mode>` decides. `next` writes the usual moves in one
  place: `next: { awaiting: "thinking" }` enters `thinking` with the
  result; `next: { thinking: { answer: "idle", tool: "awaiting" } }`
  reads the result's `_tag` and enters that mode with its other fields.
  A mode that takes nothing is entered with nothing. `next` applies
  after `on.response.<mode>`, unless that handler entered a mode; a
  failure, an interruption or an unnamed tag moves nowhere. The types
  offer only modes whose argument takes what is passed.
- **Reading the actor.** A mode reads its actor's state through
  `provides` (the actor's, a function of its context) and `uses` (the
  mode's, the Schemas of what it reads), as the state is at each of the
  mode's turns: steering added while a step runs is read when it
  answers. A mode never writes its actor's state; it hands values back
  with `emit` and `succeed`.
- **Reading the mode.** `mode.state` is the current mode's state (what a
  Schema mode holds, a `Mode.make`'s state, or its argument if it
  declares none), narrowed by `mode.mode`.
- **Calling from a mode.** A mode requests only its own calls. One that
  must outlive it, or that every mode needs, is the actor's: the mode
  emits, and `on.emitted.<mode>` requests it.

`code/shem/test/modes.ts` runs an agent loop, a circuit breaker, a human
handoff and a document review written this way.

## Requests inside actors

```ts
calls: {
  wait: Call.one(Clock.methods.wait), note: Call.one(Clock.methods.note),
  price: Call.one(Price)
},
on: {
  start: ({ request, trigger }) => [
    request.wait(undefined, clockId),            // response: response.wait
    trigger.note({ text: "hi" }, clockId),       // fire and forget
    trigger.price({ item: "milk" })              // a function's, likewise
  ],
  response: { wait: ({ request }) => [request.price({ item: "tea" })] }
}
```

`request.<call>` starts the call declared under that name; a method's
call names its actor (`to`), and a `Call.many`'s takes `{ key }`.
`trigger.<call>` sends to the call declared under that name and hears
nothing back: a trigger names its call, as a request does (decision
380). The name fixes both what the types check (the call's signature,
and the actor's requirements, which read every call) and what the run
time sends (the definition that call holds, which is what the host
registers), so the two cannot disagree. (A trigger by definition,
`trigger(F)`, was checked by F's type alone: two definitions of one
union type passed for each other, and the run time sent to a function
no call declared, which no host had registered.) To trigger something,
declare it, as `note` and `price` above; to trigger one of the actor's
own methods, declare it too and pass `self`:

```ts
calls: { again: Call.one(Spin.methods.kick) },
methods: { kick: ({ self, trigger }) => [trigger.again(undefined, self)] }
```

The laws of `trigger.<call>`:

- it takes the calls `request.<call>` takes (a `Call.one` or `Call.many`
  of a function, a method or `Actor.create(D)`, surely there, not linked,
  of one definition; not a mode), with the same argument and, for a
  method, its actor's id; no `{ key }`, as nothing comes back to match;
- it sends the definition its call holds: a call typed as a union of
  signatures (`Fn.Fn<A | B>`) sends the one it holds, its argument fitting
  every member;
- nothing comes back: no `response` or `emitted` handler runs for it, and
  it takes no place in its call (`calls.<call>` is unchanged, and a
  `Call.one` with an open request may still be triggered);
- what it reaches is declared, so a triggered function is a requirement
  and a triggered method's actor type is among `Actor.permissions`.

Shem's one consistency guarantee is per actor: an actor runs one turn at
a time over its own state, so that state is consistent. Shem keeps no
order between messages: requests in flight at once, triggers and
`triggerAt` calls against calls, timers, triggered requests and replies
may arrive in any order, even from one sender to one actor. Each message
is applied at least once (once where a provider documents it), none is
lost, and a retry is deduplicated: a call of an actor's method runs at
most once per idempotency key, its retry within the callee's window
hearing the kept end, and one past it `Unconfirmed`
([Idempotency keys](#idempotency-keys)). Where order matters, let the
receiver's state say what comes next, or await one call before making
the next.

One stream is the exception (decision 462). The laws of what a caller
hears of one streaming call, on every provider:

- its elements in the order they were emitted, each exactly once (a
  `take(n)` keeps the first n);
- its end (result, failure or interruption) once, after the last
  element emitted before it: an element that arrives late is waited
  for, not dropped;
- nothing after the end (no `emitted` handler runs after `response`);
- a call re-run after a restart is heard as one run (its elements and
  end), or ends interrupted (decision 411);
- an end the caller's side makes (its own interruption of the call, a
  provider's interruption when the caller is taken as gone or the run
  it heard is lost) is heard at once, and what was still to come of
  the stream is not heard.

Providers carry each element's index in its stream and, on its end, how
many came before it; the receiver puts them in order and holds the end
until they are in. Elements a caller sends to a request that receives
are another direction: one that reaches it after the callee ended is
dropped.

State saved by an earlier version of Shem is not supported. Shem has no
deployments to carry over, so no provider reads what an earlier version
wrote: an actor's snapshot, a call or receipt record, or an inbox from
before decision 462, which has no numbering; Cluster's run marks under
`~run/` from before ticket 31; and so on. Start a provider's store
afresh after upgrading.
A triggered request's argument is encoded through the Schema of the
definition its call holds. One that does not encode is a defect, and
only that request is dropped.
Creating is a call too: `Call.one(Actor.create(Counter))`. A request to
a `one` slot holding an open call, or under a `Call.many` key that holds
one, in the same turn or a later one, replaces it: the earlier call is
interrupted (its callee hears so, if it was sent) and its `response`
runs with the interruption, before the new call opens. Every request a
machine makes gets exactly one `response`, so a machine counting its
answers never waits for one that cannot come (decision 385).

## Patterns

A schedule that starts itself: an actor's `on.start` runs once, when it
is created (not when it is restored), and each wait is a durable timer:

```ts
const Ticker = Actor.define("ticker", { make: { every: Schema.Number },
  methods: { ticks: { result: Schema.Number } } })
const ticker = Actor.implement(Ticker)({
  state: Schema.Number,
  calls: { wait: Call.one(Timer.Sleep) },
  on: {
    start: ({ argument, request }) =>
      ({ state: 0, do: [request.wait({ millis: argument.every })] }),
    response: { wait: ({ state, argument, request }) =>
      ({ state: state + 1, do: [request.wait({ millis: argument.every })] }) }
  },
  methods: { ticks: ({ state, succeed }) => [succeed(state)] }
})
```

An approval: the invocation waits (a method's machine with no handlers
stays open), and another method ends it with `succeedFor`:

```ts
const Approver = Actor.define("approver", { methods: {
  approve: { argument: { what: Schema.String }, result: Schema.Boolean },
  decide: { argument: { yes: Schema.Boolean } } } })
const approver = Actor.implement(Approver)({ methods: {
  approve: Method.implement(Approver.methods.approve)({}),
  decide: ({ serving, argument, succeedFor }) =>
    Object.values(serving.approve).map((h) => succeedFor(h, argument.yes)) } })
```

A one-turn method may do the same with `park()` (decision 348): its
invocation then goes on exactly as `Method.implement(m)({})` would hold
it. Its handle is in `serving[m]`, a later turn ends it or streams to it,
and an end the actor did not make (its caller interrupting) is heard by
`on.ended[m]`. The turn that parks may change state too, so a call can
be parked and remembered at once (batching, coalescing, rate limits):

```ts
approve: ({ state, argument, caller, park }) =>
  ({ state: { ...state, [caller.id]: argument.what }, do: [park()] })
```

Parking and ending one invocation in one turn is a defect; the end
stands. A parked invocation is durable, as a method's machine's is.

A handle kept in state takes its Schema from its definition
(`Fn.incomingSchema(Approver.methods.approve)`, or `Fn.outgoingSchema(d)`
for one a caller holds): a bare `{ id }` is not a handle, so `succeedFor`
checks the result against the method it belongs to. A handle holds its
method invariantly: it does not widen to another signature (a list of
callers of several methods keeps each method's handles apart). A machine
may end, or interrupt, a handle its ancestors hold.

Handlers are pure: the engine may run one more than once for a turn (to
replay after a restart; a turn as it happens runs it once, its one
reaction giving both the outputs and the new state, ticket 522), so side
effects belong in functions, which run outside the turn and are not
replayed (a request is delivered at
least once, so a function with side effects uses its idempotency key).
Calls to other actors by id are not requirements (an actor
may live in another process or component); an actor type that is never
hosted holds its wires, and the provider warns.

## Two forms

An actor's interface has a **message form**, the union of its messages,
and a **method form**, a record; each message carries its method's
signature, so the two translate losslessly. `Actor.messages(D)` gives the
message constructors; a client has both forms (`Actor.messageClient`,
`Actor.methodClient`).

## Checked at compile time

Every type is inferred from values. The compiler rejects:

- a wrong argument, element, result or error type, and a misspelled key
  in a definition;
- `fail` on an invocation that declares no error;
- a request to an actor's method without an actor id, or with the id of
  another actor; a function request with an id;
- a missing `startWith` for a linked call, or a wrong one;
- a `calls` record (or `modes`) whose keys are not all
  string literals: a pattern, a number, `string`; use `Call.many` for
  any number of calls;
- a mode and a call of one name (both key `on.response` and
  `on.emitted`);
- a key `__proto__` in a `calls` record, `modes`, a `uses`
  record or an actor's methods (an object literal takes it as the
  record's prototype, not an entry);
- a `uses` that the child's ancestors do not provide;
- an output not built by an operation;
- running a program whose actors need a function or actor that is not
  available (by definition: a different definition of the same name does
  not count, for actors as for functions; two definitions of one function
  name merged into one Layer leave only the last, so a client or an actor
  of the other is refused when it calls; Cloudflare and Golem host that
  name as unimplemented; but two definitions of one name, one a subtype
  of the other (a narrower argument, result, error or constructor), are
  told apart only when it runs: the narrower passes for the wider, and a
  union of the two reads as the wider), or
  without a provider;
- hosting two implementations of one actor type (the second would never
  run; a different definition under a hosted name is also refused when
  the Layer is built);
- a request or a trigger to a call that is not declared
  (`request.<call>` and `trigger.<call>` name a key of `calls`);
- a provider's `host` (Cloudflare, Golem) whose actors call a function
  its `functions` Layer does not implement, or (Cloudflare, where every
  actor type is hosted together) create or call an actor type it does not
  host;
- an `Actor.Implementation<D, ST, S>` annotation on an implementation
  whose methods' machines request things (it would
  erase them; name the methods' type, or drop the annotation). A helper
  taking any implementation of `D` bounds it by `Actor.AnyImplementation<D>`
  and keeps its argument's type (as an annotation, `AnyImplementation`
  says nothing of the requests: hosting it requires what no Layer
  provides);
- a linked call that is not a request (`Call.linked` of a mode or a
  method's machine), or a mode that is a method's machine (also refused
  when built);
- a policy on a streaming function (through a helper generic over the
  signature, `Fn.implement` refuses it when called), or a retry schedule
  written for another error type than the function's;
- a Schema that needs services to decode or encode, in a definition or an
  implementation (state, decision, emit, mode): values cross the wire, the
  store and the log synchronously. A Schema annotated `Schema.Schema<T>`
  says nothing of its services and is refused too: annotate
  `Schema.Codec<T, E>`, and a helper takes its Schema as
  `Schema.Codec<A, I>` (no services, value type `A`);
- a function given where an actor's method is expected, or a method where
  a function is (`Fn.implement`, `Fn.client`, `Http.handler`, `Actor.tool`);
- a request or trigger to a method whose `to` names another actor type,
  or none the types know (`ActorId<string>`, as a handled call's or a
  mode's `self`; a method's machine's `self` names its actor's type, so
  it is taken). When the method's actor is defined with a name typed
  by a pattern (`` `a14.${string}` ``), which names a family of actor
  types, the id must carry a definition with that method (as
  `Actor.idFor(D)` and `Actor.Id<N, typeof D>` do); an untyped id, which
  could name another type in the family, is refused (decision 385);
- a `state` that is not a Schema, a `state` Schema without an `on.start`
  that gives the first state (unless null is one of its values: the state
  is null until a handler sets one), and a state answered by a machine
  that declares none (it holds its argument);
- a response treated as a success before it is narrowed to one
  (`response.value` reads only after `Exit.isSuccess(response)`);
- `succeed` at the actor itself (it has no invocation to end), and a
  handle (`caller`, `callee`) a node does not have;
- a `uses` that the actor does not provide, for its calls and its
  methods' machines alike;
- a function named `shem.…` or `create:…` (Shem's own names; a generic
  helper's name is not known there, so `Fn.define` refuses it when it
  runs);
- hosting what `Actor.implement` did not make (an object naming a
  definition, a spread copy, or one implementation relabelled with another
  definition: refused when built too; the limit: a copy made by
  `Object.assign`, typed as an intersection, is refused only when built),
  and a union of implementations (only one of
  which would be hosted: it provides neither); hosting one actor type
  twice is a requirement no Layer provides, so the program does not run;
- an implementation's method key that names no method (and, when the
  implementation is built, an `on.ended` handler for a name that is no
  method: it would never run; a one-turn method's parked invocation is
  heard there, decision 348).

Generic helpers (a function generic in a name, say
`Harness.named(name)`) get the same checks, decided once the helper is
used, with one limit: TypeScript cannot tell whether a name constrained
only as `string` is another name in the list, so the duplicate checks
(an actor type hosted twice, a tool name used twice) do not reduce.
Constrain such a name to a pattern of its own (`` `reviewer.${string}`
``) and they do. In a helper, `request.<call>` and `trigger.<call>`
name their call, so a generic name does not hide it. A helper
generic over a whole signature (`<Sg extends Fn.Signature>(f: Fn.Fn<Sg>,
…)`) takes a request's arguments as `...args: Fn.CallArgs<Sg>` and
passes them on (`request.s(...args)`, or `enter` of a mode that is a
call), and a linked call's start as `start: Fn.StartOf<Sg>`: whether the signature
is a union or a method is undecided inside it, so an argument typed
`Sg["argument"]` fits neither, while these are checked where the helper
is used. Nor is it known there to answer one value (it may stream), so
its client has no `trigger` or `triggerAt`.
Likewise, evidence is keyed by a definition's name: definitions whose
names are not one literal (a runtime `string`, or a union such as `c ?
"a" : "b"`) share it, so one's implementation satisfies another's
requirement in the types. Give definitions literal names, or patterns of
their own. A helper whose function (or actor) name is generic awaits it
with `Call.one` or `Call.many`, not as a mode, where
TypeScript does not decide the `provides` check. A definition typed as a
union (`c ? D1 : D2`, `Fn<A | B>`) is one of them at runtime: its
clients, constructors and messages offer only the methods every member
has, and take arguments fitting every member; `Actor.fromId`,
`Invocation.attach`, `Actor.tools`, `Actor.methodClient` and
`Actor.messageClient` give nothing for one (an id or call fit for one
member would go to the other); through a helper generic over a whole
definition, `fromId` and `Invocation.attach` require what no Layer
provides and the clients are `never`, while `Actor.tools` and
`TestRuntime.messageClient` applied there are not checked;
`TestRuntime.invoke`, `send` and `provide` refuse a union signature, and
so refuse a helper generic over a whole signature; `TestRuntime.invoke`
takes a void argument written out (`undefined`). `TestRuntime`'s
`create`, `messageClient` and `invoke` keep no actor types in their
types, so they refuse when given, and again when a constructor or client
taken earlier is used, naming it, another definition of a registered
actor type's name (one of the same meaning is taken), as a provider's
clients do; `register` and `provide` refuse a function implementation
of another definition of a name a registered actor requests, whichever
comes second, as a provider's `host` does. Between actors, TestRuntime
decodes what crosses through the receiving side's own Schemas, as a
provider's host does: a child naming another definition of the
callee's name hears an end that does not decode as interrupted, an
element that does not decode is dropped, and a creation's argument is
decoded through the registered definition's constructor (one that does
not decode starts nothing; calls to its id end interrupted). A method
chosen by a key typed as a union (`c[k]()` with `k: "a" | "b"`) may be called
without an argument when any of those methods takes none (TypeScript
calls a union of functions with the fewest arguments any takes): give
the argument. A helper
generic over a whole actor
definition names its parts (`<N, C, M>(d: Actor.Definition<N, C, M>,
argument: C)`) to pass a constructor argument.

A call typed as a union (`c ? Call.one(G) : Call.many(G)`), or an
optional one, is read member by member: a `startWith` must fit every
linked member, `response` handles any unlinked one, and handlers see
every member's handle. `request`, `trigger` and `enter` take a call only
when it is surely one call awaiting requests: not optional, never linked,
and its members one definition (`Call.one(c ? G : H)` is not).

TypeScript prints the whole type it was checking, so an error can run to
hundreds of characters; its last lines say what is wrong:

- `"sell" is not assignable to type "buy"`: a `Method.implement` built
  for another method.
- `Property 'price' does not exist on type 'Requests<…>'` (or
  `'Triggers<…>'`): declare the call in `calls`, surely there, not
  linked, of one definition (a trigger names its call, as a request
  does).
- `modes: x is also a call's name`: give the mode another name.
- `FnAvailable<"price", ...>` (or `ActorAvailable`) is not assignable to
  `never`: provide that implementation where the program runs.
- `"reslt" is not a key here (a misspelling?)`: a key a definition does
  not have (in an actor's method, TypeScript's own "Did you mean to
  write 'result'?").
- `"nxt" is not a method of counter`: an implementation's method key the
  definition does not have.

Calls computed at runtime from values (as the loop harness's tools
are) are beyond the static slot types: such an implementation is written
against the dynamic level, and its type, declared by hand, still carries
its requirements. A `uses` keyed by a template-literal pattern (`cfg${string}`)
is read as using nothing (TypeScript's inference drops such an index
signature); key it by `string`, or by its literal keys.

## The foundation

`import * as Core from "shem/core"`: `Core.callee` and `Core.caller`
take `decide` (returning a decision with a `decision` Schema), `evolve`
and `outputs`. The handler API compiles to it: its decision is a `HandlerRun`
(the handler and the input), whose codec is derived from Schemas the
actor already has. Its outputs reach other nodes by definition,
`request(F)(argument)` and `request(id).m(argument)`; a request no child
awaits is sent with `.trigger()`. A function so triggered must be
declared by a call that holds that one definition for sure, and F's own
type must not be a union (decision 380): a call typed as a union holds
one member at run time, which may not be F.

## Cleanup in Effect generators

In Effect 4, a `yield*` in `Effect.gen` whose effect fails, dies or is
interrupted abandons the generator: the fiber does not resume it. A
JavaScript `finally` around that `yield*` therefore does not run, and a
`catch` does not catch the failure:

```ts
Effect.gen(function* () {
  try { yield* Effect.fail("boom") }
  finally { release() }   // never runs
})
```

Cleanup that must happen (a counter, a flag, a lock, a resume, a
restored global) belongs to Effect, which runs it on success, failure
and interruption alike:

```ts
Effect.fail("boom").pipe(Effect.ensuring(Effect.sync(release)))
Effect.fail("boom").pipe(Effect.onExit((exit) => Effect.sync(() => release(exit))))
Effect.scoped(Effect.gen(function* () {
  yield* Effect.acquireRelease(acquire, () => Effect.sync(release))
  yield* Effect.fail("boom")
}))
```

A failure to handle is `Effect.catch` or `Effect.matchCause`, not a
`catch` block. `test/gen-try.ts` pins both halves: the `finally` and
`catch` skipped when the yielded effect fails, dies or is interrupted;
`ensuring`, `onExit` and `acquireRelease` run.

The gen-try gate, `test/gen-try-gate.mjs`, run first by the `npm test`
of the core, Cluster, Cloudflare and Golem (on its `src`), fails on a
`try` in a generator that has a `catch` or `finally` and a `yield*` in
its `try` block (or a `finally` after a `catch` that yields). A `try`
whose `catch` or `finally` is only for synchronous throws between the
yields may stay when its line, or the line above, says why:

```ts
// gen-try: the catch is for decode's synchronous throw; Effect.exit never fails
try { value = decode(raw); exit = yield* Effect.exit(effect) } catch (e) { ... }
```

A `yield*` inside a nested function, a `try` with only synchronous code,
and `async` functions are not flagged. Run it on a folder with
`node test/gen-try-gate.mjs src test`.

## Names

The names follow a few rules, so one can be guessed from another:

- A definition is a noun in PascalCase (`Workspace.Workspace`,
  `Harness.Harness`, `Model.Step`); its implementations are named by what
  backs them (`Workspace.sandboxed`, `Workspace.files`, `Harness.loop`,
  `ClaudeAgent.harness`, `Model.languageModel`, `Model.scripted`). An
  implementation that takes options is a function; one that does not is a
  value.
- A Layer of a service named by its backing: plainly where the module
  has one such service (`Budget.memory`), with the service's name where it
  has several (`ShemProvider.memoryStore`, `sqliteStore`;
  `ClaudeAgent.memorySessions`, `storeSessions`). The provider itself is
  `ShemProvider.memory` or `.persistent`. A module that is itself one
  backing (an adapter) names its Layer `layer`, or after what it provides:
  `WorkspaceLocal.layer(root)`, `ClaudeAgent.layer(query)`,
  `Http.provider(url)` (and, in `code/shem-cluster`,
  `ShemCluster.provider`).
- A list as the only argument is variadic (`Http.handler(A, B)`,
  `Fn.toolkit(F, G)`); beside other arguments it is an array
  (`Cli.app([A, B], layer)`, `ShemProvider.remote({ actors: [A] })`).
- Ending an invocation: `succeed`/`fail` for my own, `succeedFor`/`failFor`
  for one I serve; `emit`/`emitFor` likewise.

## Modules

| File | Contents |
| --- | --- |
| `Fn.ts` | `define`, `implement`, `andThen`, `orElse`, `intercept`, ... |
| `Actor.ts` | `define`, `implement`, `fromId`, `fn`, `taggedUnion`, ... |
| `Call.ts` | `one`, `linked`, `many`, `handled`: what a machine calls |
| `Method.ts` | `implement`: a method's machine, lasting many turns |
| `Mode.ts` | `make`: a mode with behavior of its own |
| `ShemProvider.ts` | `memory`, `persistent`, stores, `host`, `remote`, ... |
| `Meta.ts` | provider metadata, extended by declaration merging |
| `Provider.ts` | the provider SPI (`shem/provider`) |
| `WorkspaceMemory.ts` | the just-bash adapter (`shem/workspace-memory`) |
| `WorkspaceLocal.ts` | the local-directory adapter (`shem/workspace-local`) |
| `WorkspaceRemote.ts` | a sandbox over HTTP (`shem/workspace-remote`) |
| `Workspace.ts` | the Workspace actor and its `Sandbox` functions |
| `Model.ts` | `Model.Step`, entries, Effect AI and scripted models |
| `Harness.ts` | the `Harness` definition and `Harness.loop` |
| `ClaudeAgent.ts` | `Harness` over the Claude Agent SDK |
| `Idempotency.ts` | idempotency keys in context, and their derivation |
| `Invocation.ts` | receipts and re-attaching to submitted invocations |
| `Timer.ts`, `Policy.ts`, `Budget.ts` | timers, retries and timeouts, budgets |
| `Http.ts` | a fetch handler over actors; a client; webhooks; OpenAPI |
| `Cli.ts` | the `shem` command (`shem/cli`): `Cli.app`, `Cli.run`, `Cli.main` |
| `cli/*` | `Cli.ts`'s modules, one per command; the tree in `cli/root.ts` |
| `Mcp.ts` | MCP both ways, through Effect AI |
| `internal/tools.ts` | tools: one descriptor, for harnesses and Effect AI |
| `index.ts`, `core.ts` | the main and foundation entry points |
| `node.ts` | `shem/node`, Node only: `longFetch` (`internal/fetch.ts`) |
| `internal/*` | exported only so declarations can name types; not API |
| `internal/function.ts` | signatures, handles, outcomes |
| `internal/actor.ts` | actor definitions, methods, actor ids |
| `internal/node.ts` | child actors, inputs, operations, checks |
| `internal/implement.ts` | the handler API |
| `internal/engine.ts` | the pure engine and the log's Schema codecs |
| `internal/forms.ts` | message and method forms, calls |
| `internal/bounds.ts` | the bounds on what callers and callees hold |
| `internal/runtime.ts` | the deterministic runtime (`TestRuntime`) |
| `internal/launch.ts` | availability, hosting, remote, clients |
| `internal/requirements.ts` | requirements computed from implementation types |
| `internal/registry.ts` | the untyped registry |
| `internal/path.ts` | actor keys as URL path segments; JSON Schema refs |
| `internal/openapi.ts` | `Http.openApi`'s document; JSON Schemas; examples |

Run `npm test` and `npm run properties` in `code/shem`. Both run their
files side by side through `test/run.mjs` and `test/run-file.mjs`,
under a CPU budget (`SHEM_TEST_WIDTH`; `1` runs them one at a time),
each in a temporary folder and a block of ports of its own, checked
against `test/manifest.json` (how many `ok` lines each prints, its hang
deadline, its measured times). A hang, a wrong count or a file left
behind fails the suite, and every failure is reported, with its whole
output kept on disk past the run, outside every temporary folder
(`~/.shem-test-failures`, or `SHEM_TEST_FAILURES`; the summary names
it, `kept: <path>`). `code/README.md`
says more.
