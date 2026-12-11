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

Shem's guarantees are the same everywhere: an actor runs one turn at a
time over its own state; each message is applied at least once (once
where a provider documents it), none is lost, and a retry is
deduplicated. Shem keeps no order between messages.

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
[HTTP](/docs/guides/http/)), and each of those servers serves all of it,
except that the Cloudflare Worker has no function routes (see
[What differs](#what-differs-between-providers)).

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
  runner's actors resume once its shard locks expire (five seconds by
  default).
- Golem compares agent names in kebab-case, hashes keys that would make
  an agent id over 512 bytes, and pins `effect` to its SDK's version.
- Cloudflare stores large snapshots and wires in chunks of at most 60,000
  characters (a write still refused drops the wire, and its caller hears
  interruption); its alarms end at the start of 2189; a caller's going
  away reaches the actor only under the `enable_request_signal`
  compatibility flag (on by default from compatibility date 2026-11-17).
- Latency differs: a Golem receiving function polls every 50 ms, backing
  off to a second; Golem's router polls a stream's elements every 25 ms,
  backing off to a quarter of a second, and notices a caller gone while
  awaiting an answer within about three seconds.
- Golem deletes a call's helper agents only through its REST API, so the
  Golem provider's `host` needs its URL and a token (`cleanup`).

**Known bugs** (being fixed, each a ticket):

- Cloudflare's Worker serves no function routes [#23][t23].
- On Golem, looking up an id never created leaves an empty agent behind
  [#24][t24].
- On Golem, re-attaching a receipt whose attach was interrupted waits for
  ever [#20][t20].
- Golem's router does not keep a function's `triggerAt` sent over HTTP
  (`Trigger-At`); `Http.handler` and Cluster's runners do [#21][t21].
- Through `Http.provider`, an actor's `triggerAt` waits in the caller's
  process, so it is lost if the caller stops [#25][t25].
- On Cloudflare, a function named in `ShemProvider.remote` that nothing
  implements fails at the first call, not at startup [#22][t22].

[t20]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0020-re-attaching-a-receipt-whose-attach-was-interrupted-waits-for-ever.md
[t21]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0021-through-http-provider-a-function-s-triggerat-runs-in-the-caller.md
[t25]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0025-through-http-provider-an-actor-s-triggerat-waits-in-the-caller.md
[t22]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0022-cloudflare-a-missing-remote-function-fails-at-first-call-not-at-startup.md
[t23]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0023-cloudflare-s-worker-serves-no-function-routes.md
[t24]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0024-golem-checking-a-never-created-id-leaves-an-empty-agent.md

## Choosing

- **Memory** for tests and development.
- **SQLite** for one durable process.
- **Effect Cluster** for several Node processes that share actors and
  survive a runner's failure.
- **Golem** for durable agents managed by Golem, with per-actor
  permissions.
- **Cloudflare** for actors on Durable Objects behind a Worker.

:::note[Early preview]
The provider packages live beside Shem in its repository and depend
on it as a local package. None of them is published.
:::

## See also

- [Running a program](/docs/guides/running/)
- [HTTP](/docs/guides/http/)
