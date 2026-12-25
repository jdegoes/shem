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

`Unavailable` carries these facts, each closed:

- `reason`, why, a tagged union: `NotHosted`, `NotRegistered`,
  `DefinitionDiffers`, `NoSuchMethod` (with `method`),
  `StateUndecodable`, `ArgumentUndecodable`, `ElementUndecodable` (with
  `from`, `"caller"` or `"callee"`), `EndUndecodable`,
  `NotStarted` (what the call needs did not start within the provider's
  first-call bound, below, and the call did not run: always
  `ran: false`), `Unconfirmed` (with `detail`: the provider cannot
  confirm the call's outcome, so it may have run, in part: always
  `ran: true`), `StoreRefused` (the store kept refusing
  the call's turn for `ShemProvider.RefusedTurnWait`; the call is still
  tried, so it is `ran: true`), `ProtocolRefused` (the callee runs
  another Shem protocol, or the actor's snapshot is of another format,
  across a Shem upgrade; see below), `Exhausted` (with `resource`,
  `"inbox"` or `"worker"`, and `limit`: a bounded resource the provider
  holds for calls in flight, such as Golem's pools, is all in use, so the
  call was not sent and is `ran: false`; over HTTP it is a 503 with
  `Retry-After`, and making the call again later is safe), `Deploying`
  (with `retryAfter`, seconds: the provider is deploying a change of
  Shem's protocol and takes no new call until it has drained and moved
  its agents, so the call did not run, `ran: false`; over HTTP a 503
  with that `Retry-After`; see [Upgrading Shem itself](#upgrading-shem-itself)).
  `why` gives the reason in words, and the message has both.
- `kind` and `name`, what it names: your actor or function (`actor`,
  `function`, by its definition's name), or, where no call of yours owns
  what failed, a piece of Shem's own work (`shem`, named as what it is,
  such as "Shem's record ShemInbox(...)", which an inspection listing on
  Golem can meet).
- `ran`, whether the call had begun. It is `false` only where Shem knows
  the callee did nothing of the call: it was refused before any handler
  ran. It is `true` where the call may have run, such as an invocation
  open since before the deploy, or an element or end of a call under way.
  It is always about your own call.
- `via`, set to `"callee"` when the `Unavailable` was passed on: a
  function you called died of one that a call it made met. `kind`,
  `name` and `reason` say what was unavailable (through a chain, the
  innermost), and `ran` is `true`, since your call ran.

The laws on these (decision 596): `via` set means `ran: true`;
`NotStarted` without it means `ran: false`; `Unconfirmed` without it
means `ran: true`. And a passed-on `Unavailable` always keeps
`via: "callee"`, whatever its reason: an `Exhausted` or a `NotHosted`
your function's own call met reaches you marked as passed on, never as
if your call had met it. A provider cannot build a `NotStarted` that ran:
`ShemProvider.notStartedFields` and `unconfirmedFields` take no `ran`,
and the wire refuses fields that break a law. A passed-on message says
it was a call yours made:

```text
Unavailable: a call it made, of the function stamp (Golem did not start
an agent the call needs in time; it may have run, in part)
```

`ran` and the reason are kept apart because one reason comes either way. A removed
method ends a new call of it (`ran: false`) and an invocation of it
opened under the earlier code (`ran: true`).

The retry law follows from `ran`:

- **`ran: false`:** the call did nothing, so making it again is as safe
  as making it the first time, for any method. It stays `Unavailable`
  until code that serves it runs.
- **`ran: true`:** its effects may have happened. Make it again only if
  the method is idempotent, or with the same idempotency key
  (`Idempotency.withIdempotencyKey`), which makes it the same call, so a
  run that did happen is not run twice. This covers `Unconfirmed` and
  every passed-on
  `Unavailable`.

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
Past it the call ends `Unavailable`, `NotStarted` where the provider
knows the call never began, `Unconfirmed` where it cannot tell:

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
  starts. The Worker cannot tell whether the object opened the call, so
  the call ends `Unconfirmed` (`ran: true`).
- **Golem** fences a function's run in its pool inbox before the
  router's deadline. A run refused there ends `NotStarted`; one whose
  refusing fence the inbox does not answer in time may yet begin, so
  it ends `Unconfirmed`.

`NotStarted` means the caller had no element and no end of the call,
and the provider knows it never began. A
call that has started has a mid-call bound instead: how long its caller
waits to reach the call's host again once it is lost, derived from how
long the host lawfully takes to come back. Past it, a caller that has
had elements hears interruption, as a caller whose run was lost after an
element hears everywhere, and one that has had none hears `Unavailable`
(`Unconfirmed`, `ran: true`). The call goes on where it runs, as one
whose caller went away. The case cannot arise on memory or SQLite.

- **Effect Cluster** counts from the send of the first poll that goes
  unanswered: the first-call bound plus the 10 s a poll waits for news,
  47 s under `shardingDefaults` (`ShemCluster.midCallBoundOf`).
- **Cloudflare** counts the time the call's object is away: 60 s
  (`MID_CALL_BOUND`), the first-call bound, as a lost object starts
  again at the next request.
- **Golem** counts from the writer's last sign of life, a function's
  worker or an actor's agent (the call's begin, its watch reading its
  lease, or an element or end it writes): 68 s,
  `FIRST_START` plus the longest gap of the watch (`IN_RUN_CAP`). A
  worker frozen in a Golem host call that never returns, or busy in its
  own code, shows none. The bound is fixed; it cannot answer a call
  whose agents Golem cannot create (G34).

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
    (d.reason._tag !== "NotStarted" && d.reason._tag !== "Unconfirmed")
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
  (`ran`), so a caller knows whether making it again is safe. `ran` is
  the caller's own call: passed on (`via`) means it ran, `NotStarted`
  never ran, `Unconfirmed` may have (`test/unavailable-reasons.ts`
  UR6, and the unhappy property on every provider).
- **No wait for ever.** A call whose callee never starts ends
  `Unavailable` at its provider's first-call bound: `NotStarted`,
  `ran: false`, only where the provider has made sure it never runs,
  else `Unconfirmed`, `ran: true`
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
  moves every Shem agent to the new revision by a snapshot update:
  - each agent (actors, function workers, and Shem's own inboxes,
    senders, logs and wakers) gets a manual update from its snapshot,
    applied when the agent is next idle; never an automatic one, whose
    replay of the agent's history Shem would refuse across a change of
    its protocol;
  - an owner and its wakers (an actor's, for its timers; a record's, for
    its deadline) move as one: each waker after its owner, and none whose
    owner stays behind, since a waker refuses a wake-up from an owner of
    the other protocol and nothing would arm it again; a waker whose
    owner is still mid-invocation waits, named, for a later deploy;
  - the deploy reports each agent Golem would not move, with the reason,
    and leaves it on its revision, a waker no owner accounts for among
    them (as on a move onto code built before an actor's wakers were
    named in its type, which so fails loudly rather than splitting a
    unit); `shem deploy golem` then exits 1;
  - an agent mid-invocation (a function call running, a waker asleep
    until a timer's time) finishes on the code it began with, and the
    deploy names it and moves it when it ends;
  - a call sent during the move either succeeds or fails by name
    (`Unavailable` with the reason `ProtocolRefused`, where it meets an
    agent of the other protocol, or `Deploying`, while a deploy across
    the protocol has its gate shut, [below](#on-golem-the-deploy-drains-first));
    none waits on;
  - an agent the deploy has not moved yet serves on its old code: the
    router sends a request to it where it is and moves nothing;
  - `npm run deploy -- --skip-agent-updates` skips this step, and each
    agent stays on its revision until a later deploy moves it;
  - an agent the deploy did not move serves on its old code, its calls
    and its own timers included, until it is moved: Shem does not check
    a target's revision on the request path (newest code wins only
    through the deploy's moves), and Golem cannot stop an agent short
    of deleting it;
  - an actor refuses a wire from a Shem helper of another protocol (a
    helper left on an earlier revision), and says so.

## Upgrading Shem itself

A Shem upgrade that changes a provider's protocol is a boundary. On
Effect Cluster and Cloudflare, work in flight across it may be lost: a
tell, a timer's call, an open call, a provider's own message. On Golem,
`shem deploy golem` drains it first (below), so nothing accepted is
lost. On every provider:

- nothing of it is read in another shape;
- each thing dropped is named in the log: the agent or entity, what it
  was, and both protocols;
- a caller waiting for a dropped call fails by name, `Unavailable` with
  the reason `ProtocolRefused`, instead of waiting on.

On Effect Cluster, each persisted message carries its protocol, and the
first runner of a new protocol drops the working records the earlier
one left, each named and counted by kind; actors' snapshots keep their
state. To lose nothing there, let work drain before upgrading Shem: no
open calls, and no timers due during the upgrade.

### On Golem: the deploy drains first

A Golem deploy across Shem's protocol, through `shem deploy golem`,
drains before it deploys (decision 670):

1. It shuts a gate. Every new request is answered 503, `Unavailable`
   with the reason `Deploying` and a `Retry-After` (30 s), before
   anything of it is read or sent. Shem's own new work waits too: a
   timer coming due, a kept function call, a record's expiry.
2. It waits until nothing is in flight: two looks, 3 s apart, find no
   Shem agent running, suspended in a call or with invocations queued
   (but those the gate holds, an actor's waker asleep until its timer's
   time), and no worker slot held. It waits at most `--drain-bound` (120 s by
   default).
3. It deploys, moves every agent by snapshot, and lifts the gate.

```sh
shem deploy golem -L --yes --drain-bound 300
```

The laws: no call accepted before the gate is lost, since it ends
before the deploy; a call made while the gate is shut does not run
(`ran: false`), so making it again after its `Retry-After` is safe; a
timer due while the gate is shut fires once, after the gate lifts; and
callers get 503 `Deploying` for at most the drain bound and the move.
If the work in flight does not end within the bound, the deploy deploys
nothing, lifts the gate, names each agent still in flight with how long
it has been, and exits 1: run it again with a longer `--drain-bound`,
or let that work finish first. A deploy that does not cross a protocol
shuts no gate.

Such a deploy must go through `shem deploy golem` (or `npm run deploy`
in shem-golem). A bare `golem deploy` shuts no gate and moves no agent,
and its new code then answers every request 503 `Deploying` ("its move
not done") until a `shem deploy golem` has moved the agents. The gate
is an environment secret, `shemDeploy`, that every Shem agent declares,
so `golem.yaml` gives each environment a default for it. The
`golem.yaml` that `shem deploy golem` writes has one for `local` and
`cloud`; for an environment you add, add its own, or the deploy refuses
and names the lines:

```yaml
secretDefaults:
  local:
    shemDeploy: "{}"
```

Each request reads the gate once, a host call served by Golem's
executor, not a call of another agent: about 4 ms idle and 17 ms under
load, measured on Golem 1.6.5. Two limits. A deploy from a revision
whose Shem has no gate drains, but that code takes new work all the
while, so the first such deploy can still lose work in flight; a
rollback onto such a revision is the same. And how soon the gate
reaches every agent is measured, not guaranteed: Golem bounds neither
how soon a changed secret reaches an agent nor its scheduler's 2 s
round, so the two looks are 3 s apart, past both and past the slowest
reach measured, 400 ms under load.

### Rolling back across a protocol

`shem rollback golem` across Shem's protocol goes through the same gate,
by the same code: it shuts the gate and drains before its switch, then
switches, moves the agents and lifts the gate. `--drain-bound` works as
for a deploy, and a drain that does not end switches nothing and exits
with status 1. The deploy records each deployment's protocol in the gate's secret,
as that deployment's own code answers it, so the rollback knows the
target's; a target with no record counts as a crossing, with a warning.

```sh
shem rollback golem 11 -L --yes --drain-bound 300
```

The law the gate keeps: a reader of protocol p is admitted only while
p ≤ `moved`. Every crossing, deploy or rollback, shuts the gate with
`moved` one below the target's protocol and lifts it to the target's
protocol only once its move has finished. So:

- if the deploy's or rollback's process dies, the gate stays shut: its
  lease lapses, but the target's code still answers 503 `Deploying`;
- running it again finishes the move: the deploy again, or `shem
  rollback golem <deployment>` naming the deployment now current, which
  finishes the move without a switch (naming the current deployment is
  otherwise a usage mistake);
- a finished move opens the gate even when it left agents behind: each
  is named and the command exits 1; each keeps its own code, with its
  helpers, and the protocol guard refuses wires across protocols to it.
- the lift records `kept`, the component and revision of every agent
  the move left off its target, whether queued mid-invocation, failed or
  held. A reader that `kept` lists is admitted past `moved` once no lease
  is live. So an agent a rollback leaves above the target, such as a
  waker held in its wake through the move, finishes that invocation on
  its own code and then takes its update, instead of waiting behind the
  gate for good. A shut carries no `kept`.

The law for `kept`: a reader of protocol p, component c and revision r
is admitted when no lease is live and either p ≤ `moved` or r is in
`kept[c]`.

A rollback onto code built before the gate is said with a warning: that
code reads no gate once it is current, so nothing holds new work off
while its agents move. One onto code built before the actor tag is said
too: the move cannot tell its wakers' owners, so each waker fails the
move by name.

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
