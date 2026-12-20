---
title: Deploys
description: Deploy new code while actors have work in flight. The deploy moves every actor to the new code, state is read strictly through the new Schemas, and what cannot go on ends with a typed Unavailable.
---

A deploy is a restart in which the code changed. Shem keeps everything a
restart keeps: actors' state, their open invocations and streams, and
their pending requests. After the deploy, all of it goes on under the new
code. This page covers what carries over, how to change a state Schema
safely, and what happens to work the new code cannot take.

## The deploy moves every actor

A deploy moves every actor to the new code. Until it reaches an actor,
that actor serves on its old code; once it has, the actor's next turn
runs the new handlers, on its state read through the new Schemas.
Nothing moves an actor sooner: a request to an actor the deploy has not
reached yet is served on its old code (decisions 509 and 512). Shem
promises only that, though some providers move every actor at once
(below). Once moved:

- an invocation that was open when the old code stopped is ended by the
  new code;
- a stream that was open goes on, so its caller hears elements from both
  codes, in order, and then its end;
- a pending request is sent again from the new code;
- a function call in flight ends with one run, of the old code or the
  new, or is interrupted, as after any restart;
- an actor type or function that the new code no longer has waits for a
  host or an implementation, as a request to one not hosted yet does.

## Changing a state Schema

Each snapshot carries a fingerprint of the Schemas that wrote it. A
snapshot written by other code is read strictly: a key the current Schema
does not declare is an error, not dropped. Otherwise, old code that read a
newer state would lose the new field the next time it wrote the state.

- **Adding an optional field** reads the old states as they are.
- **Removing or renaming a field** needs a transform from the old shape.
  Strict decoding refuses the old state otherwise.

```ts
const V1 = Schema.Struct({ n: Schema.Number, note: Schema.String })
const V2 = Schema.Struct({ n: Schema.Number })   // `note` removed

// V2 alone refuses a V1 state ("Expected no excess property"): read both
const State = Schema.Union([V2, V1.pipe(Schema.decodeTo(V2,
  SchemaTransformation.transform({
    decode: ({ n }) => ({ n }),
    encode: ({ n }) => ({ n, note: "" })
  })))])

const counter = Actor.implement(Counter)({ state: State, /* ... */ })
```

A rename is the same: a union of the new shape and the old one, with the
old one decoded into the new.

## When the new code cannot read a snapshot

An actor whose snapshot does not decode under the new Schemas is not
hosted, and its snapshot is left exactly as it was. A later deploy whose
Schemas read it, such as the same change with its transform, or the old
code, picks the actor up where it was.

While it is not hosted:

- every caller of an invocation open in it dies with `Unavailable`;
- every new call to it dies with `Unavailable`, naming the actor and the
  reason ("its state does not decode under the current Schemas: ...");
- anything else sent to it is dropped and reported.

`Unavailable` (`ShemProvider.Unavailable`) is the tagged error Shem
already uses when it cannot reach what was called, as
`ShemProvider.remote` does for an implementation it cannot find. Shem
carries it as a defect, so a call's typed error stays the method's own:

```ts
const answer = yield* counter.get().pipe(
  Effect.catchDefect((d) => d instanceof ShemProvider.Unavailable
    ? Effect.succeed(-1)
    : Effect.die(d)))
```

## What `Unavailable` says

`Unavailable` carries two facts, each closed:

- `reason`, why, a tagged union: `NotHosted`, `NotRegistered`,
  `DefinitionDiffers`, `NoSuchMethod` (with `method`),
  `StateUndecodable`, `ArgumentUndecodable`, `ElementUndecodable` (with
  `from`, `"caller"` or `"callee"`), `EndUndecodable`, `NotMoved`
  (from a Golem router before Shem stopped moving agents on a request,
  ticket 102: it could not move the actor's agent), `NotStarted` (what
  the call needs did not start within the provider's first-call bound,
  below) and `StoreRefused` (the store kept refusing the call's turn for
  `ShemProvider.RefusedTurnWait`; the call is still tried, so it is
  `ran: true`). `why` gives the reason in words, and the message has
  both.
- `ran`, whether the call had begun. It is `false` only where Shem knows
  the callee did nothing of the call: it was refused before any handler
  ran. It is `true` where the call may have run, such as an invocation
  open since before the deploy, or an element or end of a call under way.

The two are kept apart because one reason comes either way. A removed
method ends a new call of it (`ran: false`) and an invocation of it
opened under the earlier code (`ran: true`).

The retry law follows from `ran`:

- **`ran: false`:** the call did nothing, so making it again is as safe
  as making it the first time, for any method. It stays `Unavailable`
  until code that serves it runs.
- **`ran: true`:** its effects may have happened. Make it again only if
  the method is idempotent, or with the same idempotency key.

```ts
const retried = counter.add({ by: 1 }).pipe(
  Effect.catchDefect((d) =>
    d instanceof ShemProvider.Unavailable && !d.ran
      ? Effect.andThen(Effect.sleep("1 second"), counter.add({ by: 1 }))
      : Effect.die(d)))
```

Every provider gives the same two facts for the same case (a removed
method's new call over HTTP is `NoSuchMethod`, not run; its open
invocation is `NoSuchMethod`, ran), and each provider's deploy tests
check both.

## Removed methods and values that do not decode

- **A method the new definition no longer has.** Each invocation of it
  left open ends `Unavailable` ("no such method m") when its actor is
  next hosted. A new call of it fails the same way; over HTTP it gets a
  404, which `Http.provider` reads back as `Unavailable`. The rest of the
  actor goes on.
- **An argument, element or end that does not decode.** If the receiving
  code's Schemas cannot read it, for example a request kept across a
  deploy whose argument type changed, the call ends `Unavailable`.

## When the callee never starts

A caller never waits for ever for a callee that never starts. Each
provider bounds how long a call waits for what it needs to start, its
first-call bound, derived from how long a start lawfully takes there.
Past it the call ends `Unavailable` with `NotStarted`:

- **Memory and SQLite** refuse a call to an actor or function that is
  not there before making it (`NotHosted` or `NotRegistered`,
  `ran: false`), so they never wait.
- **Effect Cluster** waits for a runner to open the call: 37 s under
  `shardingDefaults` (`ShemCluster.startBoundOf` for other settings),
  twice the time a shard lawfully waits for a new owner once its runner
  is gone. Past it, no runner holds the call's shard, and the call is
  fenced in the store, so it never runs later: `ran: false`.
- **Cloudflare** waits for the call's Durable Object to answer, when it
  opens the call and whenever it reconnects after the object was lost:
  60 s, twice the 30 s an object may hold off its requests while it
  starts. The Worker cannot tell whether the object opened the call:
  `ran: true`.

`NotStarted` means the caller had no element and no end of the call. A
call that has started has a mid-call bound instead: how long its caller
waits to reach the call's host again once it is lost, derived from how
long the host lawfully takes to come back. Past it, a caller that has
had elements hears interruption, as a caller whose run was lost after an
element hears everywhere, and one that has had none hears `Unavailable`
(`NotStarted`, `ran: true`). The call goes on where it runs, as one
whose caller went away. The case cannot arise on memory, SQLite or
Golem.

- **Effect Cluster** counts from the send of the first poll that goes
  unanswered: the first-call bound plus the 10 s a poll waits for news,
  47 s under `shardingDefaults` (`ShemCluster.midCallBoundOf`).
- **Cloudflare** counts the time the call's object is away: 60 s
  (`MID_CALL_BOUND`), the first-call bound, as a lost object starts
  again at the next request.

Set another on a runner or a Worker, at most 15 minutes (how long an end
is kept for a caller away):

```ts
// Effect Cluster: the callers on this runner
ShemCluster.host({
  actors, sqlite, runner: { port: 4000 }, midCallBound: "2 minutes"
})
// Cloudflare: the callers in this Worker
host({ actors, midCallBound: "2 minutes" })
```

`ran` decides the retry, as for every `Unavailable`:

```ts
const answer = yield* counter.get().pipe(
  Effect.catchDefect((d) =>
    !(d instanceof ShemProvider.Unavailable) ||
    d.reason._tag !== "NotStarted"
      ? Effect.die(d)
      : d.ran
        ? Effect.succeed(-1)
        : Effect.andThen(Effect.sleep("5 seconds"), counter.get())))
```

## Laws

These hold on every provider, as `test/deploys.ts` and the deploy
property check. The property covers every pair of deploys over seven
versions of an actor, with state, open invocations and open streams:

- **The deploy moves every actor.** An actor the deploy has not reached
  serves on its old code; once the deploy has moved it and read its
  state, its next turn runs the new code on that state. Tests check only
  this, not that a provider moves actors sooner.
- **Refusal keeps the snapshot.** A deploy that cannot read a snapshot
  leaves it as it was. Deploying code that reads it gives back the actor
  as it was before the refused deploy.
- **Did it run.** An `Unavailable` end says whether its call had begun
  (`ran`), so a caller knows whether making it again is safe.
- **No wait for ever.** A call whose callee never starts ends
  `Unavailable` (`NotStarted`) at its provider's first-call bound, with
  `ran: false` only where the provider has made sure it never runs
  (each provider's `start-bound` test).
- **One end.** An open invocation ends once. Its end comes from the
  first deploy that ends it: `Unavailable` from one that cannot host it,
  or the result of the code that finishes it.
- **No silent loss.** A state field is never dropped by decoding. It is
  kept, refused, or transformed by your Schema.

## On each provider

- **Memory and SQLite.** The process restarts on the new code.
- **Effect Cluster.** Runners are replaced one at a time, and an actor
  moves with its shard. Old and new code run side by side until the last
  old runner goes. Your code may differ between runners, but Shem's may
  not: a runner refuses to start beside a live runner of another Shem
  Cluster protocol (`ShemCluster.ProtocolMismatch`), even when both
  start at the same moment. The fix is to stop every runner, then start
  the new version ([Effect Cluster](/docs/providers/cluster/)).
- **Cloudflare.** Each Durable Object adopts the new Worker when it next
  starts.
- **Golem.** Golem keeps each agent on the revision it was made with
  until it is updated. Shem's deploy (`npm run deploy` in `shem-golem`)
  moves every actor's agent to the new revision, along with idle function
  workers:
  - each actor's agent gets a manual update from Shem's snapshot, applied
    when the agent next wakes;
  - the deploy reports each agent it could not move, with the reason;
  - a function call already running finishes on the code it began with;
  - an agent the deploy has not moved yet serves on its old code: the
    router sends a request to it where it is and moves nothing;
  - `npm run deploy -- --skip-agent-updates` skips this step, and each
    agent stays on its revision, on its old code, until a later deploy
    moves it;
  - an actor refuses a wire from a Shem helper of another protocol (a
    helper left on an earlier revision), and says so.

## Trying a deploy locally

`shem dev` ([the command line](/docs/guides/cli/#developing-shem-dev))
serves an application and reloads it on each change to its sources,
over the same store. Each reload is a deploy as this page describes, so
a changed state Schema, a removed method or work in flight behaves
locally as it will on a real deploy.

## See also

- [Durability and receipts](/docs/guides/durability/): what a restart keeps.
- [Values and Schemas](/docs/concepts/values/): how values cross the wire.
- [Effect Cluster](/docs/providers/cluster/) and
  [Golem](/docs/providers/golem/): each provider's deploy.
