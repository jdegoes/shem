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
who can reach the port can call every actor. Effect Cluster's runners
serve HTTP themselves (`host`'s `http`). Golem and Cloudflare
deployments serve themselves.

One application module can run on each of them in turn, to tell a
provider's bug from the application's: written
[without its provider](/docs/guides/cli/#the-application-module), it
runs on the provider the `shem` command chooses with
[`--provider`](/docs/guides/cli/#choosing-the-provider---provider)
(`memory`, `sqlite`, `cloudflare-local` on Miniflare; `golem-local` to
come), each with its limits listed there.

Effect Cluster, Golem and Cloudflare are packages of their own, so Shem's
core carries none of their code. Each imports `shem`, `shem/provider`
and, for its options checks, `shem/internal/function` (Cluster and
Cloudflare also `shem/internal/options`).

## Same code everywhere

Every provider runs actors through the same host and function calls
through the same executor, Effects and streaming Channels alike. So
harnesses, whose model steps are streaming function calls, run on all of
them. A crashed implementation is reported as a defect, and its call ends
as interrupted.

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

Shem's guarantees are the same everywhere: an actor runs one turn at a
time over its own state; each message is applied at least once (once
where a provider documents it), none is lost, and a retry is
deduplicated. Shem keeps no order between messages. A function call cut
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
  nothing more of what it held.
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
  Worker ([Deploys](/docs/guides/deploys/#when-the-callee-never-starts)).
  Past it the caller hears interruption if it has had elements of the
  call (as a caller whose run was lost after an element does
  everywhere), or `Unavailable` (`NotStarted`, `ran: true`) if it has
  had none; the call itself is not stopped: it goes on to its end. The
  case cannot arise on memory, SQLite or Golem. A caller whose callee
  never starts hears `Unavailable`
  (`NotStarted`) at its provider's first-call bound on every provider
  ([Deploys](/docs/guides/deploys/#when-the-callee-never-starts)): not
  run on Cluster, where the call is fenced, and run (perhaps) on
  Cloudflare, where the Worker cannot tell whether its object opened
  it. A streaming
  caller whose run was lost after it had an element hears interruption
  as on every provider (above); on Cloudflare that interrupts the call,
  so its later run stops at once. A caller cut off is given, as it
  reconnects, the elements answered while it was away, each once.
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
  the whole application is Miniflare restarted over its storage.
  Deployed Cloudflare has no eviction that can be commanded from
  outside the Worker, so it is not offered. An Effect Cluster runner
  is restarted by its host (killing one is the test, and its shards
  move). Golem ignores an interruption
  or a simulated crash of an idle agent, and Shem's actor agents are
  idle between turns, so restarting one actor between turns cuts
  nothing (`restart` answers `"cut": false`); a cut lands only on an
  agent mid-turn.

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

[t13]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0013-deploying-new-code-while-work-is-in-flight-has-no-story.md
[global-scope]: https://github.com/cloudflare/workerd/blob/db9389200ce743c21176e2f6987a8740657a5bc0/src/workerd/io/io-context.h#L627-L633
[handlers]: https://developers.cloudflare.com/workers/runtime-apis/handlers/
[startup]: https://developers.cloudflare.com/workers/observability/errors/#validation-errors-10021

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
