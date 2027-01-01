---
title: Providers
description: The same Shem actors and functions run in memory, on SQLite, on Effect Cluster, on Golem and on Cloudflare; what each provider offers.
---

A **provider** is the platform under a Shem program: it runs actors, keeps
their state, and carries calls between them. Your definitions and
implementations do not change between providers. You choose the provider
when you compose the program's Layers, or when you host it.

```ts
// on memory while you test
app.pipe(Layer.provideMerge(ShemProvider.memory))

// on SQLite, durable on one machine
app.pipe(Layer.provideMerge(ShemProvider.persistent),
  Layer.provide(ShemProvider.sqliteStore("shem.db")))
```

## The providers

| Provider | Program side | Callers outside |
| --- | --- | --- |
| [memory, SQLite](/docs/providers/memory-sqlite/) | `ShemProvider.memory`, `.persistent` | `Http.handler` |
| [Effect Cluster](/docs/providers/cluster/) | `host` (`shem-cluster`) | its runners' HTTP routes |
| [Golem](/docs/providers/golem/) | `host` (`shem-golem`) | Golem's `invoke`, `stream`, and an HTTP router |
| [Cloudflare](/docs/providers/cloudflare/) | `host` (`shem-cloudflare`) | the Worker's HTTP routes |

Memory, SQLite and Effect Cluster have no platform to deploy to. An
application on memory or SQLite is served by
[`shem serve`](/docs/guides/cli/#serving-shem-serve), which runs its
`Http.handler` on a port (in a container, `--host 0.0.0.0`, its SQLite
store on a volume); it verifies no request, so beyond loopback anyone
who can reach the port can call every actor. Its inspection routes
(`shem actors`, `shem inspect`) are open on loopback, off with `--no-inspect`, and
beyond loopback answer only through the module's `inspection` verifier.
Effect Cluster's runners serve HTTP themselves (`host`'s `http`). Golem
and Cloudflare deployments serve themselves.

One application module can run on each of them in turn, to tell a
provider's bug from the application's: written
[without its provider](/docs/guides/cli/#the-application-module), it
runs on the provider the `shem` command chooses with
[`--provider`](/docs/guides/cli/#choosing-the-provider---provider)
(`memory`, `sqlite`, `cloudflare-local` on Miniflare, `golem-local` on
a local Golem server), each with its limits listed there.

Effect Cluster, Golem and Cloudflare are packages of their own, so Shem's
core carries none of their code. Each imports `shem`, `shem/provider`
and, for its options checks, `shem/internal/function` (Cluster and
Cloudflare also `shem/internal/options`).

## Same code everywhere

Every provider runs actors through the same host and function calls
through the same executor, Effects and streaming Channels alike. So
harnesses, whose model steps are streaming function calls, run on all of
them. A crashed implementation, a function's or an actor handler's, is
reported as a defect, and its call ends as interrupted: one report on
every provider, `<function>: a defect; its call ends interrupted:
<defect>`, or `<actor>/<key> <method>: ...` for an actor. A provider that
runs calls with `executeCall` (from `shem/provider`) hands its own log that
report as it is, adding nothing.

A timer, or a call triggered at a time, never ends before its time on any
provider. Fractional times are rounded up to the whole millisecond that
alarms and stores keep. A provider written for Node waits with
`sleepUntil` from `shem/provider`, because Node's timers can fire a
millisecond before `Date.now()` reaches the time asked for:

```ts
import { sleepUntil } from "shem/provider"

// Never ends before Date.now() >= at, whatever Node's timer does.
yield* sleepUntil(at)
```

It keeps one law: after `sleepUntil(at)` ends, `Date.now() >= at`.

### An attach's bound, where the attach is served

Over HTTP an attach request waits at most `ATTACH_BOUND` (50 s), then
answers "still running" while its invocation runs on (see
[Long calls](/docs/guides/http/#long-calls-still-running)). By default
`Http.handler` keeps that bound by its own clock and the provider lets
the invocation go in process. A provider that serves the attach in
another process applies the bound there instead, so that leaving is one
answer from that process. If it were a second message sent beside the
request's end, the runtime could reorder the two, and the invocation
would be interrupted. It gets the bound as `AtBound` (from
`shem/provider`), given to its port's `start`:

```ts
import type { AtBound } from "shem/provider"

// In a port's start({ element, end, atBound }):
atBound?.take()   // the provider keeps the bound; Http.handler will not
const leaveAt = atBound === undefined ? undefined : Date.now() + atBound.bound
// Send what is left of the bound with the attach, and with every
// reconnect: Math.max(0, leaveAt - Date.now()).
// The serving side then answers once, either with the end or with
// "left", which the port passes on:
//   end(exit)        the invocation ended
//   atBound.left()   left at the bound, the invocation running on
```

A port that takes the bound keeps these laws:

- It ends the attach exactly once, by `end` or by `left()`, never both,
  and reports nothing after either.
- It calls `left()` only once the serving side has let the attach go
  with its invocation running on, so the abort that follows interrupts
  nothing.
- It counts the bound from the attach's start, and gives a reconnect
  only what is left of it.

The attach is then answered "still running" with the elements it gave,
its invocation runs on, and the next attach hears the end. A provider
whose attach is not built on a port does the same through the `Leave`
it reads from the call's context (`AttachLeave`). It sets `taken` as
the attach starts, and at the bound sets `leaving` and ends the call
interrupted. Cloudflare's actor object applies the bound itself; memory
and Effect Cluster decide leaving in process.

Shem's guarantees are the same everywhere: an actor runs one turn at a
time over its own state; each message is applied at least once (once
where a provider documents it), none is lost, and a retry is
deduplicated: a call of an actor's method runs at most once per
idempotency key, its retry within the callee's window hearing the kept
end, and one past it `Unconfirmed`
([Idempotency](/docs/guides/idempotency/)). Shem keeps no order between
messages. A function call cut
off (a restart, a runner's end, an eviction) runs again from the start,
and its caller hears one run only: each element once and that run's end,
or, when a later run begins after it had an element, interruption, once,
never elements of two runs. Memory, SQLite, Effect Cluster, Golem and
Cloudflare all keep this rule (Golem by never running a call again: it
recovers a cut-off call's agent by replaying its oplog, and the call goes
on). On every provider that runs a call again (memory, SQLite, Effect
Cluster and Cloudflare) the later run is then interrupted at once and
nothing of the call is kept.

A turn whose writes the store refuses is not applied and runs again, and
its caller hears the run that is saved, on every provider. A store that
keeps refusing holds the caller at most `ShemProvider.RefusedTurnWait`
(15 s by default): then it hears `Unavailable` (`StoreRefused`,
`ran: true`), on memory, SQLite, Effect Cluster and Cloudflare alike,
and the turn is still tried. The wait is measured from the first refusal
its current host sees; a move (Effect Cluster) or an eviction
(Cloudflare) starts it again. A refused message holds the actor's later
messages, so the one tried again goes first, on every provider. On
Golem no
Shem store write refuses a turn: an actor's state is kept by Golem's
oplog, and a turn cut short is retried by Golem, its caller hearing the
run kept and its state applied once.

### Idle actors

An actor with no open work leaves memory on every provider, and its
next message restores it from its snapshot, so idle actors cost no
memory. Effect Cluster passivates its entity, Cloudflare evicts its
object, Golem its agent, and memory and SQLite let its host go after
`ShemProvider.IdleTime` (5 minutes by default). Open work holds an
actor: an invocation it serves, a request it waits on (but a sleep),
or a message for it not yet applied. A timer it set stays with the
provider and wakes it. Its state is as it left it:

```ts
// memory and SQLite: let idle actors go after a minute
app.pipe(Layer.provideMerge(ShemProvider.memory),
  Layer.provide(Layer.succeed(ShemProvider.IdleTime, "1 minute")))
```

### A run asked to stop

A function run asked to stop keeps what it holds until it has ended,
on every provider. It is asked to stop when its caller is interrupted,
when every caller of its key has left, or when its provider closes.
Its uninterruptible part, such as a `WorkspaceLocal` write, always
runs to its end first. The laws:

- **Nothing is freed before the end.** A next call of the key never
  runs beside the run, and a provider closing waits for it.
- **An end that does not come is reported.** At the provider's
  mid-call bound, and at each one after it, the provider logs `shem:
  function <name>'s call <handle>, asked to stop <n> s ago, has not
  ended (still running, or its end lost): its key stays held`.
- **No caller hangs on it.** A next call of the key ends `Unavailable`
  with reason `RunUnended` and the same words once the run has gone
  one mid-call bound unended, counted where the run is held from when
  it was asked to stop (a call that comes later ends so at once). It
  ran nothing, `ran: false`, so it is safe to make again later.

```ts
// memory and SQLite: report an unended run every 10 seconds
app.pipe(Layer.provideMerge(ShemProvider.memory),
  Layer.provide(Layer.succeed(ShemProvider.MidCallBound, "10 seconds")))
```

On memory and SQLite the bound is `ShemProvider.MidCallBound` (30
seconds by default); on the others it is each provider's own mid-call
bound.

## What runs where

Effect programs (clients, `create`, `trigger`, `submit`, receiving
methods) run on memory and SQLite, the same program on either; Effect
Cluster's `provider` runs them too. The other providers host actors for
their platform's callers:

- **Effect Cluster** keeps every wire as a persisted cluster message, so
  actors, function calls and timers move to another runner when theirs
  ends.
- **Golem** runs each actor as a Golem agent, recovered by Golem itself.
- **Cloudflare** runs each actor as a Durable Object behind a Worker.

On those three, each provider's `host` checks at compile time that the
program is whole: its `functions` Layer implements every function the
actors call, and (on Cluster and Cloudflare, where every actor type is
hosted together) every actor type they create or call is hosted.

## Calling from anywhere: `Http.provider`

`Http.provider(url)` is a client-only provider. Effect code anywhere uses
it to reach actors served behind HTTP, by `Http.handler`, an Effect
Cluster runner, the Cloudflare Worker, or the Golem app's router:

```ts
const env = ShemProvider.remote({ actors: [Counter] }).pipe(
  Layer.provideMerge(Http.provider("https://shem.example.com")))
```

It offers the whole client API: calls and streams, idempotency keys and
interruption, `create`, receipts and methods that receive (see
[HTTP](/docs/guides/http/)), and each of those servers serves all of it.

| Behind | Keys, interruption | Stream elements | Create, receipts, receiving |
| --- | --- | --- | --- |
| `Http.handler`, Cluster | reach the actor | as they are yielded | served |
| Cloudflare Worker | reach the actor | each, then the end | served |
| Golem's router | reach the actor | as they are yielded | served |

## What differs between providers

A program means the same thing on every provider. Where a provider
behaves differently, that is a bug, and it is fixed; only what a platform
makes impossible to fix stays, and is listed here, so you know exactly
what you get.

**Platform limits** (these stay):

- Memory and SQLite run in one process; several processes sharing actors
  is Effect Cluster's job.
- Effect Cluster's runners share one SQLite file (one machine, or a
  filesystem SQLite trusts) and host the same actor types; a killed
  runner's actors resume once its shard locks expire (fifteen seconds by
  default), and a runner only stalled that long is fenced: it writes
  nothing more of what it held. It is for one node: a process stopped
  while it holds the file's write lock (a debugger, a frozen VM,
  `SIGSTOP`) stops every other writer on the file, since SQLite cannot
  take the lock back; the runners wait and keep their shards, renew
  their locks within seconds of the lock's release, and a runner closed
  meanwhile ends its close within a lease, one statement in flight and
  Effect Cluster's entity termination timeout.
- Effect Cluster takes a process whose calls from Effect code wait as
  gone once it has not renewed its lease for ten seconds, and no runner
  can tell a process gone from one only stalled that long (a GC pause,
  blocking work, `SIGSTOP`, a laptop's sleep). So a process stalled that
  long has those calls still running interrupted, as if their callers
  had gone away: each caller hears interruption, and each invocation is
  interrupted. On memory and SQLite, one process, a stall interrupts
  nothing. A call that had ended before is not affected: its record
  keeps the end 15 minutes, and a caller that resumes within that hears
  it. Cloudflare's Worker keeps a lease too, one per request, with the
  same 10 seconds and the same fence.
- Golem compares agent names in kebab-case, hashes keys that would make
  an agent id over 512 bytes, and pins `effect` to its SDK's version.
- Golem can refuse to move an agent to new code, and cannot stop one
  short of deleting it. A deploy leaves such an agent where it is, says
  so, and `shem deploy golem` exits 1; the agent serves on its old code,
  its calls and its timers included, until a later deploy moves it.
- Cloudflare stores large snapshots and wires in chunks of at most 60,000
  characters (a write still refused drops the wire, and its caller hears
  interruption; a trigger, kept first, is retried, as on memory and
  SQLite); its alarms end at the start of 2189; a caller's going
  away reaches the actor only under the `enable_request_signal`
  compatibility flag (on by default from compatibility date 2026-11-17).
  An interruption the Worker sends (a caller going away, or one that
  hears interruption because its run was lost) is sent until the object
  applies it or keeps it to apply; it is lost only if the object's
  storage refuses every write for as long as the runtime keeps the
  Worker's request alive, since there is then nowhere to keep it.
- Cloudflare keeps the elements an actor or a function call has for a
  caller over HTTP in the object's storage until the caller
  acknowledges them, and keeps at most 10,000 elements and 8,000,000
  characters for one caller (when nothing is held, what comes next is
  held whole: one longer element, or all of one turn's elements); a
  call or a turn that would keep more waits for the caller to
  acknowledge, as a stream on memory waits for its consumer to pull,
  until the caller reads or its lease lapses. On memory, an actor's caller
  is sent every element as it is answered, and no turn waits for it.
- A Cloudflare Worker builds its `functions` Layer as its module loads,
  so a Layer that fails or names a missing remote function stops the
  Worker from starting, as elsewhere; but a Worker may not wait on I/O
  while it loads ("Asynchronous I/O (ex: fetch() or connect()), setting
  a timeout, and generating random values are not allowed within global
  scope", [workerd's error][global-scope], linking
  [Workers handlers][handlers]; [startup][startup] is "everything that
  happens before your Worker's handler is invoked"), so a Layer that
  waits on something asynchronous is built on the first `/fn/` request,
  and until it builds each `/fn/` request is answered 500 with its error.
  A `/fn/` request waits at most 30 seconds for a build still under way,
  then is answered 503 with `Retry-After`, which `Http.provider` reports
  as a defect. Actor routes do not wait for it.
- A caller whose call has started and then cannot reach the call's
  host waits at most its provider's mid-call bound: Cluster 47 s under
  `shardingDefaults`, Cloudflare 60 s, each settable per runner or
  Worker, and Golem 68 s from a function worker's last sign of life ([Deploys](/docs/guides/deploys/#when-the-callee-never-starts)).
  Past it the caller hears interruption if it has had elements of the
  call (as a caller whose run was lost after an element does
  everywhere), or `Unavailable` (`Unconfirmed`, `ran: true`) if it has
  had none. `Unconfirmed` means the outcome is not known: the call
  itself may go on to its end, its answer dropped, as a call whose
  caller went away may, or its provider may stop it sooner. Cloudflare
  stops it once its caller's lease lapses, about 10 s on. The
  case cannot arise on memory or SQLite. A caller whose callee
  never starts hears `Unavailable` at its provider's first-call bound
  on every provider
  ([Deploys](/docs/guides/deploys/#when-the-callee-never-starts)):
  `NotStarted`, not run, on Cluster, where the call is fenced, and
  `Unconfirmed`, run perhaps, on Cloudflare, where the Worker cannot
  tell whether its object opened it. A streaming
  caller whose run was lost after it had an element hears interruption
  as on every provider (above); on Cloudflare that interrupts the call,
  so its later run stops at once. A caller cut off is given, as it
  reconnects, the elements answered while it was away, each once.
- Long turns keep one law. An actor's handler is synchronous, so a turn
  awaits only by ending. A turn that runs without awaiting for longer
  than its provider's mid-call bound is taken as gone, and its callers
  hear `Unavailable` (`Unconfirmed`, `ran: true`) naming the bound. A
  call whose turns each end within the bound is live however long it
  runs, and an attach answers "still running" at its own bound. Keep
  long work in functions, or split it into turns:

  | Provider | A turn that never awaits |
  | --- | --- |
  | memory, SQLite | no bound: it blocks the process, callers included |
  | Effect Cluster | the caller's mid-call bound (47 s by default) |
  | Golem | 68 s, fixed |
  | Cloudflare | the platform's CPU limit, not Shem's |

  Example: on Golem, a call of 5 minutes whose turns each run 20 s and
  then wait on a 1 ms timer answers its result; one turn that spins for
  3 minutes answers 500 `Unavailable` within about 2 minutes, its words
  naming the mid-call bound (68 s). On Cluster a call of such turns run
  back to back with no pause is taken as gone too, for now (ticket 384).
- Latency differs: a Golem receiving function polls every 50 ms, backing
  off to a second; Golem's router polls a stream's elements every 25 ms,
  backing off to a quarter of a second, and notices a caller gone while
  awaiting an answer once Golem ends its router (about 2 s after the
  client went), or else once its lease lapses (10 s without a poll), as
  every provider does.
- Golem deletes a call's helper agents, and the agent it makes to address
  an id never created, only through its REST API, so the Golem provider's
  `host` needs its URL and a token (`cleanup`).
- After a deploy, Golem's router's first request to an actor whose agent
  earlier code made waits while the agent is moved to the new code (a few
  seconds, and at most 40 s: a move that takes longer, as one of up to
  about 50 s observed on a revision Golem has not yet started, is
  answered 503 while it goes on), and interrupts an
  invocation that agent is running. An agent it cannot move is answered
  503.
- Golem loads a deployment's new code at its first use, after traffic
  has switched to it, and that load has held the first request after a
  deploy for 30 s to over two minutes (measured on Golem 1.6.1 on
  macOS; longer the more code the server holds loaded). The Golem
  provider's `npm run deploy` holds the new deployment back until its code is loaded
  (through a local proxy in front of Golem's REST API, loading each new
  revision with a throwaway agent), so requests during the deploy are
  served by the earlier code and none waits for the load (a router never
  moves an actor ahead of the current deployment, which before let some
  requests on an aged server wait 10 s to 22 s).
  Requests during a deploy can also wait for Golem itself: once its
  executor's component cache is full, Golem holds the creation of
  agents, which every request through the router makes (its own
  ephemeral agent, and a new actor's), while the server compiles or
  loads code (up to 31 s measured; a server restart or a larger cache
  removes it). A call's inbox is one of a fixed pool made at deploy,
  so it adds no second wait.
- Testing recovery on demand
  ([`shem restart`](/docs/guides/cli/#testing-recovery-shem-restart))
  differs by what each platform lets be restarted. Memory keeps nothing
  to restart over, so it is refused. On SQLite under `shem serve` the
  whole application restarts, gracefully or as a crash, but not one
  actor (one provider holds every actor). On Miniflare
  (`--provider cloudflare-local`) one actor is its object evicted, and
  the whole application is Miniflare restarted over its storage. On a
  local Golem server (`--provider golem-local`) one actor is its agent
  interrupted and resumed, or crashed.
  Deployed Cloudflare has no eviction that can be commanded from
  outside the Worker, so it is not offered. An Effect Cluster runner
  is restarted by its host (killing one is the test, and its shards
  move). Golem drops an interruption of an idle agent, and Shem's actor
  agents are idle between turns, so restarting one actor between turns
  cuts nothing (`restart` reads its oplog after the command and answers
  `"cut": false`); a cut lands only on an agent mid-turn. A simulated
  crash leaves no record, so `--crash` answers `"cut": null`.

**Known bugs:** what happens to work in flight when new code is deployed
is designed (decision 409) but not yet built on any provider
[#13][t13]. On Golem, an agent keeps the code it was created with until
it is updated. Golem's router updates an actor's agent made by earlier
code before it addresses it, so an agent that hung before tickets 20 and
26 were fixed answers the router again, and an agent it cannot move is
answered 503, never sent the call. Nothing yet updates an agent reached
any other way (another actor's call, a scheduled call, or none at all);
that is ticket 13's.

What a caller holds unread is bounded on memory, SQLite, Cloudflare,
Effect Cluster and Golem alike, over HTTP too (see
[What a caller holds](/docs/guides/streaming/#what-a-caller-holds)).
What a callee holds of its input is bounded on memory, SQLite,
Effect Cluster and Cloudflare, and on Golem for every caller outside an
actor, an actor's own calls there in ticket 111's next stage
(see
[What a callee holds of its input](/docs/guides/streaming/#what-a-callee-holds-of-its-input)).
A cycle of actors waiting on each other's streams ends
`BackpressureCycle` on memory and SQLite, and on Effect Cluster only if
it can be seen as exactly there (ticket 111); on Cloudflare and Golem,
and through a function run anywhere, a cycle waits (decision 800; see
[When two parties wait on each other](/docs/guides/streaming/#when-two-parties-wait-on-each-other)).

[t13]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0013-deploying-new-code-while-work-is-in-flight-has-no-story.md
[global-scope]: https://github.com/cloudflare/workerd/blob/db9389200ce743c21176e2f6987a8740657a5bc0/src/workerd/io/io-context.h#L627-L633
[handlers]: https://developers.cloudflare.com/workers/runtime-apis/handlers/
[startup]: https://developers.cloudflare.com/workers/observability/errors/#validation-errors-10021

## Listing live actors

[`shem actors`](/docs/guides/cli/#live-actors-shem-actors) and the route
behind it, [`GET /<actor>`](/docs/guides/http/#inspection-routes), list a
type's live actors on every provider, from what the platform already
keeps, behind the router's `inspection` verifier (403 without one):

- **Memory, SQLite**: the provider's actors, `created` and `active`
  stored with each snapshot write; served by `shem serve`, or by
  `Http.handler` given `inspection`.
- **Effect Cluster**: the SQLite store every runner shares, so any
  runner answers; `http: { port, inspection }`.
- **Cloudflare**: the account REST API's List Objects, each object then
  asked for the actor it holds (which wakes it); needs an account id and
  an API token with a read-only Workers permission (`api`), else 501.
- **Golem**: the component's `Shem<D>` agents, from Golem's host, with
  no times; needs `cleanup`, else 501.

Cloudflare needs the account id and an API token with `Workers Scripts
Read` or `Workers Metadata Read-Only`, given to `host` as `api`
(`ShemCloudflare.apiFromEnv` reads `CLOUDFLARE_ACCOUNT_ID` and the
secret `SHEM_CLOUDFLARE_API_TOKEN`); its requests count against
Cloudflare's API limit (1,200 per five minutes per user, shared with
deploys). Golem needs `cleanup` because only its reaping removes the
agents Golem makes for ids looked up but never created, which would
otherwise be listed, and because it lists through Golem's REST API:
one `workers/find` listing per request, paged, at most 10,000 agents
of the component (503 beyond). Each actor's `created` is Golem's
`createdAt`; Golem keeps no last-active time, so there is no
`active`. An actor whose key is too long for an agent id (kept as a
hash) is not listed. Listing agents is an administration API on Golem
and on Cloudflare: Shem uses it only behind the inspection gate, in
the CLI, deploy scripts and tests, never when delivering a call.

## An actor type's methods

[`shem methods`](/docs/guides/cli/#an-actor-types-methods-shem-methods)
and its route,
[`GET /<actor>?methods`](/docs/guides/http/#an-actor-types-methods),
list a type's methods and their JSON Schemas behind the same
`inspection` verifier. Every router (`Http.handler` for memory,
SQLite, Cluster and the Cloudflare Worker, and Golem's) answers it
from the definitions it serves, asking the platform nothing: the body
is the same on every provider, and reading it wakes no actor (no
Durable Object, no Golem agent).

## An actor type's modes

[`shem modes`](/docs/guides/cli/#an-actor-types-modes-shem-modes) and
its route, [`GET /<actor>?modes`](/docs/guides/http/#an-actor-types-modes),
list the modes and `next` transitions of the implementation a server
hosts, behind the same `inspection` verifier. Every router answers it
from the implementation its host was given (Cluster's runner, the
Cloudflare Worker and Golem's router each keep theirs), asking the
platform nothing: the body is the same on every provider, and reading
it wakes no actor. A router that does not host the type answers 501.

## An actor type's static graph

[`GET /<actor>?permissions`](/docs/guides/http/#an-actor-types-static-graph)
lists what the implementation a server hosts may reach,
`Actor.permissions` of it: the functions and actor types it may call
and create, and the core capabilities it uses. It sits behind the same
`inspection` verifier and is answered as the modes are, from the
hosted implementation, alike on every provider and waking no actor.

## Inspecting one actor

[`shem inspect`](/docs/guides/cli/#one-actor-shem-inspect) and its
route, [`GET /<actor>/<key>`](/docs/guides/http/#one-actor), show one
actor's state, mode, open calls, served invocations, timers and outbox
on every provider, behind the same `inspection` verifier. The same
calls give the same state, mode and calls on each; each reads where it
keeps the actor, and none creates one for a key never created (404):

- **Memory, SQLite**: the actor's snapshot (the hosted one, or the
  store's row) and its timers.
- **Effect Cluster**: the shared store's row, so any runner answers;
  its timers are those still in the actor's stored outbox (a timer
  handed to Cluster's own message storage is not shown).
- **Cloudflare**: the object's storage (its snapshot, alarm timers and
  stored sends), which wakes the object.
- **Golem**: a read-only method of the actor's agent, asked only once
  Golem's agent metadata says the agent exists; each inspect is an
  invocation, so it is an entry in the agent's oplog.

## Listing kept calls

[`shem calls`](/docs/guides/cli/#what-is-kept-shem-calls) and its route,
[`GET /?calls`](/docs/guides/http/#kept-calls), list the calls a
provider keeps for later (receipts, triggers not yet applied, calls at
a time with when they are due), behind the same `inspection` verifier.
Listing runs, applies and removes nothing:

- **Memory, SQLite**: every scope, from the receipts' records, kept
  triggers and timers.
- **Effect Cluster**: every scope, from any runner: receipts from the
  shared store, triggered and timed calls from Cluster's message
  storage.
- **Cloudflare**: one actor from its object, with no API; anything
  wider needs `api`, else 501.
- **Golem**: receipts and functions' timed calls, which are agents,
  through Golem's REST API (`cleanup`, else 501); one actor's timed
  calls from its agent.

On every provider an actor's timed calls are listed one actor at a time
(its actor and key in scope): a wider listing leaves them out and says
so (`actorTimers`).

## Following events

[`shem events`](/docs/guides/cli/#as-it-happens-shem-events) follows
the calls as they are delivered, one line per wire, from where each
provider can see them:

- **Memory, SQLite**: `GET /?events` over `shem serve` (or any
  `Http.handler` with an `inspection` verifier), which streams
  `ShemProvider.events`.
- **Cloudflare**: the Worker answers 501; each object writes each event
  to its log, read with `shem events --wrangler <worker>` through
  `wrangler tail` (which may sample a busy Worker).
- **Golem**: the router answers 501; each actor's agent's oplog
  records each wire delivered to it, read for one actor with `shem
  events <actor> <key> --golem`, which follows that oplog through
  `golem agent oplog` (no log line is written per call).
- **Effect Cluster**: 501, no stream of its events yet.

## An actor's history

[`shem history`](/docs/guides/cli/#turn-by-turn-shem-history) shows an
actor's turns (input, wires sent, state after) where its provider keeps
a log of them, read natively, never replicated by Shem:

- **Golem** keeps one: each agent's oplog, which its router reads
  through Golem's REST API with its `cleanup` credentials (`GET
  /<actor>/<key>/history`; 501 without `cleanup`), and `shem history
  <actor> <key> --golem` through `golem agent oplog`. It starts at the
  agent's creation; a body Golem left out shows its size.
- **Memory, SQLite, Cloudflare** keep an actor's latest snapshot only
  (`shem inspect` shows it): no history, exit 5.
- **Effect Cluster** keeps an actor's inputs in its message storage
  only until Shem's collector deletes them (an hour), and none of its
  states: not shown as a history, exit 5.

Their routers' `GET /<actor>/<key>/history` answers 501.

## Cancelling a submitted call

[`shem cancel`](/docs/guides/cli/#cancelling-a-submitted-call-shem-cancel)
and `Invocation.cancel` (`POST /<actor>/<key>/<method>/receipts/<handle>/cancel`)
interrupt a submitted call and answer how it ended, keeping one law on
every provider: once cancel has answered, every attach of the receipt
ends as its `end` says.

- **Memory, SQLite**: the receipt's record is read, and a call still
  running interrupted as an attached caller that goes away interrupts
  it; on SQLite across a restart too. In process on memory, a receipt
  from an earlier command names nothing (`cancelled: false`, with a
  note).
- **Effect Cluster**: any runner reads the call's record from the
  shared store and sends the actor its interruption, then waits for the
  end the actor writes.
- **Cloudflare**: the actor's own object reads the receipt and
  interrupts the call.
- **Golem**: the router interrupts the call with Shem's own
  interruption (as a caller that goes away does),
  not Golem's `cancel-invocation`, which cancels only an invocation not
  yet started.

A provider without it answers 501 (exit 5).

## Cancelling a timed trigger

A call triggered at a time (`trigger --at`, `Trigger-At`, `triggerAt`)
answers its timer's reference, and
[`shem timers cancel`](/docs/guides/cli/#cancelling-a-timed-trigger-shem-timers-cancel)
or `Invocation.cancelTimer` (`POST /<actor>/<key>/<method>/timers/<id>/cancel`,
`POST /fn/<name>/timers/<id>/cancel`) drops it if it has not fired,
keeping one law on every provider: after `{"cancelled":true}` the call
never runs, after any restart too; after `{"cancelled":false}` it ran,
runs or never existed.

- **Memory, SQLite**: Shem's own timer ids; the timer leaves memory,
  then the store, atomically against its firing. In process on memory, a
  timer from an earlier command is gone (`false`, with a note).
- **Effect Cluster**: the id is the timer's own message id (`Later.id`,
  a `RunAt`'s for a function); Shem records each pending timer in the
  shared store, and the cancel is a persisted message to the entity that
  keeps it, handled in turn with the timer's copies, so exactly one
  wins; a cancelled timer's copies are dropped when they arrive.
  Cluster's message storage is not read.
- **Cloudflare**: Shem's own ids on the timers it keeps in the actor's
  object (or the function's), deleted in one storage write under the
  lock the alarm holds; the object's alarm is not reset (woken early,
  it finds nothing due).
- **Golem**: an actor method's timed call among the actor's own timers,
  by its id, dropped by the actor; a function's by a timed worker of its
  own, whose `cancelTimed` and scheduled `run` Golem runs one at a time,
  the cancel a record `run` reads first. Made through the router or by
  `triggerAt` inside an agent alike, and listed by `shem calls`.

A provider without it answers 501 (exit 5).

## Choosing

- **Memory** for tests and development.
- **SQLite** for one durable process.
- **Effect Cluster** for several Node processes that share actors and
  survive a runner's failure.
- **Golem** for durable agents managed by Golem, with per-actor
  permissions.
- **Cloudflare** for actors on Durable Objects behind a Worker.

:::note[Preview]
The provider packages live beside Shem in its repository and depend
on it as a local package. None of them is published.
:::

## See also

- [Running a program](/docs/guides/running/)
- [HTTP](/docs/guides/http/)
