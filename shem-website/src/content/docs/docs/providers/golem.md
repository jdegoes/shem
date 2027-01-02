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
of seconds or more, so a command deploys only a build the server does
not run already: each build's hash is its deployment's version label
(`shem-local-<hex>`), and when Golem reports that label for the
server's current deployment, nothing is deployed:

```sh
shem call fn/greet name=Ada --provider golem-local \
  --golem-server http://localhost:9881
# shem: note: golem-local: http://localhost:9881 already runs
#   my-app-local:main at this revision (shem-local-...), so it is not
#   deployed again
# "Hello, Ada!"
```

A changed module, another label, is deployed again, and so is a build
whose label cannot be read, the note saying why. `shem serve --provider
golem-local` still pays the start once for many calls. See the
[command line](/docs/guides/cli/#choosing-the-provider---provider).

## How Shem maps onto Golem

Golem runs one invocation per agent at a time and recovers agents itself:

| Shem | Golem |
| --- | --- |
| an actor (definition `D`, id key `k`) | agent `Shem<D>` with id `{ key: k }` |
| one input to an actor | a `deliver(wire)` invocation that never blocks |
| the actor's state and routes | the agent's snapshot (every invocation) |
| a request to another actor | a trigger of its `deliver` |
| a function call | a pooled `ShemFunction` worker, claimed, by trigger |
| a timer (`Timer.Sleep`) | a waker's sleep; its scheduled `wake` backs it |
| a call from outside | an ephemeral `ShemCall` waiter, polling its inbox |
| a streaming method, from outside | `ShemCall.stream`, live |
| a call through the HTTP router | a slot of a pool `ShemInbox`, polled |
| a submitted call (its receipt) | a kept `ShemInbox`: its elements and end |
| a function's timed call | an entry in a timer agent; its `run` scheduled |
| an actor method's timed call | the actor's own timers, by id |
| a helper agent whose call ended | kept, or deleted (`deleteHelpers`) |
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
| `deleteHelpers` | let helpers delete themselves (off by default) |
| `pool` | the pools' sizes: `{ inboxes, slots, workers }` (16, 64, 64) |
| `remote` | definitions of actor types other components host |
| `callTableBounds` | the bounds of each actor's table of calls by key |
| `inspection` | the inspection routes' verifier, or a function giving it |

Behind `inspection`, the router lists a type's actors
([`shem actors`](/docs/guides/cli/#live-actors-shem-actors)) and shows
one ([`shem inspect`](/docs/guides/cli/#one-actor-shem-inspect)). It
shows one by a read-only method of the actor's agent, asked only once
Golem's agent metadata says the agent exists, so a key never created
makes no agent; each inspect is an invocation, an entry in the agent's
oplog. The listing reads Golem's REST API (`cleanup`): one
`workers/find` listing per request, paged, each actor with its
`created` time (Golem's `createdAt`; Golem keeps no last-active time),
reading at most 10,000 agents: past that, the listing (and `shem calls`)
answers 501 unsupported, use `golem agent list` instead.
[`shem calls`](/docs/guides/cli/#what-is-kept-shem-calls)
(`GET /?calls`) lists the calls the router's component keeps as
agents, found the same way: receipts (each one's inbox, running or
ended), function calls at a time (each pending in a timer agent, until
it fires or is cancelled); triggers waiting in an actor's invocation queue
(`triggered`, with their idempotency keys), read from the oplog of each
actor agent Golem's metadata says has invocations queued; and, for one
actor, the invocations it serves and its timed calls (`shem inspect`
shows them too). As on every provider, a listing wider than one actor
leaves actors' timed calls out and says so (`actorTimers`). Listing
agents is an administration API: Shem uses it only behind the
inspection gate, never when it delivers a call.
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

A timed call (`Trigger-At` on an actor's method or `/fn/<name>`
through the router, or `triggerAt` inside an agent) is kept where it
runs, by an id (`t-` and a fresh key): an actor method's among the
actor's own timers, in its snapshot; a function's in one of the
component's 16 timer agents (`ShemFunction("timers-<i>")`), armed with
the call, the agent's `run` scheduled by Golem at the time, which runs
the call on a pooled worker. The router answers 202 with the timer's
reference as the body and the id in `Shem-Timer`. [`shem timers
cancel`](/docs/guides/cli/#cancelling-a-timed-trigger-shem-timers-cancel)
(`POST /<actor>/<key>/<method>/timers/<id>/cancel`, `POST
/fn/<name>/timers/<id>/cancel`) asks the actor to drop the timer of
that id, or the timer agent to remove the call's pending entry, which its `run`
removes first when it fires. Golem runs one agent's invocations
one at a time, so a cancel and the firing never overlap:
`{"cancelled":true}` and the call never runs, after any restart;
`{"cancelled":false}` when it fired, was cancelled before, never
existed, or belongs to another target. The law holds: after `true` the
call never runs; after `false` it ran, runs or never existed. It finds
no agent: the reference names it. A timer agent is never deleted, so
the `run` Golem's scheduler brings it, at least once, meets no deletion
(G32, G38, and G55: a scheduled invocation cannot be cancelled once the
call that scheduled it has ended).

`host`'s types check that `functions` implements every function the
actors call and needs at most Golem's host services and Shem's provider.
Actors they create may live in another component.

Each function call runs on one of its component's pooled `ShemFunction`
workers: 64 by default (`pool.workers`), never deleted, each claimed
for one call at a time through a slot of a claim agent before the call
is sent. A worker refuses a run addressed to an earlier claim of its
slot, and frees the slot at the run's end. The slot is claimed again
only once Golem says its worker is idle: a worker still in an
invocation it cannot finish (a function's own promise await left by an
interrupt, G52) is passed by, so no call queues behind it. After 60 s
the slot moves to a worker of a fresh name, and the old one is left,
named in ShemLog `worker-left` and never deleted: one agent left for
each run whose Golem invocation stays open. A
worker deleted by hand mid-run ends its call `Unavailable`
`Unconfirmed`. With every worker
held for the request's budget, a call ends `Unavailable`
`Exhausted{resource: "worker"}` (503 with `Retry-After` over HTTP) and
does not run. `Exhausted` means every claim agent was heard holding
every slot. A claim the bound cuts before then ends the call
`NotStarted`, and no round of claims starts that cannot finish before
the bound. The `functions` Layer is built per call: keep state in actors or Golem
services, not in a function's Layer. A call whose Layer fails to build
runs nothing: it ends interrupted, and the failure is logged.

A function's implementation uses the whole client API in its worker
agent, as on every other provider: it calls and creates actors, calls
other functions (each on a pooled worker), submits and re-attaches,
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
agent, is kept as on memory and SQLite: an entry in one of the
component's 16 timer agents, whose `run` Golem schedules at the call's
time. The run removes the entry, then runs the call on a pooled worker
through the implementation the caller saw (built in the same Layer,
intercepted or not), with the caller's idempotency key. Golem keeps the
schedule and the worker's run until the call has ended, so the caller's
agent being deleted, or the worker interrupted mid-run, loses nothing.
Timer agents, like pooled workers, are never deleted.

```ts
const plan = Fn.implement(Plan)(({ at, n }) =>
  Effect.as(Fn.client(Note).triggerAt(at, { n }), "planned")
).pipe(Layer.provide(note))
// Note runs at `at` on a pooled ShemFunction worker, once, with plan's key
```

## Callers outside

Golem's CLI invokes actors through a `ShemCall` agent, as Golem's REST
API and a generated bridge can. It is a surface for debugging, not a
client: it cannot interrupt a call or send elements. Shem's clients are
Effect code, inside the component or through the router.

The waiter is ephemeral: nothing deletes it, Golem ends it. It sends
the call and polls the call's own inbox for the elements and the end,
sleeping at most 250 ms (`WAITER_POLL`) between polls, so no wait comes
near the 60 s Golem allows an ephemeral agent. A call longer than that
answers as on any provider (`scripts/stream-paths.mjs` checks a 70 s
call on every supported path).

A retry with the same idempotency key (the CLI's `--idempotency-key`,
or the REST API's) runs the call once. The waiter derives the
invocation's key from the outside key. The actor recognises it and
attaches the retry to the call: a retry while the call runs gets the
same end, and a retry after it ended gets the kept end within the
receipt retention. Each retry still has its own fresh waiter and
inbox, so no retry calls into an inbox that may be deleting itself.
A call through Shem's router with an `Idempotency-Key` header, a
submission with it, and a call from a worker with a key its caller
gave keep the same law, as on every provider: the actor keeps the
call by its method and key in its table of calls by key (see
[Idempotency](/docs/guides/idempotency/)). `host` builds no Layer, so
it takes the table's bounds as an option, each bound left out a
default:

```ts
host({
  actors: [counter], cleanup: cleanupFromEnv,
  callTableBounds: { count: 4096 }
})
```

One limit: Golem gives the waiter no host call for its key, so the
waiter reads it from its own oplog, and Golem leaves out an entry over
1 MiB. A retried call whose argument is that big may therefore run
again; the waiter logs it, and counts it when traced.

An attach to a receipt issued while its actor is in a long turn
answers within a second of that turn's end, as on every other provider.
A re-attach during a deploy answers within Golem's creation hold plus
Shem's own part.

```sh
golem agent invoke -L 'ShemCall("c1")' \
  invoke counter 'arg:{"start":5}' next ''
# "{\"_tag\":\"Success\",\"value\":6}"
```

Streaming from outside: Golem's CLI refuses the waiter's `stream`
(`golem agent invoke … ShemCall(…) stream`): its CLI picks the phantom
id of an ephemeral agent's streaming invocation itself, then refuses
that request. That one path is lost. A stream from outside goes through
any of these, live:

- Shem's own command line: `shem call ticker null count to:=3 --url
  <router>/shem`, or in process with an application module whose
  provider is `Http.provider` over the router;
- the router's HTTP stream, `POST /shem/ticker/arg%3A/count` (NDJSON);
- a bridge Golem generates, with the waiter's `stream` (or its
  `invoke`);
- Golem's REST API (`agents/invoke-agent`) with the waiter's `invoke`,
  which answers the elements with the end: REST refuses every streaming
  method, on any agent ("Streaming agent methods require an attached
  invocation session");
- Golem's CLI with the waiter's `invoke`, which answers the elements
  with the end, all at once.

`scripts/stream-paths.mjs` checks each path with a short call and a
70 s one: the same elements and end as every provider gives, live where
the path streams.

With `host({ ..., http: "/shem" })`, the `ShemHttp` router serves Shem's
HTTP routes (`POST /shem/<actor>/<key>/<method>`). Deploy it in
`golem.yaml`. Effect code anywhere then calls the actors through
`Http.provider(url)`.

The router answers as `Http.handler` does:

- An `Idempotency-Key` header becomes the invocation's key.
- A streaming method's elements arrive as NDJSON, each as it is emitted.
  A durable agent's stream does not pass to a router, so the router polls
  an inbox for them, as a caller in a function's worker does. The inbox
  is a slot of one of the component's pool inboxes, `ShemInbox("pool-3-<n>")`:
  16 agents of 64 slots each by default (`pool`), never deleted. The
  router claims a free slot before it sends the call, so no agent is made
  per call. The actor answering the call writes to the slot. Every write
  and read carries the slot's incarnation and generation. One addressed
  to an earlier call of the slot, or to a pool inbox deleted by hand and
  made again, is refused, never delivered, and named in ShemLog
  `inbox-stale`. A call whose pool inbox is deleted by hand under it ends
  `Unavailable` `Unconfirmed`, `ran: true`, its detail naming the inbox
  and its deleted incarnation, as one whose worker is deleted mid-run
  does. So does a call whose router's poll of its inbox fails, the
  failure in the detail, or goes unanswered for 50 s (provisional): the
  router stops waiting, and never answers its own 500 mid-call. A poll
  that fails is asked once more; when both are refused, the router reads
  the inbox's metadata once, and an inbox no longer there is named as
  deleted. Naming the deletion is best effort: Golem shows no deleting
  state (an agent reads as there until its deletion has finished), so a
  call whose polls both meet the inbox mid-deletion names the poll's
  failure instead. Its end is `Unconfirmed`, `ran: true`, either way. With
  every slot held for the first-call bound, the
  request ends 503 with `Retry-After`, its `Unavailable` reason
  `Exhausted`, and nothing is sent. `Exhausted` means every pool inbox
  was heard holding every slot. A claim the bound cuts before then ends
  the call `NotStarted`.
- While a router holds a call, it waits on nothing but its polls
  (ticket 145). A producer that waited for room is woken aside, through
  a sender the deploy made, so no slow wake delays the router's next
  poll past its caller's lease. A wake that fails is offered again by
  the call's inbox until the producer writes, so a stream is never left
  waiting for a wake that was lost. A failure the router meets while it
  holds the call is handed at once to a sender, which writes it to the
  log `fork-failed`, so it is kept even when the client leaves first.
- A started call has a mid-call bound (decisions 719 and 776). A
  worker frozen in a Golem host call that never returns, or busy in its
  own code, runs no timer, so it cannot end its call itself. Its inbox
  notes the worker's last sign of life: the router's begin fence, each
  lease read of the worker's watch, and each element or end it writes.
  A call from another function's worker has no begin fence, so the
  worker reads its lease before it starts the run, and the bound holds
  from the call's begin there too. An actor's call of a function has
  no inbox, since its end comes to the actor as a wire: the worker's
  slot notes its begin and a beat every 5 s while the run goes on, and
  the slot's watch ends a call silent for 68 s, so the actor hears
  `Unavailable` (`Unconfirmed`) for the function. Whoever calls a
  function, a router, a worker or an actor, a worker that stops showing
  life is cut at the same bound. Each beat adds about 22 KB to the claim
  agent's oplog, about 19 KB of it Golem's own record of the
  invocation, and nothing is written when no call is in flight. A
  running call grows its worker's oplog too: about 0.8 MB every 5 s for
  a router's call whose caller touches it each second, 376 KB for a
  call from another worker, and 185 KB for an actor's call, beat
  included. These are JSON sizes as the REST API serves them, an upper
  bound. Most of it is the 250 ms steps of the worker's own loops.
  An actor call's writer is its
  actor's agent: its begin of the invocation, its watch's lease reads,
  any wire it runs, and a sign of life before each host call a turn
  awaits, at most once each 4 s. A handler is synchronous, so a turn
  awaits only Shem's own host calls (lease reads, sends, creations,
  completions), each within 60 s, and a live turn is never cut, however
  many it makes. Anything longer an actor waits for (an HTTP call or an
  LLM call in a function, a timer) is a call answered as a later wire,
  while its watch beats, and is never cut either. Its caller hears
  `Unavailable` for the actor. A submission's record is bounded the same
  way: an attach that finds its writer silent for 68 s hears the loss,
  but the record keeps its real end for a later attach, should the
  writer come back and finish.
  When 68 s pass with none (`FIRST_START` plus the watch's longest gap,
  `IN_RUN_CAP`), the inbox takes the worker for lost. Its caller hears
  interruption if it has had elements, or `Unavailable`
  (`Unconfirmed`, `ran: true`) if it has had none, the detail naming
  the bound. A live call longer than that is never cut, because its
  watch reads the lease at least every 8 s. The bound is fixed and does
  not cover:
  - a run, or an actor turn, that never awaits for 68 s or more, which
    is taken as lost: the law for long turns on
    [Providers](/docs/providers/); a call whose turns each end within
    the bound is live however long it runs;
  - a call whose agents Golem cannot create at all (G34), where the
    client's own timeout ends the wait.

  Example: a router's call whose worker freezes is answered 500 within
  about 70 s, not after the freeze:

  ```json
  {"unavailable":{"kind":"function","name":"fnfreeze","ran":true,
    "reason":{"_tag":"Unconfirmed",
      "detail":"... past the mid-call bound (68 s) ..."}}}
  ```

  `scripts/mid-call.mjs` checks it live, with a mutant for each path:
  MC-12 is an actor's call of a frozen worker, answered at the bound,
  and MC-13 an actor's 80 s call of a live one, never cut.
- A slot has two holders: its reader (the router, or a caller in a
  function's worker) and its writer (the actor or worker answering the
  call). The reader closes it once it has the end; the writer lets it
  go once the reader has closed it or is gone. Both tell the pool inbox
  directly, and the later of the two frees the slot and raises its
  generation, in the same invocation.
- A caller that goes away interrupts the invocation. Golem tells the router
  nothing until its HTTP session's cleanup timeout, 2 s by default and a server
  setting, whether the call streams or not. At that point Golem interrupts the
  router agent without running its cleanup (Golem issue G53), so the router
  cannot say its caller left. A router that
  ends normally closes the call's inbox. With `deleteHelpers` on, if the call
  lasted 3.5 s or more, it also tells the actor at once, so the actor lets the
  inbox go within a few seconds of the stream's end. A shorter call is not
  told: the actor's own quick looks find it as soon, and a tell would cost an
  extra invocation. With `deleteHelpers` off, no call tells: the actor stops
  watching once the call's end is written, and nothing is deleted. For a router
  Golem interrupts, which says nothing, the actor watches its reader from a
  timer of its own: it reads the router's status 500 ms after the call starts,
  then at gaps that double up to 8 s. The timer is one for all the actor's
  calls, and a new call starts its gaps again, pulling a later look forward.
  Once Golem has ended the router, the
  actor interrupts the call itself and lets the inbox go. So a caller's leaving
  is acted on within Golem's 2 s, plus the gap in force then (at most 8 s), plus
  one status read and a timer's lateness. Golem gives no event when an agent
  ends (G51) and runs no cleanup when it interrupts one (G53); ticket 95 removes
  the polling once it offers either, so a call that never ends with such a
  caller still costs 7.5 looks a minute. It also reads the reader's
  lease from the inbox, every third look while the gaps are short and on every
  look after, which fences a call whose caller has not polled for 10 s. A
  function's worker watches its caller the same way, with the same backed-off
  gaps. Two points are not yet run on a server: whether Golem lets an actor read
  a router's status through its permission card (if not, a gone router is found
  only by its lease, after 10 s), and the checks that replace the shared
  inboxes' own. A router that Golem stops without its cleanup leaves its own
  agent record behind. Before, each shared inbox's watcher did this for its
  slot. In the provider's passing tests then, the invocation ended 13 ms to 960
  ms after Golem's interrupt during a deploy, Golem's own time taken off. One
  case is open. A router that Golem reported as idle when it interrupted it left
  its invocation running for 60 s.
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
  `ShemInbox` agent, which keeps the elements and the end (the actor
  hands them over, as to any call's inbox). The record is kept while the
  call runs and for `host`'s `receiptRetention` after its end (24 hours by default),
  or for what its submission asked (`Invocation.withRetention`, the
  `Receipt-Retention` header, up to `host`'s `maxReceiptRetention`, 7
  days by default), then deleted through Golem's REST API: a waker of
  the record's own sleeps until its deadline and tells it so; `host`
  requires `cleanup` for that, and an agent whose `cleanup` gives no URL
  and token refuses to start, naming what is unset. A caller's first
  look goes through the actor, which lets the caller read the record
  (the actor's agent is never deleted, so a look past the deadline makes
  nothing); its later looks call the record directly, and it lets the
  record go once it is done. An attach at or past the deadline fails
  with `ReceiptNotFound`, answered by the actor, while the record stays
  for a caller attached before it until that caller lets it go. A
  caller past the deadline whose last poll is more than 10 s old (its
  lease) hears `ReceiptNotFound` when it polls again, as on other
  providers, and the record waits for it all the same: Golem replays a
  call that was under way when an agent stopped, and fails the agent for
  good if the agent it called was deleted since. Deleting a record's
  agent by hand while a caller is stopped in the middle of a look makes
  Golem fail that caller when it resumes. A receipt submitted before
  this version re-attaches after the upgrade with `ReceiptNotFound`,
  even while its invocation still runs.
  Records an earlier Shem version ended are not migrated:
  they get no deadline. Shem had no release before this change.
  (Decided by: John.)
- `POST .../receipts/<handle>` re-attaches, answered as the call is,
  as often as asked; a method that receives takes element lines. A
  handle never submitted, another method's, or one whose record was
  deleted is 404 tagged `ReceiptNotFound`. A re-attached caller that goes
  away interrupts the invocation, as on memory: the actor watches it
  while the invocation runs. An attach while its actor is in a long
  turn waits for that turn's end, however long, as on every provider.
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
  once: a function's as its `triggerAt` is kept (a `ShemWaker` that
  sleeps, then runs a new `ShemFunction`), an actor method's as a
  scheduled `deliver` of
  its agent. Either runs with the `Idempotency-Key`. A time that is
  none (`1`, `Dec 24 2026`, `2026-02-30T00:00:00Z`) is 400 on any POST,
  before the path is decoded or anything is looked up, as `Http.handler`
  answers; a valid one is ignored on every other route. An argument that
  does not decode, or a method or function that streams or receives, is
  400 too.
- An attached caller that goes away interrupts the invocation, and its
  record keeps the interrupted end, so a later attach ends at once.
- Golem keeps an agent on the code it was created with until it is
  updated. `npm run deploy` moves every actor's agent to the new revision
  (below); the router does not check a target's revision, so an agent the
  deploy did not move serves on its old code, its calls and its own timers
  included, until a later deploy moves it.
- A first invocation of an agent a call needs (its inbox's first read,
  the making of another component's actor, a function's new worker) that
  Golem does not answer is given up on, and its caller is told whether
  the call ran. Golem once held such a call and never answered it, and
  nothing of its own ends that wait. The bound is 60 s in all, the
  longest agent start measured (46.4 s, waiting for a just-deployed
  revision to load) plus a quarter. A durable agent (an actor, a
  function's worker) waits it in one wait. An ephemeral agent (a router,
  a waiter, a helper) never waits more than 50 s at once, 10 s under the
  60 s Golem allows its one wait, so Golem's own timeout and the agent's
  never race. Where its call may be asked again, it asks again within
  the 60 s. A router's wait ends at its request's 40 s if that comes
  first, which is under the longest start measured: a routed call can
  end `NotStarted` on a slow first start that an actor would wait out.
  The router answers 503 `Unavailable` `NotStarted`,
  `ran: false`, where nothing of the call was sent. A function's run,
  which Golem might still start, is fenced in the call's inbox, which
  its worker asks before it runs anything. A run that began first goes
  on and is answered as usual. One refused first never runs (`ran:
  false`), and nothing is kept for it: a worker that starts later finds
  the refusal, or an inbox no caller opened, which refuses it too. A
  fence that does not answer may have run: the call is answered
  `Unconfirmed`, `ran: true` (decision 596), so make it again only with
  its idempotency key. In a worker, such a call ends interrupted. A
  trigger (a fire-and-forget send) cannot be bounded this way: Golem
  holds the agent sending it until it is dispatched. So an actor's call
  to a function is sent through a helper agent that the actor waits for,
  at most 60 s: a dispatch Golem never finishes holds the helper, and
  the call ends interrupted instead of holding the actor for good.
  Golem's interrupt does not end such a wait either, so every wire sent
  to an actor from outside it (a router's call, its elements and ends)
  goes through one of 16 durable sender agents, chosen by the target,
  which sends each in the order it came. Its sender waits for it at most
  the request's 40 s budget: one that passes it answers 500 Unavailable
  `Unconfirmed`, `ran: true`, as the sender agent may still send the
  call. A send given up on ends its call: its caller hears it at once,
  nothing more of the call is sent but its interrupt, and that goes
  through the same sender agent after it, so the actor never hears the
  interrupt before the call, or an element after a missing one. The
  sender agents are never reclaimed yet: Golem keeps a live agent's
  whole history, about 1 KiB an invocation, so each grows with every
  wire it sends, as the pool inboxes do: a new actor costs its sender
  one invocation, but each call costs some too (its wire, a function
  call's run), so the senders grow with the requests served. A rotating
  sender per sending agent, replaced after 256 sends and deleted, is the
  follow-up that removes this.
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

Each call leaves Golem agents behind: its `ShemInbox` and each router
request's own agent (Golem keeps a record of an ephemeral agent too). A
function call's worker is a pooled one and its input a slot of a shared
inbox, so a function call adds no agent of its own; pooled workers and
timer agents are never deleted. A submitted call's `ShemInbox` is its
receipt's record, and stays until its deadline and its readers are done.
Golem has no host call that deletes an agent, so `host` deletes them
through Golem's REST API, given `cleanup`:

```ts
import { cleanupFromEnv, host } from "./shem-golem.js"

host({ actors: [counter, desk], functions: price, cleanup: cleanupFromEnv })
```

`cleanup` is a function giving the API's URL and a token. It runs when
a helper is deleted, not at module load, and never in an actor's agent,
whose permission card grants no access to these variables. `cleanupFromEnv` reads
`SHEM_GOLEM_API_URL` and `SHEM_GOLEM_API_TOKEN`, which `golem.yaml`
sets per component: the token from a secret, or, on a local server, its
well-known local admin token, which is public.

For now, helpers are kept: each deletes itself only where
`deleteHelpers` is `true`, and it is off by default. On Golem 1.6.4 a
call that reaches an agent while Golem deletes it aborts the whole
server, and a retried call makes a deleted agent again; Shem waits for
Golem's fixes rather than work around them, and will switch deletion on
then. The same goes for each HTTP request's router agent, which Shem
deleted once the request had its answer: with deletion off, one is
kept per request. Every helper still reaches the point where it would
delete itself, and the rest of this section describes deletion as it runs
when switched on:

```ts
host({
  actors: [counter, desk], functions: price,
  cleanup: cleanupFromEnv, deleteHelpers: true
})
```

With deletion off, a receipt's record still lapses at its deadline: an
attach past it hears `ReceiptNotFound`, the record's agent kept.

Each of a call's helpers deletes itself once those that may call it
can send it nothing more (below). A `ShemReaper` agent still deletes a
router's own agent once its request ends, and nothing else. An outside
caller's `ShemCall` waiter is ephemeral and is never deleted: Golem ends
it, as it ends a reaper asked for its component's revision.

No helper is deleted while a durable agent may still be calling it.
Golem replays a call that was under way when an agent stopped, and if
the agent it called was deleted since, Golem fails the caller for good.
So a function call's input slot (only a function that receives has one)
is held by the agent that started the call: an actor, a function, the
router, or the timer agent of a call kept for later. The worker, at the
end of its run, tells the slot it is done and frees its claim. The slot
is freed once the worker has said it is done and, for an actor or
function starter, that starter has released it, once the call has
ended. A starter that interrupts its call waits for the call to end
first, for up to a minute. A router's call is interrupted by the router
when its caller goes, or by the worker itself, which looks at the router
every second and stops the run once the router has ended.

The same holds for a call's inbox, where a caller reads what the call
sends back. Its reader (the router, an outside caller's waiter, or an
actor or function that calls something) reads it directly, and closes
it once its reads have ended. Its writer (the actor or
function answering the call) watches the reader, and lets the inbox go
once the reader has closed it, or is gone, or the call's kept time is
up. Each tells the inbox directly, and the later one has the inbox
delete itself, once both are done with it. Nothing else calls the inbox
or schedules anything into it. A call whose caller stopped past its
lease is interrupted; the caller hears so at its first read once it
runs again, within a second. If a reader or writer is stopped for good,
the inbox waits for someone who may never come: a small, bounded leak,
one inbox per such call. Deleting a call's inbox by hand ends
its call, interrupted for the caller; if the caller was stopped in the
middle of a read, Golem fails it for good when it resumes.

A receipt's record is held the same way: by the actor that runs the
call, which lets readers in until the deadline, then lets the record
go; by each reader, until it is done; and by a waker of its own, which
sleeps until the deadline and tells the record. The record deletes
itself once all of them are done with it, and the waker then deletes
itself. Nothing schedules anything into the record. A reader stopped
for good leaves its record behind, one per such reader.

An actor's
`ShemWaker` agents (as many as it has had timers
at once) are its own and kept, so none is made on a later request's
path. Without `cleanup`, helper agents stay.

Golem makes an agent to address any id, so looking up or calling an id
never created would make an empty actor agent, and deleting it
afterwards would not be safe. So none is made. A sender reads the target
agent's metadata first, which makes no agent, and sends a message
straight to an agent that is there, or to one the message creates; a
message for any other agent is sent to no one, and a call of it ends
interrupted. No relay carries a message, and nothing is scheduled into
a helper that may be deleted. A lookup leaves nothing behind, as on
every other provider.

A caveat for operators: on Golem 1.6.4, an invocation through Golem's
REST API or CLI (`golem agent invoke`) that reaches an agent while
Golem is deleting it can abort the whole Golem server. It does so even
when the invocation repeats an idempotency key the agent already has,
because Golem reads the agent's status before it looks the key up.
Don't invoke Shem's helper agents (`ShemInbox`, `ShemFunction`,
`ShemFunctionInput`, `ShemCall` and the others) by hand while a call
may be ending; read them with `golem agent get` instead, which is
safe. The bug is reported to Golem (G32).

## Permission cards

Each actor agent type runs under a least-privilege card derived from the
whole application: it may read its own id and metadata (loading its
snapshot needs both) and the test flag `SHEM_GOLEM_TRACE` (for a
component with a `scope`, `SHEM_GOLEM_TRACE_<SCOPE>`: the scope in
capitals, other characters made `_`, as a Golem manifest accepts only
such names; two scopes of one suffix are refused), invoke
`deliver` only on the actor types it
requests, creates or is requested by, invoke the function worker only if
it calls functions, push to inboxes only if it streams, read the
status of routers and function workers (to watch a call's reader) and
the lease of an inbox it writes to, let a receipt's reader into its
record and watch a re-attached router there, ask the reaper of its
own and its peers' components for their revision. A sender, which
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

- A deploy leaves an agent Golem will not move on its old revision and
  says so, with Golem's reason, and `shem deploy golem` exits 1. That
  agent serves on its old code, its calls and its timers included, until
  a later deploy moves it: Golem cannot stop an agent short of deleting
  it, and Shem does not check a target's revision on the request path.
- Golem compares agent names in kebab-case, so `counter` and `Counter` are
  one name; `host` refuses two such actor types in one component.
- An actor whose key would make an agent id over 512 bytes is hosted by an
  agent keyed by the key's SHA-256.
- A receiving function polls its input agent every 50 ms while elements
  arrive, backing off to once a second. A function that does not
  receive has no input agent.
- A function call is cancelled through a Golem promise its worker makes
  and awaits beside the run, and tells the caller with its first answer.
  The caller's cancel completes the promise, which wakes the worker even
  when Golem has suspended it, and the run is interrupted at once.
  Golem has no API of its own to end a running invocation with a
  result.
- What a callee holds of a caller's input is bounded for every caller
  outside an actor, over HTTP and from a function's worker
  ([What a callee holds of its input](/docs/guides/streaming/#what-a-callee-holds-of-its-input)).
  Once a sender holds half the bound unapplied, or the element in hand
  does not fit, it asks the callee once how far it has got. An actor
  answers in its call's inbox once it has applied every element sent
  before the ask, and the sender's next poll hears it. A function call's
  worker says what its run has taken whenever it reads the call's input,
  and the sender reads that. Over HTTP the router reads a request's body
  only as it may send, so the client is held back too. An actor's own
  calls are bounded in ticket 111's next stage.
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
- A function that awaits a Golem promise itself (`Agents.Promises.await`
  in its own code) must complete it before returning. Golem does not
  finish an invocation while an await it started is pending, even once
  its code has returned (G52), so a run interrupted in such an await, or
  one that leaves the await behind in another fiber, leaves its worker
  suspended for good. Shem completes the promises it awaits itself at
  each run's end; it cannot see the function's own. Such a worker gets
  no other call: its slot waits until Golem says it is idle, and after
  60 s Shem leaves it (never deleted, one agent each time) and makes a
  fresh one in its place.
- Don't interrupt a promise await: complete the promise instead. Shem
  interrupts a run that is cancelled, fenced or left by its caller, and
  a timeout or race interrupts the side that loses. An await interrupted
  that way stays open, and Golem delivers its completion later anyway.
  A later replay of the worker, from its creation, can then stop for
  good where that delivery is recorded (G69). So await uninterruptibly,
  to the promise's completion, and stop early by completing the promise
  from whatever would have interrupted the await. Shem's own awaits work
  this way. Mark a promise released before you try its completion, and
  start no await of it after that: if the completion fails, a late
  uninterruptible await waits forever. Shem's own awaits check that mark
  as they begin. An await that began before the mark asks Golem for its
  result only when the JavaScript runtime next polls it, so it can start
  after the completion; a successful completion answers it at once.
  A failed completion cannot leave it blocked on Golem 1.6.5: completing
  an agent's own promise either answers or traps the invocation, which
  Golem retries from its history, so your code never sees the failure
  and goes on to wait.
- Don't interrupt a durable sleep or call either. One cut that way is
  recorded as cancelled, and the order of that record against the run's
  other completions is the scheduler's, which a later replay can fail to
  reproduce (G69's fourth sighting). Shem's own loops inside a run (its
  input poll and its caller watch) sleep in steps of 250 ms and end at
  the next step once the run has ended, and are never interrupted. A
  cancel, a fence or a caller gone still interrupts the function's own
  run, as the law says, so its sleeps and calls can be cut. For example,
  a wait of at most 30 seconds whose deadline is neither interrupted nor
  interrupts:

  ```ts
  const id = yield* Agents.Promises.create
  let done = false
  // (the deadline completes the promise; it never interrupts the await, and
  // it ends at its next 250 ms step once the await has returned)
  const deadline = yield* Effect.forkChild(Effect.gen(function* () {
    for (let left = 30_000; left > 0 && !done; left -= 250)
      yield* Effect.sleep(Math.min(left, 250))
    const why = new TextEncoder().encode("timed out")
    if (!done) yield* Effect.ignore(Agents.Promises.complete(id, why))
  }))
  const got = yield* Effect.uninterruptible(Agents.Promises.await(id))
  done = true
  yield* Fiber.await(deadline)
  ```

  While such an await is open, a cancel of the call takes effect only
  once the promise is completed.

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
  which waited for its load (20 s, once, in a test run).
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
  API and asks for a manual update (from the agent's snapshot) of every
  Shem agent below the new revision (actors, function workers, and
  Shem's inboxes, senders, logs and wakers), applied when the agent is
  next idle; never an automatic one, whose replay of the agent's history
  Shem refuses across a change of its protocol. It lists them a page at a
  time, each page given 120 s, as Golem scans all of an environment's
  agents for every page (its TODO is G54), and says each page's
  progress; a page that fails or runs past that ends the move, naming
  where it stopped.
  An owner and its wakers move as one unit: an actor's own wakers
  (keyed by its actor name, read from its tag, a structured field of its
  `deliver` method's description, its key and an index) and a
  record's expiry waker (keyed by its handle) are each asked their
  update only once the owner is on the new revision.
  A waker whose owner stays behind stays with it (a waker refuses a
  wake-up of the other protocol, and has nothing to arm again from); one
  whose owner's update is still queued is held, named, for a later move;
  and one no owner accounts for is not moved, and named, as on a move
  onto code built before the tag, which so fails loudly, agents-left,
  rather than splitting a unit. Across a
  protocol the move runs inside the deploy's gate, so no owner sends its
  wakers anything between its move and theirs.
  It names every agent whose
  update Golem refused or failed, with the reason; `shem deploy golem`
  then exits 1. An agent already at the new revision when its update is asked
  (moved meanwhile) counts as moved. An agent mid-invocation (a
  function call running or suspended in its run, a waker asleep until
  its time) finishes on the code it began with, and the deploy names it
  (`mid-invocation, each finishing on its code and moved when it
  ends`) without failing; it is moved when the invocation ends: a
  suspended one may never finish if what it awaits never comes, which
  is a Golem bug (G52). A call sent during the move succeeds or fails
  by name (`Unavailable`, `ProtocolRefused`, or `Deploying` while a
  deploy's gate is shut, below); none waits on. To skip the step,
  deploy with
  `npm run deploy -- -L --skip-agent-updates` (or
  `SHEM_GOLEM_SKIP_AGENT_UPDATES=1`): the agents stay where they are,
  and the deploy says so: each serves on its old code until a later
  deploy moves it.
- A deploy across a change of Shem's protocol drains before it deploys
  ([Deploys](/docs/guides/deploys/#on-golem-the-deploy-drains-first),
  decision 670). It shuts a gate, the environment secret `shemDeploy`
  that every Shem agent declares: the router answers every new request
  503 `Deploying` with a `Retry-After` (30 s), a waker holds its
  wake-up and a timer agent its kept call. It waits until nothing is in
  flight (two looks 3 s apart, at most `--drain-bound`, 120 s by
  default), deploys, moves every agent and lifts the gate, recording the
  protocol moved to; if the work does not end within the bound it
  deploys nothing, names each agent still in flight and how long, lifts
  the gate and exits 1. The gate holds while its lease is live: the
  deploy renews it every 20 s, so a deploy that dies stops gating within
  60 s, and a later deploy clears it. Code of a protocol past the one
  recorded (a bare `golem deploy` across it) answers 503 `Deploying`
  until a `shem deploy golem` has moved the agents. `golem.yaml` gives
  each environment the secret's default, `secretDefaults: <env>:
  shemDeploy: "{}"`, which Golem applies only when the secret has no
  value; the deploy refuses an environment without one. Each request
  reads the gate once, a host call of the executor (about 4 ms idle,
  17 ms under load, on Golem 1.6.5); how soon a changed secret reaches
  an agent is measured (at most 400 ms under load), not bounded by
  Golem, which keeps an environment's secrets in a cache refreshed on
  each read and dropped by the registry's change event.
- Shem's helpers (an actor's wakers, a caller's word that room has come)
  carry the version of Shem's Golem protocol. An actor refuses a
  helper's wire of another protocol, as Cluster refuses a runner of
  another protocol: it acts on nothing of it and logs why, naming both
  versions. Its own timers are armed again from its state, so no work is
  lost.
- Every call between Shem's own agents carries that version too, with
  its parameters inside. A call of another version is refused by name:
  the caller's call fails with `ShemProtocolRefused`, and no agent
  fails. So when a deploy upgrades Shem itself, an agent still on the
  old code has its calls refused until the deploy's move reaches it;
  there is no compatibility with earlier Shem versions. Your own
  operation that meets such an agent, such as cancelling a timer it
  keeps, attaching to a receipt it holds, or calling it, fails
  `Unavailable` with the reason `ProtocolRefused` and `ran: false`
  (over HTTP, 503): nothing was done, so trying again once the move
  is done is safe. A refusal is never read as "no such actor". The
  `Unavailable` names your actor or function, not Shem's agent type;
  its reason's `detail` begins with the call (`alarmrun/a-1.cancelTimer:
  ...`) and names the agent that refused and both protocols. A calls
  listing that meets a record or a function worker of the other
  protocol names it as Shem's (kind `shem`, "Shem's function worker
  ShemFunction(...)"), never as an actor: its owner is in the state it
  will not show. Nor is a
  failed read of Golem's agent metadata read as "not there": a
  transient one is read again under its bound and a permanent one fails
  the call by name, so Shem never asks for an agent to be made that may
  already exist. A call's writer watching its caller reads a caller
  Golem says is gone (deleted, say) as ended, and ends the call; any
  other failed read is looked at again, a lasting one named once in the
  log `fork-failed`.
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
  for it. A pool of shared inboxes removed that wait for a time; with
  it, from its receipt to its answer, a request to an existing actor
  took at most 3.28 s during a deploy in 18 of 19 kept test runs, and
  the provider's test holds each to 5 s. Calls share pool inboxes
  again (above), never deleted, so a request no longer waits for an
  inbox of its own during a deploy. In the nineteenth, Golem paused one
  actor's invocation for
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
- A pooled function worker and a timer agent snapshot at the end of
  every invocation, so a resume replays only the run under way. Replaying
  a worker's whole history took 3.6 s for 4232 entries, and a replay can
  stop for good in an earlier run's record (G69). Golem has no call by
  which an agent snapshots itself at a time it chooses (G71), so the
  bound comes from the policy: every invocation. On Golem 1.6.4 a count
  of more than one could be reset before it was reached (G61). Golem
  1.6.5 counts per agent.
- Golem 1.6.4 can stop creating agents altogether. Under load, one
  call's creation of a new agent never finished. For 300 s no other
  agent was created either, while calls into agents already running
  went on. The hold ended only when the request behind that call was
  dropped. Shem's bound on a started call cannot help here, because
  the callers that would have to answer are agents that cannot be
  created. A client's own timeout is what ends its wait, and a restart
  of Golem's server is the remedy.
  - A probe with no Shem code did not reproduce it: 7,680 agents
    created two at a time in one invocation, with and without
    cancelled requests.
  - So no Shem-side avoidance is known, and none of Shem's patterns is
    shown to cause it.
- A request whose client goes away during the first resolution of an
  agent type makes every later Golem REST invocation of that type
  (`invoke-agent`, `create-agent`, `golem agent invoke`) hang until the
  server restarts. This is reproduced on demand.
  - Shem's routers go through Golem's HTTP API, whose caches are safe
    against this.
  - Shem's own REST calls (metadata, interrupt, resume, oplog, update)
    resolve no agent type.
  - Only scripts that invoke Shem's agents through the CLI or REST can
    meet it.
- On a Golem plan with a finite per-executor agent limit, Shem's chains
  of awaited calls can deadlock under load. This is a known bug, being
  fixed. A Golem agent that awaits another keeps its slot, so once the
  slots are full, the agents it awaits wait for one for ever. A router
  awaiting an actor, or a function's worker awaiting its input agent,
  is such a chain. The local server's plan is unlimited, so it does not
  occur there.

## Testing

The provider's tests run on throwaway Golem servers, never on one on
the default ports. Each server runs fresh on ports the OS picks, under
the OS's temporary directory, and is deleted at the end. Set
`SHEM_GOLEM_TMP` to an absolute directory to keep the harness's
directories elsewhere. A script run without a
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
