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

It offers the ordinary client API: calls and streams, idempotency keys and
interruption. It does not yet offer `create`, receipts or receiving
methods (a bug: see [What differs](#what-differs-between-providers)).

| Behind | Keys and interruption | Stream elements |
| --- | --- | --- |
| `Http.handler`, Cluster | reach the actor | as they are yielded |
| Cloudflare Worker | forwarded (only keys tested) | each element, then end |
| Golem's router | do not reach the actor | arrive with the end |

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
  interruption); its alarms end at the start of 2189; a deployed Worker
  sees a client's disconnect only with `enable_request_signal`.
- Latency differs: a Golem receiving function polls every 50 ms, backing
  off to a second.

**Known bugs** (being fixed, each a ticket):

- A function's `triggerAt` is not kept in the store on memory and SQLite
  [#1][t1].
- Through Golem's router, keys, interruption and sent elements do not
  reach the actor [#2][t2], and a stream arrives with its end [#3][t3].
- Cloudflare forwards interruption, but only keys are tested [#4][t4].
- `Http.provider` has no `create`, receipts or receiving methods, and
  Cluster does not serve receiving methods over HTTP [#5][t5].
- A `Store` without `ids` resumes pending work late on SQLite and
  Cluster [#6][t6].
- On Cluster, a receipt never submitted waits rather than failing [#7][t7].
- On Cloudflare, an evicted object resends its outbox late [#8][t8], and
  function calls run in the calling actor's object [#9][t9].
- Golem leaves helper agents behind, and Cluster's storage keeps
  everything [#10][t10].

[t1]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0001-a-function-s-triggerat-is-not-durable-on-memory-and-sqlite.md
[t2]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0002-golem-s-router-drops-idempotency-keys-interruption-and-sent.md
[t3]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0003-golem-s-router-delivers-a-stream-all-at-once.md
[t4]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0004-cloudflare-an-aborted-request-interrupting-its-invocation-is.md
[t5]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0005-http-serves-less-than-the-client-api.md
[t6]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0006-a-store-without-ids-resumes-pending-work-late.md
[t7]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0007-cluster-a-receipt-never-submitted-waits-rather-than-failing.md
[t8]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0008-cloudflare-an-evicted-object-resends-its-outbox-late.md
[t9]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0009-cloudflare-function-calls-run-in-the-calling-actor-s-object.md
[t10]: https://github.com/jdegoes/shem/blob/main/shem-tickets/0010-storage-grows-for-ever-on-golem-and-cluster.md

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
