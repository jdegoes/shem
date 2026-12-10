---
title: Running a program
description: How a Shem program gets its implementations and a provider, composed as Effect Layers, and what the compiler says when one is missing.
---

A program written against definitions needs two things before it runs:
an implementation behind every definition it uses, and a **provider** that
runs actors and carries calls. Both are Effect Layers, so you compose them
the way you compose any Effect environment.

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

## Availability

Typed code needs only definitions. Getting a client adds nothing; when a
program calls one, `Fn.client(Price)(…)` or `Actor.client(Counter)(…).next()`,
the call's type gains a requirement:
`Fn.AvailableOf<Fn.SignatureOf<typeof Price>>` for a function, and
`Actor.ClientRequirements<typeof Counter>` (the provider and
`Actor.AvailableOf<typeof Counter>`) for an actor. Availability is
**evidence** that an implementation backs the definition where the call
runs.

Three kinds of Layer provide that evidence:

| Layer | Provides evidence for |
| --- | --- |
| `Fn.implement(F)(...)` | a function implemented in this process |
| `ShemProvider.host(impl, ...)` | actor types implemented in this process |
| `ShemProvider.remote({ functions, actors })` | definitions from elsewhere |

An actor's requirements are computed from its implementation: each function it
may call and each actor it may create, transitively. So hosting `counter`
also requires the functions `counter` calls.

## The pieces

**`ShemProvider.host(...impls)`** hosts actor implementations in this
process. It takes implementations made by `Actor.implement`, such as
`counter`, `Workspace.sandboxed` or `Harness.loop({ ... })`.

**`ShemProvider.remote({ functions, actors })`** declares definitions that
are implemented somewhere else. When the Layer is built, the provider finds
the implementation backing each definition. If it cannot, or finds one
built from a different definition, the Layer fails with `Unavailable`.

**`ShemProvider.register(F)`** offers a local function through the
provider, so `remote` can find it.

**The provider** is the platform:

| Provider | Layer |
| --- | --- |
| in memory | `ShemProvider.memory` |
| durable, one machine | `ShemProvider.persistent` over `sqliteStore(path)` |
| client only, over HTTP | `Http.provider(url)` |

The same program runs on memory or SQLite unchanged. See
[Providers](/docs/providers/) for Effect Cluster, Golem and Cloudflare,
which host actors with their own `host`.

## Where function Layers go

A function's Layer serves those it is provided to. Give it to each host
that calls it, or merge it into the whole environment with
`Layer.provideMerge(price)`, so plain Effect code can call it too.

Functions are provided per hosted type. That is how several harnesses run
side by side with different models: each `host` gets its own model Layer.

## A missing implementation

If a program needs an implementation that no Layer provides, it does not
compile. TypeScript prints the whole type it was checking, so the error can
be long; its last lines say what is wrong:

```text
Type 'FnAvailable<"price", ...>' is not assignable to type 'never'.
```

or `ActorAvailable<...>` for an actor. The fix is to provide that
implementation where the program runs: a `Fn.implement` Layer, a `host`,
or a `remote` entry.

Evidence is matched by definition, not only by name. A different
definition of the same name does not count.

:::caution[Shem's own functions are never remote]
`Timer.Sleep` and actor creation (`Actor.create(D)`) are answered by every
host, so `remote` refuses them. To let a program create an actor that is
hosted elsewhere, list the actor's definition in `actors`.
:::

## The provider's lifetime

A provider lives as long as its Layer's scope. When the scope ends, its
running calls are interrupted and it writes nothing more to its store. Keep
the Layer alive for as long as its clients, or an `Http.handler` built from
it, are in use.

## The registry

`ShemProvider.registry` is the untyped view of what the provider offers:
entries described by JSON Schemas, and dynamic calls with JSON. Typed code
does not need it; it is for code that discovers what is available at run
time. A function appears there once you `register` it.

## Limits

- `host` and `remote` provide evidence only for what their lists surely
  hold: a tuple's fixed elements, not an array that may be empty, nor a
  list typed as a union such as `cond ? [a] : []`.
- A definition typed as a union provides no evidence for its members.
- Hosting two implementations of one actor type is refused.

## See also

- [Implementations](/docs/concepts/implementations/)
- [Durability](/docs/guides/durability/)
- [Checks](/docs/reference/checks/)
