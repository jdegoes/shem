---
title: Golem
description: Run Shem actors and functions as Golem agents inside a component built with the Golem Effect SDK, recovered by Golem itself.
---

The Golem provider runs Shem actors and functions inside a Golem component
built with the Golem Effect SDK. Each actor becomes a Golem agent, and
Golem's own recovery and retries keep it durable. It lives in
`shem-golem`, as a Golem application.

```ts title="src/main.ts"
import { host } from "./shem-golem.js"
import { counter, desk, price } from "./app.js"

host({ actors: [counter, desk], functions: price })
```

An application module without its provider (`Cli.app(definitions,
implementations)`, as `shem init --provider golem` writes) needs no
entry of its own: `shem deploy golem` generates the component from it
and deploys it.

## Deploying an application module

`shem deploy golem` writes `golem.yaml` in the project once (yours from
then on: the app, environments `local` and `cloud`, one component in
`.shem/deploy/golem`, the HTTP API deployment that serves the router)
and, on every deploy, the component in `.shem/deploy/golem/`:

```text
.shem/deploy/golem/
  golem.yaml        includes ../../../golem.yaml and cards.yaml
  cards.yaml        permission cards, from the module's actors
  package.json      effect 4.0.0, the Golem Effect SDK, its build tools
  src/main.ts       hostApp(application): host({ actors, functions,
                    http: "/shem", cleanup })
  src/app.bundle.js the module, bundled with Cli.app alone
```

```ts title=".shem/deploy/golem/src/main.ts"
import application from "./app.bundle.js"
import { hostApp } from "<shem-golem>/src/app-host.js" // its path in node_modules

hostApp(application)
```

`hostApp` (shem-golem's `src/app-host.ts`) reads the module's actors
and functions from its Layer, with a provider that collects them, and
hosts them as `host` does, with the router at `/shem`, the helper
agents' cleanup from the component's environment, and the inspection
routes open to `SHEM_INSPECTION_TOKEN` when the environment sets it. A
module whose Layer includes its provider is refused.

The Golem application is rooted in `.shem/deploy/golem/`, not in the
project, because Golem's build manages its root's `package.json` (it
pins `effect` to 4.0.0 there and adds its build tools): your project
keeps its own `effect` (the `shem` command needs 4.1). The module is
bundled first so that only `Cli.app` from `shem/cli` reaches the
component: the rest of the command line is Node's, which Golem's
JavaScript runtime does not have. Run other `golem` commands for the
application with `-A .shem/deploy/golem/golem.yaml`. With `--entry
<file>`, your own entry is deployed as that component instead (no
cards are generated for it); a `golem.yaml` whose components have
folders of their own is deployed as it is.

## Running a module locally: golem-local

`shem --provider golem-local` runs the same module on a local Golem
server, for any command that runs an application (`call`, `create`,
`submit`, `attach`, `trigger`, `serve`, `check`, ...):

```sh
shem call counter '{"start":0}' next --provider golem-local \
  --golem-server http://localhost:9881
# 1
```

It generates the component as `shem deploy golem` does, into
`.shem/local/golem/` with a standalone `golem.yaml` (the app
`<name>-local`, so it never touches the deploy's), deploys it with
Shem's Golem deploy and sends each request to the router. With
`--golem-server` the running server keeps its agents between commands;
without it a throwaway server is started on free ports for the command
and stopped after it, keeping nothing. Building and deploying take tens
of seconds or more, so `shem serve --provider golem-local` is the way to
make many calls. See the
[command line](/docs/guides/cli/#choosing-the-provider---provider).

## How Shem maps onto Golem

Golem runs one invocation per agent at a time and recovers agents itself:

| Shem | Golem |
| --- | --- |
| an actor (definition `D`, id key `k`) | agent `Shem<D>` with id `{ key: k }` |
| one input to an actor | a `deliver(wire)` invocation that never blocks |
| the actor's state and routes | the agent's snapshot (every invocation) |
| a request to another actor | a trigger of its `deliver` |
| a function call | a `ShemFunction` worker agent, answering by trigger |
| a timer (`Timer.Sleep`) | a waker's sleep; a scheduled `deliver` backs it |
| a call from outside | a `ShemCall` waiter agent awaiting a Golem promise |
| a streaming method, from outside | `ShemCall.stream`, live |
| a call through the HTTP router | a pool `ShemInbox`, keyed by call, polled |
| a submitted call (its receipt) | a kept `ShemInbox`: its elements and end |
| a function's `triggerAt` | a scheduled invocation of a new `ShemFunction` |
| a timed call through the router | a `ShemTimer` agent; its `fire` scheduled |
| a helper agent whose call ended | deleted through Golem's REST API |
| `Budget` | quota tokens |
| an actor in another component | the same agent shape, reached by name |
| recovery, retries | Golem's own |

## Hosting

`host` takes:

| Option | Meaning |
| --- | --- |
| `actors` | the actor implementations this component hosts |
| `functions` | a Layer implementing every function the actors call |
| `scope` | this component's name among several hosting Shem |
| `http` | a mount path (say `/shem`) for an HTTP router |
| `cleanup` | Golem's REST API (URL and token), to delete helper agents |
| `remote` | definitions of actor types other components host |
| `inspection` | the inspection routes' verifier, or a function giving it |

Behind `inspection`, the router lists a type's actors
([`shem actors`](/docs/guides/cli/#live-actors-shem-actors)) and shows
one ([`shem inspect`](/docs/guides/cli/#one-actor-shem-inspect)). It
shows one by a read-only method of the actor's agent, asked only once
Golem's agent metadata says the agent exists, so a key never created
makes no agent; each inspect is an invocation, an entry in the agent's
oplog. The listing reads Golem's REST API (`cleanup`): one
`workers/find` listing per request, paged, each actor with its
`created` time (Golem's `createdAt`; Golem keeps no last-active time).
[`shem calls`](/docs/guides/cli/#what-is-kept-shem-calls)
(`GET /?calls`) lists the calls the router's component keeps as
agents, found the same way: receipts (each one's inbox, running or
ended), and calls at a time made through the router (each one's
`ShemTimer`, until it fires or is cancelled); triggers waiting in an
actor's invocation queue (`triggered`, with their idempotency keys),
read from the oplog of each actor agent Golem's metadata says has
invocations queued; and, for one actor, the invocations it serves. Not
listed: an actor's own timers (`shem inspect` shows them) and a
`triggerAt` made inside an agent. Listing agents is an administration
API: Shem uses it only behind the inspection gate, never when it
delivers a call.
[`shem events`](/docs/guides/cli/#as-it-happens-shem-events)
(`GET /?events`) answers 501: the router has no stream of its agents'
events. Each actor's agent's oplog records each wire delivered to it
(its `deliver` invocations) and each end it hands its caller, and
`shem events <actor> <key> --golem` follows one actor's through `golem
agent oplog` on its agent (the words after `--` passed on: `-L` for a
local server). It finds no agent: it names the one agent from the
actor's id. No log line is written per call: one would grow an
agent's oplog with every request.
[`shem history`](/docs/guides/cli/#turn-by-turn-shem-history) reads
an actor's turns from its agent's oplog: the router's `GET
/<actor>/<key>/history` reads it through Golem's REST API (`cleanup`'s
credentials, paged, never aborted), only
once Golem's metadata says the agent exists (a key never created is
404 and makes no agent; 501 without `cleanup`), and maps each wire it
applied (its `shem-event` line, its value from the `deliver` that
carried it) and the snapshot taken after each invocation (the state
after). `shem history <actor> <key> --golem` reads the same oplog from
outside through `golem agent oplog`.
[`shem cancel`](/docs/guides/cli/#cancelling-a-submitted-call-shem-cancel)
(`POST /<actor>/<key>/<method>/receipts/<handle>/cancel`) interrupts a
submitted call with Shem's own interruption, as a caller that goes away
does, not Golem's `cancel-invocation` (which cancels only an invocation
not yet started): the router reads the call's `ShemInbox`, interrupts
the invocation in its actor, and answers once the inbox holds its end.
It finds no agent: the inbox is named by the receipt's handle.

A timed call through the router (`Trigger-At` on an actor's method or
`/fn/<name>`) is kept by a `ShemTimer` agent of its own, named by the
timer's id (`t-` and a UUID): the router arms it with the call and has
Golem schedule its `fire` at the time, and answers 202 with the timer's
reference as the body and the id in `Shem-Timer`. At its time `fire`
forwards the call (to the actor's agent, or a new `ShemFunction`), up
to two scheduler rounds, about 4 s, late. [`shem timers
cancel`](/docs/guides/cli/#cancelling-a-timed-trigger-shem-timers-cancel)
(`POST
/<actor>/<key>/<method>/timers/<id>/cancel`, `POST
/fn/<name>/timers/<id>/cancel`) asks that agent to `cancel`. Golem runs
one agent's invocations one at a time, so a cancel and the firing never
overlap: `{"cancelled":true}` marks the timer cancelled in the agent's
durable state, and its `fire` then forwards nothing, after any restart;
`{"cancelled":false}` when it fired, was cancelled before, never
existed, or belongs to another target. The law holds: after `true` the
call never runs; after `false` it ran, runs or never existed. It finds
no agent: the reference names it. Not yet on Golem: a reference made
by `triggerAt` inside an actor or a function's worker cancels nothing
(`{"cancelled":false}`; those timers stay the actor's scheduled
`deliver` or the worker's scheduled `run`), and is not listed by
`shem calls`.

`host`'s types check that `functions` implements every function the
actors call and needs at most Golem's host services and Shem's provider.
Actors they create may live in another component.

Each function call runs in its own `ShemFunction` worker agent, so the
`functions` Layer is built per call: keep state in actors or Golem
services, not in a function's Layer. A call whose Layer fails to build
runs nothing: it ends interrupted, and the failure is logged.

A function's implementation uses the whole client API in its worker
agent, as on every other provider: it calls and creates actors, calls
other functions (each in a worker of its own), submits and re-attaches,
and triggers. Give it the definitions it reaches with
`ShemProvider.remote`; they resolve against what the component hosts,
lists in `remote`, or serves in `functions`.

```ts
const report = Fn.implement(Report)(({ start }) => Effect.gen(function* () {
  const c = yield* Actor.create(Counter)({ start })
  const receipt = yield* c.next.submit()
  return yield* Effect.flatMap(Invocation.attach(Counter)(receipt), (call) => call)
})).pipe(Layer.provide(ShemProvider.remote({ actors: [Counter] })))
```

A function's `triggerAt`, made in an implementation running in a worker
agent, is kept as on memory and SQLite: it becomes a Golem scheduled
invocation of a new worker agent, which runs the call at its time
through the implementation the caller saw (built in the same Layer,
intercepted or not), with the caller's idempotency key. Golem keeps the
schedule and the worker until the call has ended, so the caller's agent
being deleted, or the worker interrupted mid-run, loses nothing.

```ts
const plan = Fn.implement(Plan)(({ at, n }) =>
  Effect.as(Fn.client(Note).triggerAt(at, { n }), "planned")
).pipe(Layer.provide(note))
// Note runs at `at` in its own ShemFunction agent, once, with plan's key
```

## Callers outside

Golem's CLI invokes actors through a `ShemCall` agent. It is a surface
for debugging, not a client: it cannot pass an idempotency key, interrupt
a call, or send elements. Shem's clients are Effect code, inside the
component or through the router.

```sh
golem agent invoke -L 'ShemCall("c1")' \
  invoke counter 'arg:{"start":5}' next ''
# "{\"_tag\":\"Success\",\"value\":6}"
golem agent invoke -L 'ShemCall("c2")' \
  stream ticker 'arg:' count '{"to":3}'
# one line per element as it arrives, then the exit
```

With `host({ ..., http: "/shem" })`, the `ShemHttp` router serves Shem's
HTTP routes (`POST /shem/<actor>/<key>/<method>`). Deploy it in
`golem.yaml`. Effect code anywhere then calls the actors through
`Http.provider(url)`.

The router answers as `Http.handler` does:

- An `Idempotency-Key` header becomes the invocation's key.
- A streaming method's elements arrive as NDJSON, each as it is emitted.
  A durable agent's stream does not pass to a router, so the router polls
  an inbox agent for them: one of a fixed pool of 16 per component,
  made by `npm run deploy` and moved to each new revision by it, each
  snapshotting its state after every invocation so its history stays
  short, chosen by a hash of the call's handle, which keeps each call's
  elements, end and polls by that handle, so calls that share it never
  mix. An inbox's methods only change its state; they call no other
  agent, so one call never waits behind another's work with Golem. No
  agent is made for the call itself, so
  Golem's hold on agent creation during a deploy (below) does not hold
  a request to an existing actor twice. An actor on code from before
  the pool, and a submitted call, get an inbox of their own.
- A caller that goes away interrupts the invocation. A dropped stream
  interrupts it at once. For a request awaiting a non-streamed answer,
  Golem tells the router nothing until its HTTP session's cleanup
  timeout, 2 s by default and a server setting. At that point Golem
  interrupts the router agent. Each pool inbox's watcher reads, every
  100 ms, the status of every router it watches, taking them in turn
  from where the last read stopped. It does not wait for a router to
  miss a poll first. It watches a call from before its invocation is sent,
  and interrupts the invocation once Golem ends the router. During a
  deploy, Golem itself can take over a second to answer one status
  read. The provider's test takes that time off, as Golem's oplogs
  record it, and holds the rest to 1 s. In the provider's passing
  tests, that rest was 13 ms to 960 ms during a deploy, and the
  invocation ended at most 2.8 s after the caller went. Without that
  look it was about 3.3 s after Golem's interrupt. One case is open. A
  router that Golem reported as idle when it interrupted it left its
  invocation running for 60 s, and the test failed on it.
- A watcher's watch runs in turns of about 5 s, so a deploy's update of
  the watcher runs between two turns. A watch that ran as long as calls
  kept coming held a deploy for minutes. Each slot has two watchers,
  made with the pool. A turn asks the other watcher to take over, and
  ends only once it has, so a router that ends at any moment is seen
  by a live watch. When a new agent carried the watch on instead, the
  time Golem took to make it delayed a call's end by up to 2 s.
- A defect of the router itself, such as a failed call to one of its
  own agents, is answered 500 with `{"defect":"the router failed"}`, as
  `Http.handler` answers a defect. Left to effect-golem, the router's
  invocation trapped and Golem answered 502 "Raw HTTP upstream failed",
  with nothing of Shem's in it. Golem still answers that 502 when the
  router's invocation fails on its own side; `Http.provider` takes it,
  as any status it does not know, as a defect of the call, and does not
  retry it.
- A method that receives takes an NDJSON body, read as it arrives: a
  first line `{"argument": ...}` (left out when there is none), then a
  line `{"element": ...}` for each element. Send it streamed, with
  `content-type: application/x-ndjson`, and read the response, NDJSON,
  at the same time.
- `POST /shem/<actor>` creates an actor from its constructor's argument
  and answers `{"key": ...}`, a key starting `create:`.
- `POST /shem/<actor>/<key>/<method>/receipts` submits a call and
  answers 202 with its receipt once it is kept. Its record is the call's
  `ShemInbox` agent, which keeps the elements and the end (a `ShemCall`
  agent awaits the end and hands it over). The record is never deleted,
  as memory keeps a receipt's record.
- `POST .../receipts/<handle>` re-attaches, answered as the call is,
  as often as asked; a method that receives takes element lines. A
  handle never submitted ends interrupted. A re-attached caller that goes
  away interrupts the invocation, as on memory.
- `POST /shem/fn/<name>` calls a function the component serves in
  `functions`, in a worker agent, answered as a method's call is: JSON, or
  NDJSON for one that streams or receives. Its caller's key is the call's,
  and a caller that goes away interrupts it.
- `Prefer: respond-async` sends a call that neither streams nor receives
  and answers 202 at once, with `Preference-Applied: respond-async`. With
  a `Trigger-At` header (an RFC 3339 date-time: `T`, `t` or a space,
  seconds, an optional fraction, `Z`, `z` or `±hh:mm`, and a real date)
  too, the 202 carries `Trigger-At`, the time kept as `toISOString`
  prints it, and Golem keeps the call until it runs, so the caller may go at
  once: a function's as its `triggerAt` is kept (a scheduled invocation
  of a new `ShemFunction`), an actor method's as a scheduled `deliver` of
  its agent. Either runs with the `Idempotency-Key`. A time that is
  none (`1`, `Dec 24 2026`, `2026-02-30T00:00:00Z`) is 400 on any POST,
  before the path is decoded or anything is looked up, as `Http.handler`
  answers; a valid one is ignored on every other route. An argument that
  does not decode, or a method or function that streams or receives, is
  400 too.
- An attached caller that goes away interrupts the invocation, and its
  record keeps the interrupted end, so a later attach ends at once.
- Golem keeps an agent on the code it was created with. Before it
  addresses an actor's agent made by an earlier revision, the router has
  a durable helper move it to the current one (one move at a time per
  agent) and waits: by snapshot for an idle agent, and, for one stuck in
  a host call that never returns (an earlier revision's answer to a
  caller that had gone), by reverting that call and updating it
  automatically, so its invocation finishes on the new code; an
  invocation queued to it meanwhile still runs. A request has at most
  40 s from its start for the move, and for reading another component's
  revision first (bounded calls to Golem's REST API, which make no
  agent), and one that asked while a move was under way hears that
  move's outcome, so every request is answered within Golem's 60 s
  however many arrive at once (the provider's tests send fifty at once
  and over 35 s). An agent a move interrupted is resumed before the move
  ends, and again later by its mover if Golem refuses that. An agent it
  cannot move, of this component or another, is answered 503, never
  sent the request.
- A first invocation of an agent a call needs (its inbox's first read,
  the making of another component's actor, a function's new worker)
  that Golem does not answer is given up on, and its caller is told
  whether the call ran. Golem once held such a call and never answered
  it, and nothing of its own ends that wait. The bound is 60 s, the
  longest agent start measured (46.4 s, waiting for a just-deployed
  revision to load) plus a quarter; a router's wait ends at its
  request's 40 s if that comes first. The router answers 503
  `Unavailable` with `ran: false` where nothing of the call was sent.
  A function's run, which Golem might still start, is fenced in the
  call's inbox, which its worker asks before it runs anything. A run
  that began first goes on and is answered as usual. One refused first
  never runs (`ran: false`), and nothing is kept for it: a worker that
  starts later finds the refusal, or an inbox no caller opened, which
  refuses it too. A fence that does not answer may have run (`ran:
  true`). In a worker, such a call ends interrupted. A trigger (a
  fire-and-forget send) cannot be bounded this way: Golem holds the
  agent sending it until it is dispatched. So an actor's call to a
  function is sent through a helper agent that the actor waits for, at
  most 60 s: a dispatch Golem never finishes holds the helper, and the
  call ends interrupted instead of holding the actor for good. Golem's
  interrupt does not end such a wait either, so every wire sent to an
  actor from outside it (a router's call, its elements and ends) goes
  through one of 16 durable sender agents, chosen by the target, which
  sends each in the order it came. Its sender waits for it at most the
  request's 40 s budget: one that passes it answers 503 Unavailable
  with `ran: true`, as the sender agent may still send the call. A send
  given up on ends its call: its caller hears it at once, nothing more
  of the call is sent but its interrupt, and that goes through the same
  sender agent after it, so the actor never hears the interrupt before
  the call, or an element after a missing one. The sender agents are
  never reclaimed yet: Golem keeps a live agent's whole history, about
  1 KiB an invocation, so each grows with every wire it sends, as the
  pool inboxes do: a new actor costs its sender one invocation, but each
  call costs some too (its wire, a function call's run), so the senders
  grow with the requests served. A rotating sender per sending agent,
  replaced after 256 sends and deleted, is the follow-up that removes
  this.
- An
  earlier revision's calls are answered as the current code answers
  them, and a router of the earlier revision still hears its call's end.
- The statuses are `Http.handler`'s for every actor type the component
  hosts or lists in `remote`: 404 for a method the definition does not
  declare or an id never created, 400 for an argument or key it refuses.
  An actor type the component neither hosts nor lists is 404, as one
  `Http.handler` is not given.

```sh
curl -N -H 'content-type: application/x-ndjson' --data-binary @- \
  "http://shem.localhost:9006/shem/echoer/arg%3A%7B%22run%22%3A1%7D/talk" <<'EOF'
{"argument": {"prefix": ">"}}
{"element": "hi"}
{"element": "."}
EOF
# {"element":">HI"}
# {"result":1}
```

## Deleting helper agents

Each call leaves Golem agents behind: its `ShemCall` waiter, its
`ShemInbox` (a router call through a pool inbox leaves only an entry
there, dropped when the call ends; the 16 pool agents stay), a function
call's `ShemFunction` worker and
`ShemFunctionInput` agent, and each router request's own agent (Golem
keeps a record of an ephemeral agent too). A submitted call's
`ShemInbox` is its receipt's record, and stays. Golem has no host call that
deletes an agent, so `host` deletes them through Golem's REST API,
given `cleanup`:

```ts
import { cleanupFromEnv, host } from "./shem-golem.js"

host({ actors: [counter, desk], functions: price, cleanup: cleanupFromEnv })
```

`cleanup` is a function giving the API's URL and a token. It runs when
a helper is deleted, not at module load. `cleanupFromEnv` reads
`SHEM_GOLEM_API_URL` and `SHEM_GOLEM_API_TOKEN`, which `golem.yaml`
sets per component: the token from a secret, or, on a local server, its
well-known local admin token, which is public.

A `ShemReaper` agent deletes each call's helpers about two seconds after
the call ends, once their last invocation has returned, and then deletes
itself. A `ShemMover` is only the deploy's loader, a throwaway agent the
deploy makes and deletes. A
`ShemSettler` (one per call of an earlier revision's router that the
new code ends) is looked at every 10 s and deleted once it is done, or
once that router has ended, even if it is left waiting on it; never
while it is busy and the router still waits. An actor's `ShemWaker`
agents (as many as it has had timers at once) are its own and kept,
so none is made on a later request's path. So are the 16 pool inboxes
and their 16 `ShemWatcher` agents, which `npm run deploy` updates to
each new revision. Without
`cleanup`, helper
agents stay, a settler left waiting on a router that ended included
(nothing waits for it), and a request to another component's actor
leaves one more: the reaper the router asks that component's revision
of.

Golem makes an agent to address any id, so looking up or calling an id
never created makes an empty actor agent. That agent has itself deleted
the same way, so a lookup leaves nothing behind, as on every other
provider. A created id's creation is the first wire sent to its fresh
key, so no creation can come after the deletion.

## Permission cards

Each actor agent type runs under a least-privilege card derived from the
whole application: it may read its own id and metadata (loading its
snapshot needs both), invoke `deliver` only on the actor types it
requests, creates or is requested by, invoke the function worker only if
it calls functions, push to inboxes only if it streams, invoke the
reaper, which deletes an agent that holds no actor, and invoke the
settler, which completes an earlier revision's router's promise. A sender, which
sends its component's wires to actors in order, may read only its own id and
metadata (a deploy updates it from its snapshot), invoke `deliver` on every
actor type, send its component's function calls their runs, ask its
component's creator for an agent and see whether that agent exists. `npm run cards`
prints the cards for `golem.yaml`.

A handler's trigger (`trigger.<call>(…)`) names a declared call, so the actor
type it reaches is among the actor's permissions. A call triggered through the
foundation (`Core`'s `request(id).m(…).trigger()`, with no call to await it) is
not, so a component lists the types such calls reach, or Golem denies them.

An actor reads no environment variable but its own id unless its component
lists it in `env`, and then it reads its own component's value:

```ts
cards([
  { component: "app:main", actors: [counter, desk] },
  { component: "app:billing", scope: "billing", actors: [invoice],
    env: ["REGION"] }
])
```

Golem gives an agent that a call makes the variables its caller may read,
ahead of its own component's. So Shem never makes an actor's agent by a call
that passes variables: before an agent's first wire to an actor, it has the
actor's agent made, if it does not exist yet, by its component's creator
(`ShemCreator`), whose card lets it read no variable. The caller asks its
component's sender, which triggers the creator and then watches Golem's
metadata until the agent exists, within a bound; past it the call fails
Unavailable, not sent. Nothing waits on the creator itself, and it deletes
nothing: a Golem call into an agent deleted during it is retried, which
makes the agent again and can stop the server. Each actor then reads
exactly its own component's environment, however it was first called, as on
every other provider. Routers, actors, function workers and the CLI's call
keeper all go through it. Each agent remembers the last 1,024 agents it knows
exist. Asking again about one it has forgotten makes nothing.

An inbox that collects a call's elements from another component's actor is
made by its reader before the call is sent, and the call says so. A push
after the actor sends the call's end, such as a late element, has its
creator make the inbox first, through its sender in the same way. So
neither its first push nor a late one makes the inbox with the actor's
variables, and an ordinary call makes no creator at all. One case is
left, because every Golem call makes its target if it does not exist: a push
that lands after the inbox was deleted, but before the actor has heard that
its call was interrupted, makes the inbox again with those variables.

## Policies and budgets

Shem's own policies (`Policy.retry`, timeouts) run inside the function
worker. A function definition may also name a Golem host retry policy in
its `meta`:

```ts
const Price = Fn.define("price", {
  argument: { item: Schema.String }, result: Schema.Number,
  meta: { golem: { retry: Retry.NamedPolicy.named("price-transient",
    Retry.Policy.exponential(Duration.millis(100), 2).maxRetries(3)) } }
})
```

That policy governs what Golem retries, such as traps. An implementation's
own failure is the call's outcome; to retry it, use `Policy.retry`.

`budget` provides Shem's `Budget` over Golem quota tokens: give it to
function implementations and declare the resource in `golem.yaml`.

## Several components

Every Shem actor agent has the same shape, so a component reaches actors
hosted by another by name, and ids stay location transparent. Each
component names its helper agents with a `scope`:
`host({ actors, scope: "other" })` gives `ShemOtherCall`,
`ShemOtherFunction`, `ShemOtherInbox` and `ShemOtherReaper`.

A component lists the definitions of actor types other components host
in `remote`, so its router serves them, checked as its own are, and its
functions resolve them:

```ts
host({ actors: [counter], http: "/shem", remote: [Relay, Poker] })
```

Each component's actors read their own component's environment, even when
another component's router or actor reaches them first (Permission cards,
above). A function worker is made for one call by an agent of its own
component, so it reads its component's values too.

## Workspaces and harnesses

A harness runs here: its model steps are streaming function calls. No shell
runs in a component, so a harness with a workspace uses `Workspace.files`,
whose files are the workspace agent's state. For a real shell, reach a
sandbox with `WorkspaceRemote`; see [Workspaces](/docs/guides/workspaces/).

## Limits

Some of these are platform limits, which stay; the rest are bugs being
fixed. [What differs between providers](/docs/providers/#what-differs-between-providers)
says which.

- Golem compares agent names in kebab-case, so `counter` and `Counter` are
  one name; `host` refuses two such actor types in one component.
- An actor whose key would make an agent id over 512 bytes is hosted by an
  agent keyed by the key's SHA-256.
- A receiving function polls its input agent every 50 ms while elements
  arrive, backing off to once a second.
- What a streaming call's caller holds unread is bounded as on every
  provider ([What a caller holds](/docs/guides/streaming/#what-a-caller-holds)).
  The router and a function's worker poll the call's inbox for more
  only once they have read all they were given, and say what they have
  read with every poll; the router counts an element read once Golem
  takes it from the response. An
  actor's turn that would leave its caller holding more waits in the
  actor's state, and a function run waits on a Golem promise, until the
  caller's poll makes room and wakes it. A run's elements, like a
  turn's, go to its caller's inbox in batches, one Golem invocation
  for many elements. A submitted invocation's
  receipt, the CLI's `ShemCall` waiter, and an actor's own calls are not
  bounded.
- A platform limit over HTTP: Golem takes a router's whole response
  whether or not the client reads and keeps it for the client, without
  bound (read in Golem 1.6.1's source: it carries the body as one event
  per byte into the agent's durable stream, which waits for no reader;
  the tests that show it still pass on 1.6.4). So a slow HTTP client
  holds the producer back only as far as Golem has taken from the
  router. The same path sets Golem's pace: about 220,000 characters a
  second to a client that reads continuously on Golem 1.6.4 (260,000 on
  1.6.1), which the tests check stays above 150,000. A router whose
  client reads slowly still polls within its lease, so it keeps its
  call. Golem holds it about 4 s in writing one 1,000,000-character
  element, and over 12 s on a busy machine, so it also touches its
  inbox between two pieces of what it writes.
- Golem traps an ephemeral agent whose wait for a promise lasts 60 s,
  so a router awaits none: a client may pause a stream for minutes and
  still get every element (the tests pause one 90 s). Golem ends any
  HTTP exchange after 300 s.
- Helper agents are deleted only through Golem's REST API, so `host`
  needs `cleanup`: a URL and a token.
- A caller is let go by the rule every provider keeps
  ([What a caller holds](/docs/guides/streaming/#what-a-caller-holds)).
  A router's caller that goes away is noticed once Golem ends the
  router, 2 s after the caller went (Golem's cleanup timeout, which no
  Shem code can shorten). Otherwise each poll of a call's inbox, by a
  router or by a caller in a function's worker (at least every 250 ms
  while the call is open), renews the caller's 10 s lease. A call whose
  caller has not polled for 10 s is fenced, whether or not Golem still
  runs that caller: one still running is interrupted and a caller that
  comes back hears interruption; one that had ended keeps its elements
  and its end 15 minutes. The 10 s are counted to when the watch was
  asked for, not to when it runs, so a caller still polling is never
  taken for gone while Golem holds its inbox. The tests stall a router
  12 s (fenced 10 s after its last poll) and 5 s (kept), and interrupt
  a function's worker that calls (fenced) and resume it after 5 s
  (kept). How late a fence comes is Golem's: a call's own inbox looks
  at its caller by a check Golem's scheduler runs, about every 2 s on a
  server running nothing else, where the tests hold it to 2.5 s. Under
  load the scheduler's rounds spread out (2.3 s to 3.1 s beside nine
  other checks), and a fence came 2.7 s to 4.6 s late. A check could
  also come only after the stalled router polled again, and the call
  was never fenced. So a poll that comes after its lease has lapsed
  fences the call as of the lapse, and the router hears interruption. A
  caller is never fenced before its lease has lapsed, under any load.
  A caller in a function's worker that stalls past its lease hears
  interruption when it goes on, whether its call streams or not; before,
  it waited for good, as its end came only from the actor.
- `effect` is pinned to the Golem Effect SDK's version, 4.0.0.
- Shem runs on Golem 1.6.5 with its Golem Effect SDK,
  `@golemcloud/effect-golem` 2.0.5. Golem 1.6.5's build checks a
  project's dependencies and may move its SDK to another version;
  `shem deploy golem` builds first and refuses (exit 2, naming the
  version installed and the one Shem supports, nothing deployed) when
  the SDK is not 2.0.5. Set `"@golemcloud/effect-golem": "2.0.5"` and
  run `npm install`, or update shem-golem.
- Deploy with `shem deploy golem` (the
  [command line](/docs/guides/cli/#deploying-to-golem-shem-deploy-golem)),
  or in this repository `npm run deploy` (`scripts/deploy.mjs`, a thin
  wrapper over shem-golem's deploy library, `shem-golem/deploy`, which
  `shem deploy golem` calls), not with `golem deploy` alone. Golem
  switches traffic to new code at once and
  loads it at its first use, and on macOS that load has held requests
  for 30 s to over two minutes (measured on Golem 1.6.1), before any of
  Shem's code runs: it waits for a lock that unloading other code
  holds.
`npm run deploy` runs `golem deploy` through a local proxy in front of
  Golem's REST API, which holds the deploy's last call (the one that
  makes the uploaded revisions a deployment, current at once) while a
  throwaway agent updated to each new, not yet deployed revision loads
  its code; then the deployment becomes current already loaded, and the
  throwaway agents are deleted. If that cannot be done (another server's
  environment, or a revision it cannot load so), it switches the
  environment back to the earlier deployment within milliseconds
  (Golem's rollback, which loads nothing), loads the new code the same
  way, and switches forward. Each step is bounded. A throwaway agent's
  creation has its load's bound, because Golem holds a creation while
  it compiles a revision (past 30 s on a server with many revisions). A
  failure after the
  switch back, or SIGINT, SIGTERM or SIGHUP (acted on at once, `golem
  deploy` included), switches forward before anything else. No request
  waits for the load. Before the proxy, a request in the few
  milliseconds before the switch back got a router on the new code,
  which waited for its load (20 s, once, in a test run). A router never
  moves an actor ahead of its component's current deployment, and only a
  router of that deployment moves one: before, on an aged server,
  routers that read the deployment in that window, or that Golem made on
  the new revision in the seconds after it, moved actors to the new
  code, and requests to them waited 10 s to 22 s (in four of seven
  checked deploys).
- `shem deployments golem -L` lists the environment's deployments,
  newest first, each with its components' revisions and the current
  one marked ([command line](/docs/guides/cli/#on-golem-shem-deployments-golem));
  `shem rollback golem -L --yes` makes an earlier one current, as
  `golem deploy --revision <n>` does, and then moves Shem's agents to
  it with the deploy's own move
  ([command line](/docs/guides/cli/#on-golem-shem-rollback-golem)).
- `npm run deploy` then moves the component's Shem agents to its new
  revision, so the new code runs them ([Deploys](/docs/guides/deploys/)):
  Golem keeps an agent on the revision it was made with until it is
  updated, one agent at a time. It lists the agents through Golem's REST
  API and asks for a manual update (from Shem's snapshot) of each actor's
  agent below the new revision, applied when the agent next wakes, and an
  automatic one of each idle function worker. It names every agent whose
  update Golem refused or failed, with the reason, and fails if there is
  one. An agent already at the new revision when its update is asked
  (moved meanwhile) counts as moved. A function call already running
  finishes on the code it began with. To skip the step, deploy with
  `npm run deploy -- -L --skip-agent-updates` (or
  `SHEM_GOLEM_SKIP_AGENT_UPDATES=1`): the agents stay where they are,
  and the deploy says so: each serves on its old code until a later
  deploy moves it.
- An agent the deploy has not moved yet serves on its old code: the
  router sends a request to it where it is and moves nothing (decisions
  509 and 512). Before ticket 102, the router moved such an agent first,
  through a `ShemMover` of its own, and read the environment's current
  deployment on the request's path to do it.
- Shem's helpers (an actor's wakers, a caller's word that room has come)
  carry the version of Shem's Golem protocol. An actor refuses a
  helper's wire of another protocol, as Cluster refuses a runner of
  another protocol: it acts on nothing of it and logs why, naming both
  versions. Its own timers are armed again from its state, so no work is
  lost.
- Golem itself holds the creation of agents while its server compiles
  an uploaded revision or loads one, once its executor's component cache
  is full (32 entries by default; each deploy of a two-component app
  adds two). Every request through the router creates an agent (the
  router is an ephemeral agent), so requests during such a deploy can
  wait: up to 31 s measured; invocations of existing agents are not
  held. A request that creates its actor waits for that creation too.
  Golem releases held creations in batches, not in the order asked: one
  request's router was released 7 s after the requests sent with it. The
  provider's test therefore accepts a request received more than 3 s
  after its send only when Golem's own server log shows that wait:
  Golem's receipt of the request, the creation of its router agent, and
  Golem's pickup of the request's invocation on that agent, in that
  order; the time from Golem's receipt to its pickup is Golem's, and
  what is left must be under 3 s. Before, it held the creation's start
  to within 60 ms of the send, and failed once at 73 ms: that margin
  measured the network and Golem's own queueing, which the log now
  shows. The provider's tests run on a fresh Golem server of their own,
  at its DEBUG log level, started and deleted by each run.
  Each call used to make its own inbox agent, held the same way: a call
  whose actor had answered at 4.7 s into a deploy waited until 20.6 s
  for it. The pool inboxes removed that wait; from its receipt to its
  answer, a request to an existing actor took at most 3.28 s during a
  deploy in 18 of 19 kept test runs, and the provider's test holds each
  to 5 s. In the nineteenth, Golem paused one actor's invocation for
  14.2 s during a load, between two host calls of one call to another
  agent, and seven requests took up to 15.3 s; the test fails on that
  (the data is in the provider's `evidence/` folder): that server's log,
  at Golem's default level, recorded nothing of the pause. At DEBUG,
  Golem logs when an agent waits for room to run and when its instance
  is made (its component compiled for an update included), and the test
  now takes those times off too, while the agent had work. Most of that
  time was the method's own 100 ms timer: Shem ran a timer on Golem
  only as a scheduled invocation, and Golem's scheduler looks for due
  ones every 2 s, so a timer ended a median 1.1 s late (up to 4.1 s in
  one test run, which failed on it). Now a waker agent sleeps until the
  timer is due and brings the wake-up, the scheduled one kept as a
  backstop through a deploy: in the provider's test a 100 ms timer's
  wake-up comes at most 76 ms late, against 1.5 s to 1.8 s without the
  waker, and the test holds each to 500 ms on a server running nothing
  else. Under load the wake-up waits for Golem to run the actor and its
  waker: beside nine other checks on one server, four came 872 ms to
  887 ms late, the time spent in a 450 ms pause of the whole server and
  the waker's creation, none of it in Shem's code. On a
  second server: 2.7 s at most when freshly started, 21.8 s after 32
  revisions, 3.4 s after a restart on the same data, and 3.0 s after 32
  revisions with the cache raised to 1,024 (at 9.4 GB of memory). A
  restart or a larger cache
  (`GOLEM__WORKER_EXECUTOR__COMPONENT_CACHE__MAX_CAPACITY`) is the
  operator's remedy. The router cannot avoid it: Golem refuses a durable
  HTTP router ("HTTP router agents must be ephemeral"), and an ordinary
  durable agent's fixed HTTP responses cannot carry Shem's 503s or
  streamed calls. The provider's test holds each router request
  received more than 3 s after its send to Golem's own record of the
  wait: the creation its server log shows for that request's router
  agent.
- Golem keeps every agent, and an idle one in memory for 8 hours, and
  admits a new agent only while the server's memory is under 0.8 of the
  machine's: thousands of agents filled a 512 GiB machine's, new agents
  then trapped "Out of memory", and Golem's scheduler (Shem's timers)
  stopped. A submitted call's record is an agent that stays, so a
  receipt can re-attach; the provider's tests delete the agents each run
  makes.

## Testing

The provider's tests run on throwaway Golem servers, never on one on
the default ports. Each server runs fresh on ports the OS picks, under
`/private/tmp`, and is deleted at the end. A script run without a
server's address in its environment fails instead of reaching the
default server.

```sh
npm test                      # every check, one by one, on one server
npm run properties            # the timer properties
npm run properties:delivery   # the shared delivery properties
npm run properties:restarts   # the same, each case's agent interrupted or crashed
npm run test:parallel         # all four at once, on ten servers
```

`npm run test:parallel` runs the same checks as the other four. It
builds each app once (the provider's app, an earlier revision of it, and
the property suites' copy), and gives each server a clone of the build.
It starts the servers under a CPU budget. The checks whose time bounds
hold only on a server running nothing else (deploys, throughput,
latency) each get a server of their own, started once the others have
deployed. It fetches Golem's built-in artifacts once, so no server
downloads them as it starts. It takes about 9 minutes where the four one
by one take 26. A Golem server runs at nice 19, so a CPU hog at nice 0
beside the run starves its servers: the run's own builds and checks run
at nice 19 too, and its budget leaves the cores the rest of the machine
is seen using (`--budget=<cores>` sets the most it takes). A server that
exits while its checks run fails the run at once, with its last log
lines. Each server ends by deleting the agents its checks made. The run
reports every failure, and fails unless its passing checks are those of
a sequential run. A run that is stopped by a signal deletes all it made
before it exits, and reports only that it was stopped and anything it
left; one killed outright is cleaned up by the next one. Shem is copied
into the app only while its own build is not running, so a run started
during a build of Shem fails at once instead of copying half a build.

## See also

- [Providers](/docs/providers/)
- [Policies](/docs/guides/policies/)
