/**
 * The Effect Cluster `ShemProvider`: actors are cluster entities, so one
 * Shem program runs in one process or sharded across runners.
 *
 * - **An actor is an entity** `Shem/<name>` running the actor's host. Each
 *   activation restores the host from the `Store`, and every wire saves it
 *   (entity memory does not survive passivation or a runner's end).
 * - **Every wire is a persisted message** (`ClusterSchema.Persisted`),
 *   sent fire-and-forget, so entities never wait on each other and a wire
 *   outlives the runner that sent it or was to receive it: the cluster's
 *   message storage delivers it to whichever runner holds the entity next.
 * - **Each wire is applied once.** A wire carries an id. The message
 *   storage drops a second message with the same id (its primary key). The
 *   entity also drops an id it already applied: a runner that ends after
 *   saving but before the cluster recorded the reply gets the message again.
 * - **An outbox.** What a wire makes an actor send is saved with its
 *   snapshot and sent after. A restored actor sends again what was not yet
 *   handed to the cluster, under the same ids, so a runner that ends
 *   between the two loses nothing and sends nothing twice. Hosting an
 *   actor type wakes (`Wake`) each stored actor of it whose outbox holds
 *   sends, and so does taking shards over from a runner that died, for
 *   the actors of those shards, so one nothing else reaches sends them
 *   too; over a store that
 *   cannot list its ids, a turn that sends first saves such a wake of its
 *   own actor in the message storage.
 * - **Functions run in a `ShemFn` entity** per call. Elements and
 *   interruption reach the call wherever it runs. A call cut off by its
 *   runner's end runs again, with the same key, where the cluster sends it
 *   next (at least once, as on SQLite). A function's `triggerAt` from
 *   Effect code is a persisted `RunAt` to its call's entity, delivered at
 *   its time and answered once the call has ended, so it survives a
 *   restart; with no implementation of the function yet, it waits.
 * - **Timers are persisted messages** (`DeliverLater`, Cluster's
 *   `DeliverAt`): delivered at their time, whichever runner holds the
 *   entity. The runner that set one also sends it on time (the cluster
 *   polls for due messages), and the entity fires each timer once.
 * - **Calls from Effect code wait in a `ShemCall` entity**. The entity
 *   keeps the call's elements and end in the `Store` as they arrive. The
 *   caller polls for them, so a streaming method's elements reach it as
 *   they are yielded. A receipt lasts as long as the store, and a caller
 *   whose `ShemCall` moves to another runner polls it there. The caller
 *   opens the call's record before it sends the invocation, so what comes
 *   for a call with no record (collected) is dropped. A call's
 *   record goes once its caller is done with it (`Done`), unless it was
 *   submitted (a receipt's); a receipt never submitted ends interrupted.
 * - **Finished work is collected**: creation marks once the actor is saved,
 *   and the message storage's processed messages after `retention`.
 * - **No order between messages** (decision 293): each actor runs one
 *   turn at a time over its own state, and that is the only consistency
 *   promised. A process hands its sends to one entity over one after
 *   another, but after a runner's end a wire may arrive after later ones.
 *
 * `runner` is a socket runner whose cluster state and Shem store share one
 * SQLite file; `host` hosts actors and their functions on one, with an
 * optional HTTP port (see README.md).
 *
 * Limits, kept honest: every runner must host the same actor types and
 * functions; an entity drops a repeated id only
 * among the last 64 it applied (the message storage's primary keys catch
 * the rest for `retention`).
 */
import { refuseUnknownKeys } from "shem/internal/function"
import { refuseNonObject, shown } from "shem/internal/options"
import { Cause, DateTime, Deferred, Duration, Effect, Fiber, Layer, Option, PrimaryKey, Schema, Scope } from "effect"
import type { Channel } from "effect"
import * as Ch from "effect/Channel"
import type * as Pull from "effect/Pull"
import { ClusterSchema, DeliverAt, Entity, RunnerAddress, ShardId, Sharding, ShardingConfig, Snowflake } from "effect/cluster"
import { Rpc } from "effect/rpc"
import { createServer } from "node:http"
import type { Server } from "node:http"
import { Readable } from "node:stream"
import * as NodeClusterSocket from "@effect/platform-node/NodeClusterSocket"
import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient"
import { Http, Idempotency, ShemProvider, Timer } from "shem"
import { ActorHost, callInput, callJson, executeCall, fingerprint, fromJson, isImplementation, makeRegistry, mapExit, methodOf, respelled, toJson } from "shem/provider"
import type {
  ActorDefinitionBase, ActorId, ActorImpl, ActorsRequired, ActorTypesCalled, Address, AnyActorImpl, AnyMessage, CallInput, DeclaredRequirements,
  Definition, Exit as WireExit, FunctionService, HostSnapshot, Relabelled, HostedTogether, TwiceHosted, HostOptions, Signature, Transport, Wire
} from "shem/provider"

/** A wire on its way to an entity, with the id its receiver applies it once by (the message's primary key). */
class Envelope extends Schema.Class<Envelope>("shem/cluster/Envelope")({ id: Schema.String, wire: Schema.String }) {
  [PrimaryKey.symbol]() { return this.id }
}
/** A wire due later: persisted, and delivered at its time (Cluster's `DeliverAt`). */
class Later extends Schema.Class<Later>("shem/cluster/Later")({ id: Schema.String, wire: Schema.String, at: Schema.DateTimeUtc }) {
  [DeliverAt.symbol]() { return this.at }
  [PrimaryKey.symbol]() { return this.id }
}
const Deliver = Rpc.make("Deliver", { payload: Envelope }).annotate(ClusterSchema.Persisted, true)
const DeliverLater = Rpc.make("DeliverLater", { payload: Later }).annotate(ClusterSchema.Persisted, true)
/** The same timer, sent on time by the runner that set it (the persisted copy waits for the cluster's poll for due
 *  messages); the entity fires each timer once, whichever arrives first. */
const Fire = Rpc.make("Fire", { payload: { id: Schema.String, wire: Schema.String, at: Schema.optionalKey(Schema.Number) } })
/** An external call's element or end, for its `ShemCall` entity. */
const Complete = Rpc.make("Complete", { payload: Envelope }).annotate(ClusterSchema.Persisted, true)
/** The caller is done with an external call (it has the end, or went away): unless the call was submitted (its record
 *  backs a receipt), its record goes from the store, now or once its end comes. */
const Done = Rpc.make("Done", { payload: Envelope }).annotate(ClusterSchema.Persisted, true)
/** What an external call has received from the `from`-th element on, once there is something (or after a while). */
// (interrupted when the runner stops, at once: not after the cluster's termination timeout; the caller polls again)
const Poll = Rpc.make("Poll", { payload: { from: Schema.Number }, success: Schema.String }).annotate(ClusterSchema.InterruptOnTermination, true)
/** A function call, run in its `ShemFn` entity; answered once the call has ended. A runner stopping interrupts it
 *  at once, unanswered: the cluster sends it again to the runner that holds the entity next. */
const Run = Rpc.make("Run", { payload: Envelope }).annotate(ClusterSchema.Persisted, true).annotate(ClusterSchema.InterruptOnTermination, true)
/** An element sent to a running function call, or its interruption. */
const Input = Rpc.make("Input", { payload: Envelope }).annotate(ClusterSchema.Persisted, true)
/** A function call triggered at a time from Effect code (`Fn.client(F).triggerAt`): persisted, delivered at its time
 *  (Cluster's `DeliverAt`), and answered once the call has ended, so a runner ending before then, or while it runs,
 *  leaves it for the runner that holds its entity next (ticket 14: it ran in its caller's process, and a restart before
 *  its time lost it). */
const RunAt = Rpc.make("RunAt", { payload: Later }).annotate(ClusterSchema.Persisted, true).annotate(ClusterSchema.InterruptOnTermination, true)
/** Sent at a triggered call's time by the runner that set it: the runner holding the call's entity reads its due
 *  messages now, rather than at its next poll, so the call starts on time (as a timer's on-time `Fire` does). */
const Due = Rpc.make("Due", { payload: { at: Schema.Number } })
const CallEntity = Entity.make("ShemCall", [Complete, Poll, Done])
const FnEntity = Entity.make("ShemFn", [Run, Input, RunAt, Due])
/** Restore a stored actor whose outbox holds sends, so it sends them again (hosting its type sends it, adversarial pass
 *  123); its id is its outbox's first send's, so runners hosting the type at once wake it once. */
// (answered once what the woken actor sends again is handed over; a runner stopping first leaves it unanswered, so the
// cluster sends it again to the runner that holds the entity next: answered at once, a stop cutting off the wake's own
// sends left the outbox, with its first id, to a wake of the same id the message storage dropped, adversarial pass 124)
const Wake = Rpc.make("Wake", { payload: Envelope }).annotate(ClusterSchema.Persisted, true).annotate(ClusterSchema.InterruptOnTermination, true)
const entityOf = (actor: string) => Entity.make(`Shem/${actor}`, [Deliver, DeliverLater, Fire, Wake])

/** How many applied ids an entity remembers (a message delivered again comes right after its first delivery). */
const SEEN = 64
/** The store's key under which an earlier version listed the last 64 calls whose records were collected: removed as
 *  the provider starts (ticket 16: a call's record now opens it, so a call with no record has ended). */
const ENDED_CALLS = "~ended-calls"
/** The store's key of the sequence function calls' runs are numbered by (ticket 27). */
const RUNS = "~fnruns"
/** A store's way to take the next number of a sequence it keeps under a key, past `floor`, in one step several processes
 *  sharing it cannot interleave (`sqliteStore`'s): the provider's run numbers. */
const NEXT_RUN = Symbol.for("shem/cluster/nextRun")
/** How long a poll waits for news before answering nothing new, and how long a caller waits for that answer. */
const POLL_WAIT = 10_000
const POLL_GIVE_UP = POLL_WAIT + 5_000
/** The latest time a JavaScript date holds (a timer due later is due then). */
const MAX_DATE = 8.64e15

/** A wire an actor sent: kept with its snapshot until handed to the cluster. */
type Out = { readonly id: string; readonly to: Address; readonly wire: Wire; readonly at?: number }
/** What an actor entity stores: its host, the ids it applied lately, and its outbox. */
type Saved = { readonly v: 2; readonly host: HostSnapshot; readonly seen: ReadonlyArray<string>; readonly out: ReadonlyArray<Out>; readonly fired?: ReadonlyArray<Fired> }
/**
 * A timer one of whose two copies has been applied (`by`: `F`, its on-time `Fire`; `L`, its persisted `DeliverLater`),
 * kept with the actor's snapshot until the other copy comes (pass 109: a mark per timer under `~fired/` was never
 * removed). The persisted copy always comes (at least once); the on-time copy comes at most once, and not at all if the
 * process that set the timer ended first, so a mark waiting for it (`L`) is kept only until `FIRE_WINDOW` after the
 * timer's time, and a `Fire` arriving later than that is dropped (its persisted copy delivers it, or did).
 */
type Fired = { readonly id: string; readonly by: "F" | "L"; readonly at: number }
/** How late after its time an on-time `Fire` is still applied (later, it is dropped: the persisted copy delivers it). */
const FIRE_WINDOW = 60_000
/** What a `ShemCall` entity stores (its elements under keys of their own); `left`: its caller's provider stopped while
 *  the invocation went on, so the end, when it comes, collects the record rather than keeping it. */
type CallHead = { readonly count: number; readonly end?: Wire; readonly seen: ReadonlyArray<string>; readonly left?: true }

/** A sleep on the real clock (a test clock does not move a caller's polls). */
const realSleep = (ms: number): Effect.Effect<void> => Effect.callback<void>((resume) => {
  const t = setTimeout(() => resume(Effect.void), ms)
  return Effect.sync(() => clearTimeout(t))
})

const encode = toJson
const decode = fromJson
/** A method that is a Channel for its caller: it emits, or it receives. */
const streams = (m: Definition<Signature>) => m.schemas.emits.ast._tag !== "Never" || m.schemas.receives.ast._tag !== "Never"

/** The Effect Cluster provider: requires `Sharding` (a runner layer) and a `Store`. */
export const provider: Layer.Layer<ShemProvider.ShemProvider, never, Sharding.Sharding | ShemProvider.Store> = Layer.effect(ShemProvider.ShemProvider, Effect.gen(function* () {
  const sharding = yield* Sharding.Sharding
  const store = yield* ShemProvider.Store
  // (an earlier version's list of collected calls, no longer read: ticket 16)
  if (store.remove && store.load(ENDED_CALLS) !== undefined) store.remove(ENDED_CALLS)
  // once the provider's scope ends it writes nothing more to the store (a new provider may be using it)
  let stopped = false
  // and what it runs (function calls, timers) is interrupted, as on memory (decision 220; the finalizer is added
  // last, below, so it runs before the entities' own: a function call ends before its entity waits on it)
  const fibers = new Set<Fiber.Fiber<unknown, unknown>>()
  const services = yield* Effect.context<never>()
  const run = <A, E>(e: Effect.Effect<A, E, never>) => {
    const f = Effect.runForkWith(services)(e)
    fibers.add(f as Fiber.Fiber<unknown, unknown>)
    f.addObserver(() => { fibers.delete(f as Fiber.Fiber<unknown, unknown>) })
    return f
  }
  const defect = (message: string) => { run(Effect.logError(message)) }
  /**
   * The next run's number: one sequence for every function call (`~fnruns`), never reset, so a run of a call is always
   * numbered past every earlier run of it, wherever and whenever each ran (a SQLite store counts in one statement, so
   * runners sharing it never take the same number or set it back; another store counts in this process). `floor`: a
   * number it must pass (an earlier version's count of the call's runs).
   * (Ticket 27's second audit: a count per call, removed as the run's end was made, before the end was handed to the
   * message storage, began again at `r1` when the runner died between the two: the run again answered under the first
   * run's ids, the storage dropped as many of its elements as the first had delivered, and its end passed as the end of
   * the run the receiver was hearing, two runs spliced. A count per call kept until its end was handed over still
   * began again for a run after that, the runner dying before the call was answered, and after its caller interrupted
   * it; and one kept for good stayed in the store, one per call.)
   */
  const counter = (store as { readonly [NEXT_RUN]?: (key: string, floor: number) => number })[NEXT_RUN]
  const nextRun = (floor: number): number => {
    if (counter) return counter(RUNS, floor)
    const r = Math.max(Number(store.load(RUNS) ?? "0") || 0, floor) + 1
    store.save(RUNS, String(r))
    return r
  }
  /**
   * One run of a function call at a time, heard by its receiver (ticket 27). A call whose runner ends mid-run runs again
   * elsewhere, and a run again need not answer the same (an LLM's stream does not): each run is numbered (`nextRun`) and
   * its answers carry `#r<run>#<n>` in their ids, so the message storage keeps each run's apart. The receiver (an actor,
   * or a caller's record) passes on the first run it hears of a call (`~run/`, by the call's entity, read from the id:
   * gone at the run's end, or when its caller interrupts it); one of an earlier run is dropped (a lost run's answer
   * arriving late); one of a later run means the run it was hearing is lost and another has begun: the receiver hears
   * interruption instead, once, and the call goes on, its answers no longer heard. (Before, a run again answered under the same ids, so the storage dropped as
   * many of its elements as the first run had delivered and passed the rest: two runs spliced into one answer.)
   * An id without a run (an older runner's) passes as before. `undefined`: drop it.
   *
   * It only decides: `mark` keeps what it heard, and the receiver calls it once the wire's effect is saved (the actor's
   * turn, the record's head), or once it finds the wire applied already. Marked first, a runner killed between the two
   * saves left the mark gone and the interruption unsaved; the later run's wire, delivered again, then passed as the
   * first of a run, and the receiver heard two runs spliced. Marked after, a wire saved and not yet marked is delivered
   * again (it is answered only after both), found applied, and marked then.
   */
  const admitRun = (id: string, w: Wire): { readonly wire: Wire; readonly mark: () => void } | undefined => {
    const tag = /#r(\d+)#\d+$/.exec(id)
    if (tag === null || (w.t !== "element" && w.t !== "end") || !w.toCaller) return { wire: w, mark: () => {} }
    const run = Number(tag[1])
    const key = `~run/${id.slice(0, tag.index)}`
    const heard = store.load(key)
    const forget = () => { if (store.remove) store.remove(key); else store.save(key, "0") }
    if (heard === undefined || heard === "0") return { wire: w, mark: w.t === "element" ? () => store.save(key, String(run)) : () => {} }
    const was = Number(heard)
    if (run < was) return undefined
    if (run === was) return { wire: w, mark: w.t === "end" ? forget : () => {} }
    return { wire: { t: "end", handle: w.handle, exit: { _tag: "Interrupt" }, toCaller: true } as Wire, mark: forget }
  }
  const hosted = new Map<string, { impl: ActorImpl<any, any, any, any>; functions: ReadonlyMap<string, FunctionService> }>()
  const registered = new Map<string, FunctionService>()
  const core = new Map<string, FunctionService>([[Timer.Sleep.name, { definition: Timer.Sleep as unknown as Definition<Signature>, call: (a: unknown) => Effect.sleep((a as { millis: number }).millis) }]])
  // (function implementations built over this provider, by name, and the implementation each call triggered at a time
  // from Effect code in this process was made through, by handle: what a kept call runs, ticket 14, as on memory)
  const implementations = new Map<string, FunctionService>()
  const triggeredWith = new Map<string, FunctionService>()
  /** Completed when an implementation of a function becomes known here: a kept call waiting for one looks again. */
  let functionsChanged = Deferred.makeUnsafe<void>()
  const changed = () => { const d = functionsChanged; functionsChanged = Deferred.makeUnsafe<void>(); Deferred.doneUnsafe(d, Effect.void) }
  /** The implementation a call triggered from Effect code runs: the one its caller saw (made in this process), else one
   *  registered, built here, or hosted with any actor (as memory's `implementationOf`). */
  const triggeredImplementation = (wire: Extract<Wire, { t: "call" }>): FunctionService | undefined => {
    const f = core.get(wire.name) ?? triggeredWith.get(wire.handle) ?? registered.get(wire.name) ?? implementations.get(wire.name)
    if (f) return f
    for (const h of hosted.values()) { const g = h.functions.get(wire.name); if (g) return g }
    return undefined
  }
  /** Actors created by this process (their `init` may still be on its way). */
  const createdHere = new Set<string>()
  type Sender = (p: never, o: { discard: true }) => Effect.Effect<void, unknown>
  const clients = new Map<string, (key: string) => { readonly Deliver: Sender; readonly DeliverLater: Sender; readonly Fire: Sender; readonly Wake: Sender }>()
  const callClient = yield* sharding.makeClient(CallEntity)
  const fnClient = yield* sharding.makeClient(FnEntity)

  /** A send to the cluster, tried again (backing off, up to 5 s apart) while the message storage refuses it, until the
   *  provider stops: refused once and dropped, what an actor's turn sent (kept in its outbox, sent again only when the
   *  actor was next restored), a function call's end, or a call from Effect code never arrived while the runner lived,
   *  and its caller waited for ever (adversarial pass 125). */
  const retrying = <A>(e: Effect.Effect<A, unknown>, delay = 100): Effect.Effect<A, unknown> => Effect.catchCause(e, (cause) =>
    stopped || Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.andThen(realSleep(delay), Effect.suspend(() => retrying(e, Math.min(delay * 2, 5_000)))))
  /** Sends to one destination go one after another, so they arrive in the order sent (an invocation before its
   *  elements, elements before the end); `done` once this one is handed to the cluster. `once`: an acknowledging send
   *  from outside (`kept`), tried once: refused, its operation is interrupted (adversarial pass 124). */
  const tails = new Map<string, Fiber.Fiber<void>>()
  /** Calls from Effect code whose `ShemCall` entity has not been told their caller is done (`awaitEnd`). */
  // (by handle, what its `Done` says: "left" while its caller waits; "ended" or "interrupted" once the caller is done, kept
  // until that `Done` is handed over, so a stop that cuts it off sends it again, ticket 29)
  const waitingCalls = new Map<string, "left" | "ended" | "interrupted">()
  const ordered = (to: string, send: Effect.Effect<void, unknown>, done?: () => void, once = false): void => {
    const previous = tails.get(to)
    const holder: { fiber?: Fiber.Fiber<void>; over?: boolean } = {}
    const sent = Effect.ignore(Effect.tap(once ? send : retrying(send), () => Effect.sync(() => done?.())))
    holder.fiber = run(Effect.ensuring(Effect.andThen(previous ? Fiber.await(previous) : Effect.void, sent),
      Effect.sync(() => { holder.over = true; if (holder.fiber !== undefined && tails.get(to) === holder.fiber) tails.delete(to) })))
    // (one that ended before `run` returned, its send done at once, is not kept: kept, it stayed in `tails` for good,
    // one per destination, pass 109)
    if (!holder.over) tails.set(to, holder.fiber)
    else if (tails.get(to) === previous && previous !== undefined) tails.delete(to)
  }
  /** Once what was sent to a destination so far is handed to the cluster. */
  const handedOverTo = (to: string): Effect.Effect<void> => {
    const tail = tails.get(to)
    return tail ? Effect.asVoid(Fiber.await(tail)) : Effect.void
  }
  const actorPlace = (actor: string, key: string) => `a:${actor}/${respelled(hosted.get(actor)?.impl.definition, key)}`
  const handedOver = (actor: string, key: string) => handedOverTo(actorPlace(actor, key))

  /** A timer's on-time send, once due (Effect's sleep waits past 2^31 ms in steps, so a far-off one too). */
  const onTime = (at: number, fire: Effect.Effect<void>): Fiber.Fiber<void> =>
    run(Effect.andThen(Effect.suspend(() => Effect.sleep(Math.max(0, at - Date.now()))), fire))
  /** The on-time sends of actors' sleeps still waiting, by actor and the sleep's handle: an interrupted sleep's is
   *  stopped (`Transport.cancel`; kept, each interrupted sleep held a fiber until its time, pass 109). */
  const timerFibers = new Map<string, Fiber.Fiber<void>>()

  /**
   * Hand one wire to the cluster: to an actor by `Deliver` (or `DeliverLater`, and an on-time `Fire`, when due
   * later), to an external caller by `Complete`, to a function call by `Run` or `Input`. `from` names the
   * sender (a function call's entity is the caller's, with the handle); `done` once handed over (`applied`: once
   * the actor has applied it, for a creation or a trigger, so a scope ending right after loses nothing).
   */
  // (the persisted send of a timer or of a call triggered at a time: its fiber, given back, so `triggerAt` answers once it is saved)
  const dispatch = (o: Out, from: string, done?: () => void, applied = false, once = false): Fiber.Fiber<void> | void => {
    const { to, wire } = o
    const json = JSON.stringify(wire)
    if (o.at !== undefined) {
      const at = Math.min(o.at, MAX_DATE)
      const c = to.kind === "actor" ? clients.get(to.actor) : undefined
      if (to.kind === "actor" && c) {
        const key = respelled(hosted.get(to.actor)?.impl.definition, to.key)
        // (persisted, and sent on time by this process too; whichever comes first is applied, once: `fireOnce`. A timer
        // whose on-time send fails, or whose runner ends, is left to the persisted copy.)
        // (`done` only once it is saved: one cut off by a stop, or refused, is not handed over, pass 124)
        const later = c(key).DeliverLater(new Later({ id: o.id, wire: json, at: DateTime.makeUnsafe(at) }) as never, { discard: true }) as Effect.Effect<void, unknown>
        const persisted = run(Effect.ignore(Effect.tap(once ? later : retrying(later), () => Effect.sync(() => done?.()))))
        const sleep = wire.t === "end" && wire.toCaller ? `${to.actor}/${key}|${wire.handle}` : undefined
        const f = onTime(at, Effect.ensuring(Effect.ignore(c(key).Fire({ id: o.id, wire: json, at } as never, { discard: true })),
          Effect.sync(() => { if (sleep !== undefined && timerFibers.get(sleep) === f) timerFibers.delete(sleep) })))
        if (sleep !== undefined) timerFibers.set(sleep, f)
        return persisted
      } else { onTime(at, Effect.sync(() => dispatch({ id: o.id, to, wire }, from))); done?.() }
      return
    }
    switch (to.kind) {
      case "actor": {
        // the key respelled through its definition (an id may come in an argument, spelled as its sender spelled it)
        const key = respelled(hosted.get(to.actor)?.impl.definition, to.key)
        const c = clients.get(to.actor)
        if (!c) { defect(`no actor type ${to.actor} is hosted here`); return done?.() }
        const envelope = new Envelope({ id: o.id, wire: json }) as never
        return ordered(`a:${to.actor}/${key}`, applied ? (c(key).Deliver as (p: never) => Effect.Effect<void, unknown>)(envelope) : c(key).Deliver(envelope, { discard: true }), done, once)
      }
      case "client":
        return ordered(`c:${to.id}`, callClient(to.id).Complete(new Envelope({ id: o.id, wire: json }), { discard: true }), done)
      case "function": {
        if (wire.t !== "call" && wire.t !== "element" && wire.t !== "end") return done?.()
        const entity = `${from}|${wire.handle}`
        // a call's id is its entity's: sent again (a restored actor's recovery), it is the same message
        return ordered(`f:${entity}`, wire.t === "call"
          ? fnClient(entity).Run(new Envelope({ id: `call:${entity}`, wire: json }), { discard: true })
          : fnClient(entity).Input(new Envelope({ id: o.id, wire: json }), { discard: true }), done)
      }
      case "void": return done?.()
    }
  }
  /** A wire from outside any entity (a client's call, a creation, a trigger). */
  const send = (to: Address, wire: Wire, at?: number, applied = false, done?: () => void, once = false): Fiber.Fiber<void> | void =>
    dispatch(at === undefined ? { id: Idempotency.fresh(), to, wire } : { id: Idempotency.fresh(), to, wire, at }, "-", done, applied, once)
  /**
   * An acknowledging send from outside (a creation, a trigger, a triggerAt, a submit): `go` sends it, with the callback
   * to run once it is handed over (applied, or saved in the message storage); `after` waits for that. It answers only if
   * the send was handed over, and is interrupted if not: a stop cutting the send off (the provider interrupts its
   * fibers) ends the wait as well, and it answered as if kept, the operation lost (adversarial pass 124).
   */
  const kept = (go: (done: () => void) => Fiber.Fiber<void> | void, after: () => Effect.Effect<void>): Effect.Effect<void> => Effect.suspend(() => {
    let ok = false
    const f = go(() => { ok = true })
    return Effect.andThen(f ? Effect.asVoid(Fiber.await(f)) : after(), Effect.suspend(() => ok ? Effect.void : Effect.interrupt))
  })

  /** The `ShemCall` entity: an external call's elements and end, kept in the store as they arrive. */
  yield* sharding.registerEntity(CallEntity, Effect.gen(function* () {
    const address = yield* Entity.CurrentAddress
    const headKey = `~call/${address.entityId}`
    const saved = store.load(headKey)
    let head: CallHead = saved !== undefined ? JSON.parse(saved) as CallHead : { count: 0, seen: [] }
    let changed = Deferred.makeUnsafe<void>()
    const elementsFrom = (from: number) => {
      const out: Array<unknown> = []
      for (let i = Math.max(0, from); i < head.count; i++) out.push(JSON.parse(store.load(`${headKey}/${i}`) ?? "null"))
      return out
    }
    // A call's record is opened by its caller, saved before its invocation is sent (`invoke`), so it is there before
    // anything can come for the call: an entity that finds no record is one whose call has ended and been collected,
    // and what still comes for it (an element its end overtook, arriving after this entity restarted, decision 307,
    // however late) is not kept. (Ticket 16: an element opened the record, so one arriving after the record was
    // collected made a new record that never ended; a list of the last 64 collected guarded only against those.)
    // (a submitted call's record is never collected, so one whose callee is recorded is open: a receipt submitted before
    // records were opened first still gets its elements)
    let gone = saved === undefined && store.load(`~callee/${address.entityId}`) === undefined
    /** The record's keys gone (a call nobody will ask about again); what still comes for it is not kept. */
    const collect = () => {
      gone = true
      if (!store.remove) return
      for (let i = 0; i < head.count; i++) store.remove(`${headKey}/${i}`)
      store.remove(headKey)
    }
    return {
      Complete: ({ payload }: { payload: Envelope }) => Effect.sync(() => {
        if (gone) return
        // (one run of a function call at a time: ticket 27; marked once the head is saved, or for a wire applied already)
        const admitted = admitRun(payload.id, JSON.parse(payload.wire) as Wire)
        if (head.end !== undefined || head.seen.includes(payload.id)) { if (head.seen.includes(payload.id)) admitted?.mark(); return }
        if (admitted === undefined) return
        const w = admitted.wire
        if (w.t !== "element" && w.t !== "end") return
        const seen = [...head.seen, payload.id].slice(-SEEN)
        if (head.left) {
          if (w.t === "end") { head = { ...head, end: w, seen }; collect() }
          else { head = { ...head, seen }; store.save(headKey, JSON.stringify(head)) }
          admitted.mark()
          return
        }
        if (w.t === "element") { store.save(`${headKey}/${head.count}`, JSON.stringify(w.value ?? null)); head = { ...head, count: head.count + 1, seen } }
        else head = { ...head, end: w, seen }
        store.save(headKey, JSON.stringify(head))
        admitted.mark()
        const d = changed
        changed = Deferred.makeUnsafe<void>()
        Deferred.doneUnsafe(d, Effect.void)
      }),
      Poll: ({ payload }: { payload: { from: number } }) => Rpc.fork(Effect.suspend(() => {
        const answer = Effect.sync(() => JSON.stringify({ elements: elementsFrom(payload.from), end: head.end }))
        if (head.count > payload.from || head.end !== undefined) return answer
        return Effect.andThen(Effect.raceFirst(Deferred.await(changed), realSleep(POLL_WAIT)), answer)
      })),
      // (its caller has the end, or interrupted the call, after which the actor sends it nothing more: the record goes,
      // and what was already on its way is not kept; or its caller's provider stopped while the invocation goes on: the
      // record is marked, and goes when the end comes, or now if its end came already (kept, holding the end, for an
      // element the end overtook, decision 307, it stayed for good, ticket 29: an entity with no record drops what
      // still comes, ticket 16); a submitted call's record backs its receipt, attached any time later, as on memory and
      // SQLite: kept)
      Done: ({ payload }: { payload: Envelope }) => Effect.sync(() => {
        if (gone || store.load(`~callee/${address.entityId}`) !== undefined) return
        if (JSON.parse(payload.wire) !== "left" || head.end !== undefined) return collect()
        if (head.left) return
        for (let i = 0; i < head.count; i++) store.remove?.(`${headKey}/${i}`)
        head = { ...head, count: 0, left: true }
        store.save(headKey, JSON.stringify(head))
      })
    } as never
  }) as never, { maxIdleTime: "10 minutes" })

  /** The implementation a call triggered from Effect code runs, once there is one here: none yet (a restart that has not
   *  built the function's implementation), it waits, still unanswered, so still kept (ticket 14, as on memory); never,
   *  once the provider stops (left for the runner that holds the call's entity next). */
  const implementationFor = (wire: Extract<Wire, { t: "call" }>, warned = false): Effect.Effect<FunctionService> => Effect.suspend(() => {
    if (stopped) return Effect.never
    const f = triggeredImplementation(wire)
    if (f) return Effect.succeed(f)
    const next = functionsChanged
    if (!warned) run(Effect.andThen(realSleep(1000), Effect.suspend(() => stopped || triggeredImplementation(wire) ? Effect.void
      : Effect.logWarning(`function ${wire.name} has no implementation here (Fn.implement, ShemProvider.register): its triggered calls are held until it has`))))
    return Effect.andThen(Deferred.await(next), implementationFor(wire, true))
  })

  /** The `ShemFn` entity: one function call (keyed by its caller and handle), wherever the cluster places it. */
  yield* sharding.registerEntity(FnEntity, Effect.gen(function* () {
    const address = yield* Entity.CurrentAddress
    const input: CallInput = callInput()
    let fiber: Fiber.Fiber<void> | undefined
    let started = false
    let interrupted = false
    /** Done once this call's run here has ended, or its caller interrupted it: what it was sent is answered then. */
    const over = Deferred.makeUnsafe<void>()
    // what it answers carries ids of its own, numbered by run (a call run again after its runner ended is another run,
    // its answers kept apart from the first's, and its receiver hears one run only: `admitRun`, ticket 27)
    const begin = (wire: Extract<Wire, { t: "call" }>, f: FunctionService | undefined, told: (w: Wire) => void = () => {}): Fiber.Fiber<void> => {
      started = true
      // (an earlier version's count of this call's runs, removed as its end was made: still there, the run that wrote it
      // was cut off, and this run is numbered past it)
      const legacy = `~fnrun/${address.entityId}`
      const before = store.load(legacy)
      const r = nextRun(before === undefined ? 0 : Number(before) || 0)
      if (before !== undefined && store.remove) store.remove(legacy)
      let n = 0
      const f0 = run(executeCall(f, wire, (w) => Effect.sync(() => { told(w); dispatch({ id: `${address.entityId}#r${r}#${++n}`, to: wire.replyTo, wire: w }, address.entityId) }), defect, input))
      fiber = f0
      f0.addObserver(() => { Deferred.doneUnsafe(over, Effect.void) })
      return f0
    }
    return {
      Run: ({ payload }: { payload: Envelope }) => {
        // (a provider stopping starts nothing more: the call is left for the runner that holds its entity next)
        if (stopped) return Rpc.fork(Effect.never)
        if (started || interrupted) return Effect.void   // (sent again while it runs, or interrupted before it began)
        const wire = JSON.parse(payload.wire) as Extract<Wire, { t: "call" }>
        const type = wire.by ?? (wire.replyTo.kind === "actor" ? wire.replyTo.actor : "")
        const f = core.get(wire.name) ?? hosted.get(type)?.functions.get(wire.name) ?? registered.get(wire.name)
        const place = wire.replyTo.kind === "actor" ? actorPlace(wire.replyTo.actor, wire.replyTo.key) : wire.replyTo.kind === "client" ? `c:${wire.replyTo.id}` : ""
        const running = begin(wire, f)
        // answered once its end is handed over; a provider stopping leaves it unanswered, for another runner to run
        // (checked again after: a stop interrupting the end's send ends that wait too, pass 124)
        return Rpc.fork(Effect.andThen(Fiber.await(running), Effect.suspend(() => stopped ? Effect.never
          : Effect.andThen(handedOverTo(place), Effect.suspend(() => stopped ? Effect.never : Effect.void)))))
      },
      // A call triggered at a time from Effect code, due: run through the implementation its caller saw (if it was made
      // in this process) or this runner's, waiting for one if there is none yet; answered once it has ended, so until
      // then the message storage keeps it, and a runner ending first leaves it to the next (at least once, with its key)
      RunAt: ({ payload }: { payload: Later }) => {
        if (stopped) return Rpc.fork(Effect.never)
        if (interrupted) return Effect.void
        const wire = JSON.parse(payload.wire) as Extract<Wire, { t: "call" }>
        const ended = (f: Fiber.Fiber<void>) => Effect.andThen(Fiber.await(f), Effect.suspend(() => stopped ? Effect.never : Effect.void))
        if (started) return fiber ? Rpc.fork(ended(fiber)) : Effect.void
        return Rpc.fork(Effect.flatMap(implementationFor(wire), (f) => {
          if (started) return fiber ? ended(fiber) : Effect.void   // (another delivery of it began meanwhile)
          triggeredWith.delete(wire.handle)
          // (one that fails is logged, as a triggered call run in its caller's process was, and as on memory)
          return ended(begin(wire, f, (w) => { if (w.t === "end" && w.exit?._tag === "Failure") run(Effect.logWarning(`a triggered call of ${wire.name} failed`, w.exit.error)) }))
        }))
      },
      Due: () => sharding.pollStorage,
      Input: ({ payload }: { payload: Envelope }) => {
        const w = JSON.parse(payload.wire) as Wire
        // (an element is answered only once the run has ended: answered as it came, the message storage held it
        // processed, and a run again after its runner ended, sent only what was not, missed the elements the first run
        // had been sent, and waited for ever for the rest, ticket 28. Unanswered, each is delivered again, in order, to
        // the entity's next runner, so a run again gets its whole input from the first; a provider stopping leaves them
        // for it too.)
        // (offered as the entity takes it, so its elements reach the run in the order sent)
        // (one that reaches an entity no run began on within a minute is answered then: a call's `Run` is saved before
        // anything sent to it, so that call ended long ago, and its element, unanswered, kept the entity for good)
        if (w.t === "element") {
          input.offer(w.value)
          const orphan = Effect.andThen(realSleep(60_000), Effect.suspend(() => started ? Deferred.await(over) : Effect.void))
          return Rpc.fork(Effect.andThen(Effect.raceFirst(Deferred.await(over), orphan), Effect.suspend(() => stopped ? Effect.never : Effect.void)))
        }
        if (w.t === "end") {
          Deferred.doneUnsafe(over, Effect.void)
          interrupted = true
          if (fiber) run(Fiber.interrupt(fiber))
          // (its caller interrupted it: no run of it goes on, and its receiver hears no more, so the receiver's mark goes,
          // and an earlier version's count of its runs; run numbers come from the store's one sequence, `nextRun`, so a
          // run again after this, its runner ending before the call was answered, is still numbered past every earlier
          // run, ticket 27)
          if (store.remove) { store.remove(`~fnrun/${address.entityId}`); store.remove(`~run/${address.entityId}`) }
        }
        return Effect.void
      }
    } as never
  }) as never, { maxIdleTime: "1 minute" })

  /**
   * Wake each stored actor of type `name` whose outbox holds sends (`only`: those whose key it picks): a persisted
   * `Wake` under an id of the actor and its first send, so a wake again of the same outbox is the same message. Over a
   * store that cannot list its ids, nothing (each sending turn guards itself with a `Wake` instead).
   */
  const wakeStored = (name: string, only?: (key: string) => boolean): void => {
    const c = clients.get(name)
    if (!store.ids || !c) return
    const wakes: Array<Effect.Effect<void, unknown>> = []
    for (const k of store.ids()) {
      if (!k.startsWith(`${name}/`)) continue
      const key = k.slice(name.length + 1)
      if (only && !only(key)) continue
      const raw = store.load(k)
      let saved: Partial<Saved> | undefined
      try { saved = raw === undefined ? undefined : JSON.parse(raw) as Partial<Saved> } catch { saved = undefined }
      const first = saved?.v === 2 && Array.isArray(saved.out) ? saved.out[0] : undefined
      if (first === undefined) continue
      wakes.push(c(key).Wake(new Envelope({ id: `wake:${k}:${first.id}`, wire: "{}" }) as never, { discard: true } as never) as never)
    }
    if (wakes.length > 0) run(Effect.forEach(wakes, (w) => Effect.ignore(retrying(w)), { concurrency: 16, discard: true }))
  }
  // An actor whose runner died after it saved a turn, and answered the message that made it, but before the cluster
  // took that turn's sends, keeps them in its outbox, sent again only when it is next restored; hosting its type wakes
  // it (`wakeStored`), but the runners still alive hosted their types long before, and nothing more may come for it (an
  // actor that has forwarded its function's end), so its end never went and its caller waited for ever (ticket 30).
  // A runner that takes shards over wakes the stored actors of those shards whose outboxes hold sends. (The message is
  // still answered once the turn is saved: a trigger returns once its actor has applied it, its sends refused or not.)
  const shardConfig = Option.getOrUndefined(yield* Effect.serviceOption(ShardingConfig.ShardingConfig))
  const groups = shardConfig?.availableShardGroups ?? ["default"]
  const perGroup = shardConfig?.shardsPerGroup ?? 300
  let held = new Set<string>()
  const takeOver = Effect.suspend(() => {
    const now = new Set<string>()
    for (const g of groups) for (let i = 1; i <= perGroup; i++) if (sharding.hasShardId(ShardId.make(g, i))) now.add(`${g}:${i}`)
    const taken = [...now].some((sh) => !held.has(sh))
    const before = held
    held = now
    if (!taken) return Effect.void
    return Effect.sync(() => {
      const fresh = (key: string) => { const sh = sharding.getShardId(key as never, "default").toString(); return now.has(sh) && !before.has(sh) }
      for (const name of hosted.keys()) wakeStored(name, fresh)
    })
  })
  // (a fiber of its own, not among `fibers`, which hold what is under way; stopped with the provider)
  const watching = Effect.runForkWith(services)(Effect.forever(Effect.andThen(realSleep(1000), Effect.ignore(takeOver))))

  const provider: ShemProvider.Provider = {
    platform: "effect-cluster",
    host: (impl, functions) => Effect.gen(function* () {
      const name = impl.definition.name
      const already = hosted.get(name)
      if (already) {
        // hosted once; another definition under that name would never run
        if (already.impl.definition !== impl.definition && fingerprint(already.impl.definition as never) !== fingerprint(impl.definition as never))
          throw new Error(`the actor type ${name} is already hosted, from a different definition`)
        // (another implementation of it, in another `host` Layer, would never run: refused, as `host(a, b)` is)
        if (already.impl !== impl) throw new Error(`the actor type ${name} is already hosted, by another implementation`)
        return
      }
      hosted.set(name, { impl: impl as ActorImpl<any, any, any, any>, functions })
      changed()   // (kept function calls waiting on a function it was given)
      const entity = entityOf(name)
      yield* sharding.registerEntity(entity, Effect.gen(function* () {
        const address = yield* Entity.CurrentAddress
        const id = { actor: name, key: address.entityId } as ActorId<string>
        const self = `${name}/${id.key}`
        let host: ActorHost | undefined
        let seen: Array<string> = []
        /** Timers one copy of which was applied (with the snapshot). */
        let fired: Array<Fired> = []
        /** Sent and not yet known handed over (kept with the snapshot). */
        let out: Array<Out> = []
        const handed = new Set<string>()
        /** What the wire being applied sends: saved with its snapshot, then sent. */
        let collecting: Array<Out> | undefined
        const emit = (o: Out) => { if (collecting) collecting.push(o); else dispatch(o, self) }
        const transport: Transport = {
          send: (to, wire) => emit({ id: Idempotency.fresh(), to, wire }),
          schedule: (to, wire, at) => emit({ id: Idempotency.fresh(), to, wire, at }),
          defect,
          now: () => Date.now(),
          // (an interrupted sleep: its on-time send stops; its persisted copy still comes, and its end is ignored)
          cancel: (to, handle) => {
            if (to.kind !== "actor") return
            const k = `${to.actor}/${respelled(hosted.get(to.actor)?.impl.definition, to.key)}|${handle}`
            const f = timerFibers.get(k)
            if (f) { timerFibers.delete(k); run(Fiber.interrupt(f)) }
          }
        }
        /** Wakes waiting for everything the actor sent to be handed over. */
        const waiting: Array<() => void> = []
        const settled = () => out.every((o) => handed.has(o.id))
        const flush = (sent: ReadonlyArray<Out>) => {
          for (const o of sent) dispatch(o, self, () => {
            handed.add(o.id)
            if (waiting.length > 0 && settled()) for (const w of waiting.splice(0)) w()
          })
        }
        /** Once the outbox is handed over; never, once the provider stops (its sends were cut off). */
        const handedAll: Effect.Effect<void> = Effect.andThen(
          Effect.callback<void>((resume) => {
            if (settled()) return resume(Effect.void)
            const w = () => resume(Effect.void)
            waiting.push(w)
            return Effect.sync(() => { const i = waiting.indexOf(w); if (i >= 0) waiting.splice(i, 1) })
          }),
          Effect.suspend(() => stopped ? Effect.never : Effect.void))
        /** `timer`: a timer's copy, applied once (`fireOnce`): `apply` says whether to apply it, and keeps the mark. */
        // (`wake`: no wire, only the restore, so a stored actor sends again what its outbox holds; one running, or never
        // stored, has nothing to send again)
        const deliver = (did: string, json0: string, timer?: { readonly id: string; readonly by: "F" | "L"; readonly at: number }, wake = false): Effect.Effect<void> => Effect.suspend(() => {
          // (one run of each function call it made at a time: an answer of a lost run is dropped, a later run's is heard
          // as interruption, ticket 27)
          let json = json0
          let mark = () => {}
          if (!wake && did.includes("#r")) {
            const parsed = JSON.parse(json0) as Wire
            const admitted = admitRun(did, parsed)
            if (admitted === undefined) return Effect.void
            if (admitted.wire !== parsed) json = JSON.stringify(admitted.wire)
            mark = admitted.mark
          }
          const made = turn(did, json, timer, wake)
          // (marked once the turn is saved: `admitRun`)
          if (made === undefined) return Effect.sync(mark)
          const commit = { sent: made.sent, save: () => { made.save(); mark() } }
          // (over a store that cannot list its ids, hosting the type cannot find an actor whose outbox holds sends, so a
          // runner ending between the save and the hand-over left them until a message next reached it: ticket 6. The
          // turn's sends are guarded first by a persisted `Wake` of this actor, answered only once its outbox is handed
          // over, so the cluster delivers it again, to whichever runner holds the actor next, until they are sent.)
          if (commit.sent.length === 0 || store.ids) return Effect.sync(commit.save)
          const c = clients.get(name)
          if (!c) return Effect.sync(commit.save)
          const guard = c(id.key).Wake(new Envelope({ id: `wake:${self}:${commit.sent[0]!.id}`, wire: "{}" }) as never, { discard: true } as never) as Effect.Effect<void, unknown>
          // (a provider stopping before the guard is saved leaves the wire unanswered, for the runner that holds the actor next)
          return Effect.andThen(Effect.catchCause(retrying(guard), () => Effect.never), Effect.sync(commit.save))
        })
        /** Apply one wire (or, `wake`, only restore): the snapshot to save, and what to send once saved; nothing if there is
         *  no turn to save. */
        const turn = (did: string, json: string, timer?: { readonly id: string; readonly by: "F" | "L"; readonly at: number }, wake = false): { readonly sent: ReadonlyArray<Out>; readonly save: () => void } | undefined => {
          if (wake && (host !== undefined || store.load(self) === undefined)) return
          const w = JSON.parse(json) as Wire
          collecting = []
          // (an actor that exists, live or saved, is created once: a creation arriving late, after a wire that started
          // it from its creator's mark, or again, is applied no more)
          let exists = host !== undefined
          /** Whether this turn started the actor afresh: its creation mark goes once its first snapshot is saved. */
          let fresh = false
          try {
            if (!host) {
              const raw = store.load(self)
              const parsed = raw !== undefined ? JSON.parse(raw) as Saved | HostSnapshot : undefined
              const saved: Saved | undefined = parsed === undefined ? undefined : "v" in parsed ? parsed : { v: 2, host: parsed, seen: [], out: [] }
              const absent = (why: string): undefined => {
                defect(`no actor ${name}/${id.key}: ${why}`)
                if (w.t === "invoke") send(w.replyTo, { t: "end", handle: w.handle, exit: { _tag: "Interrupt" }, toCaller: true })
                return undefined
              }
              // an id that names no actor (a created one never created, or neither created nor reached by argument):
              // nothing to start, and an invocation ends interrupted, as on every provider
              // a wire that came before its actor's creation (sent by another runner than the creation, to the
              // creator's caller, say): the actor starts from its creator's mark, which holds its constructor
              const mark = saved === undefined && w.t !== "init" ? store.load(`~created/${name}/${id.key}`) : undefined
              const early = mark !== undefined && mark !== "1" ? (JSON.parse(mark) as { readonly argument: unknown }) : undefined
              if (saved === undefined && !id.key.startsWith("arg:") && w.t !== "init" && early === undefined) return absent("never created")
              exists = saved !== undefined
              // a creation is recorded before its start is tried: an actor that cannot start was still created (its
              // calls end interrupted, as on every provider, and `start` accepts its id)
              // (a creation arriving after the actor was saved marks nothing: its snapshot says it exists)
              if (w.t === "init" && saved === undefined) store.save(`~created/${name}/${id.key}`, "1")
              try {
                host = saved !== undefined
                  ? ActorHost.restore(impl as never, id, transport, saved.host)
                  : ActorHost.start(impl as never, id, transport, w.t === "init" ? w.argument : early?.argument)
                if (early !== undefined) { host.receive({ t: "init", argument: early.argument } as Wire); exists = true }
                fresh = saved === undefined
              } catch (e) {
                // an actor whose constructor (or argument key) does not work does not exist
                collecting = []
                return absent(`it could not start: ${e instanceof Error ? e.message : String(e)}`)
              }
              if (saved !== undefined) {
                seen = [...saved.seen]
                fired = [...(saved.fired ?? [])]
                // recovery: what the actor sent and the cluster may not have taken goes again, under its ids (the
                // message storage drops what it already has); its function calls are sent again too (a call
                // running, or answered, is the same message, and is dropped)
                collecting.push(...saved.out)
                for (const [h, o] of host.pendingCalls()) if (o.callee.kind === "function") host.resend(h)
              }
            }
            // a timer's copy: applied if no copy of it was, and marked until its other copy comes; dropped (the mark
            // removed) if the other copy was applied; dropped if it is an on-time copy come too late (its persisted
            // copy delivers it); marks waiting for an on-time copy that can no longer come go
            let apply = true
            if (timer !== undefined) {
              const now = Date.now()
              const mark = fired.find((f) => f.id === timer.id)
              const legacy = store.load(`~fired/${name}/${id.key}/${timer.id}`)
              if (legacy !== undefined) { apply = false; if (store.remove) store.remove(`~fired/${name}/${id.key}/${timer.id}`) }
              else if (mark !== undefined) { apply = false; if (mark.by !== timer.by) fired = fired.filter((f) => f !== mark) }
              else if (timer.by === "F" && now > timer.at + FIRE_WINDOW) apply = false
              else if (timer.by === "F" || now <= timer.at + FIRE_WINDOW) fired = [...fired, timer]
              fired = fired.filter((f) => f.by === "F" || now <= f.at + FIRE_WINDOW)
            }
            // a wire applied already (delivered again: its runner ended before the cluster heard it was done)
            if (apply && !wake && !seen.includes(did) && !(w.t === "init" && exists)) {
              // a submitted invocation its caller interrupts (a re-attached caller going away) ends interrupted, and its
              // record (its `ShemCall`) is told so, after whatever the actor sent it before: the actor answers no end to the
              // caller that ended it, so the record never got one, and every later attach of the receipt waited for ever
              // (ticket 20, as on memory and SQLite). One it no longer serves has ended already, and its record has that end.
              const caller = w.t === "end" && !w.toCaller ? host.callerOf(w.handle) : undefined
              host.receive(w)
              if (caller?.kind === "client" && store.load(`~callee/${caller.id}`) !== undefined)
                transport.send(caller, { t: "end", handle: (w as { handle: string }).handle, exit: { _tag: "Interrupt" }, toCaller: true })
              seen.push(did)
              if (seen.length > SEEN) seen = seen.slice(-SEEN)
            }
            const sent = collecting
            // the actors this wire creates are marked created, with their constructors, before anything is sent: a
            // caller told of one, through another runner, reaches it before its creation does (decision 249)
            for (const o of sent) if (o.at === undefined && o.wire.t === "init" && o.to.kind === "actor") {
              const child = `${o.to.actor}/${respelled(hosted.get(o.to.actor)?.impl.definition, o.to.key)}`
              // (not for one already saved, whose mark went with its first snapshot: a creation sent again by recovery)
              if (store.load(`~created/${child}`) === undefined && store.load(child) === undefined) store.save(`~created/${child}`, JSON.stringify({ argument: o.wire.argument }))
            }
            out = [...out.filter((o) => !handed.has(o.id)), ...sent]
            handed.clear()
            const snapshot = JSON.stringify({ v: 2, host: host.snapshot(), seen, out, ...(fired.length > 0 ? { fired } : {}) } satisfies Saved)
            const live = host
            return {
              sent,
              save: () => {
                store.save(self, snapshot)
                // (its creation mark, needed only until the actor is saved: kept, one per actor created, for ever, ticket 10;
                // one whose start failed has no snapshot, and keeps its mark)
                if (fresh && store.remove) store.remove(`~created/${self}`)
                flush(sent)
                // (a sleep's schedule sent again by recovery, for a sleep this actor no longer waits on, its `cancel` run by
                // this very turn before the schedule was dispatched: its on-time send stops; kept, a rebuilt provider held it
                // until the sleep's time, pass 116, the intermittent bookkeeping leak of decision 304)
                for (const o of sent) if (o.at !== undefined && o.wire.t === "end" && o.wire.toCaller && o.to.kind === "actor" && o.to.actor === name && respelled(impl.definition, o.to.key) === id.key && !live.waits(o.wire.handle)) transport.cancel!(o.to, o.wire.handle)
              }
            }
          } finally { collecting = undefined }
        }
        /** A timer's wire (its persisted copy, or its on-time send), once: the copy applied first is marked in the actor's
         *  snapshot, with the turn that applies it (a refused turn keeps no mark: adversarial pass 108), until the other
         *  copy comes (pass 109: a mark per timer under `~fired/` in the store was never removed). */
        const fireOnce = (by: "F" | "L") => ({ payload }: { payload: { id: string; wire: string; at?: number | DateTime.Utc } }) =>
          deliver(`t:${payload.id}`, payload.wire, { id: payload.id, by, at: typeof payload.at === "number" ? payload.at : payload.at !== undefined ? DateTime.toEpochMillis(payload.at) : Date.now() })
        return {
          Deliver: ({ payload }: { payload: Envelope }) => deliver(payload.id, payload.wire),
          DeliverLater: fireOnce("L"),
          Fire: fireOnce("F"),
          Wake: ({ payload }: { payload: Envelope }) => Rpc.fork(Effect.andThen(deliver(payload.id, payload.wire, undefined, true), handedAll))
        } as never
      }) as never, { maxIdleTime: "5 minutes" })
      clients.set(name, (yield* sharding.makeClient(entity)) as never)
      // An actor is restored only when a message reaches its entity, so one whose runner ended after it saved a turn
      // and before the cluster took that turn's sends (a stop interrupts them) sent them again only if something
      // else reached it later: a triggered request it sent was lost, and a receipt it answered waited for ever. Hosting
      // the type wakes each stored actor of it whose outbox holds sends, as memory and SQLite restore every stored
      // actor of a type when it is hosted (a store that cannot list its ids cannot; adversarial pass 123).
      wakeStored(name)
    }) as never,
    register: (f) => Effect.sync(() => { registered.set(f.definition.name, f); changed() }),
    implemented: (f) => { implementations.set(f.definition.name, f); changed() },
    // A function call at a time from Effect code: kept in the message storage, a persisted `RunAt` to its own `ShemFn`
    // entity delivered at its time and answered once the call has ended (ticket 14: run in the caller's process, a
    // restart before its time lost it). It answers once that message is saved, as an actor's `triggerAt` does; at its
    // time this process also tells the entity's runner to read its due messages (`Due`), so it starts on time.
    triggerFunction: (f, argument, at, key) => Effect.suspend(() => {
      const handle = `ft-${Idempotency.fresh()}`
      const entity = `-|${handle}`
      const time = Math.min(at.getTime(), MAX_DATE)
      const wire: Wire = { t: "call", handle, name: f.definition.name, argument, key, replyTo: { kind: "void" } }
      const later = fnClient(entity).RunAt(new Later({ id: `call:${entity}`, wire: JSON.stringify(wire), at: DateTime.makeUnsafe(time) }), { discard: true }) as Effect.Effect<void, unknown>
      triggeredWith.set(handle, f)
      return Effect.onExit(kept((done) => run(Effect.ignore(Effect.tap(later, () => Effect.sync(done)))), () => Effect.void), (exit) => Effect.sync(() => {
        if (exit._tag === "Failure") { triggeredWith.delete(handle); return }
        // (the caller's implementation, kept for this process's runner of the call, is let go a while after its time:
        // the call's entity, on another runner, runs that runner's implementation)
        onTime(time, Effect.andThen(Effect.ignore(fnClient(entity).Due({ at: time }, { discard: true }) as Effect.Effect<void, unknown>),
          Effect.andThen(Effect.sleep(FIRE_WINDOW), Effect.sync(() => { triggeredWith.delete(handle) }))))
      }))
    }),
    start: (actor, how) => Effect.suspend(() => {
      if ("create" in how) {
        const id = { actor, key: `create:${Idempotency.fresh()}` } as ActorId<string>
        const impl = hosted.get(actor)?.impl
        // (the argument encoded with the caller's definition, as a call's argument is: another definition of the name
        // that agrees with the hosted one on JSON may hold a value of another type, adversarial pass 127)
        const ctor = ((how as { readonly definition?: { readonly constructorSchema: Schema.Top } }).definition ?? impl?.definition)?.constructorSchema
        // (once the actor has applied its creation, as memory creates before answering: a scope ending
        // right after loses nothing, whatever the message storage keeps)
        return Effect.as(kept((done) => {
          send({ kind: "actor", actor, key: id.key }, { t: "init", argument: ctor ? encode(ctor, how.create) : how.create }, undefined, true, done, true)
          createdHere.add(`${actor}/${id.key}`)
          if (!stopped) store.save(`~created/${actor}/${id.key}`, "1")
        }, () => handedOver(actor, id.key)), id)
      }
      // a created actor exists only once created: here, or stored by whichever runner created it;
      // an id neither created nor reached by argument names no actor
      if (!how.id.key.startsWith("arg:") && !createdHere.has(`${actor}/${how.id.key}`) && store.load(`${actor}/${how.id.key}`) === undefined && store.load(`~created/${actor}/${how.id.key}`) === undefined)
        return Effect.die(new Error(`no actor ${actor}/${how.id.key}`))
      return Effect.succeed(how.id)
    }),
    client: (d, id) => ((m: AnyMessage) => call(d, id, m._tag, m.argument)) as never,
    call: (name, argument) => {
      const f = registered.get(name)
      return f ? callJson(f, argument) : Effect.die(new Error(`no implementation of ${name} is registered`))  // JSON in, JSON out
    },
    registry: Effect.sync(() => makeRegistry(provider, [...registered.values()], [...hosted.values()].map((h) => h.impl.definition))),
    resolve: (r) => {
      const found = r.kind === "actor" ? hosted.get(r.definition.name)?.impl.definition : registered.get(r.definition.name)?.definition
      if (!found) return Effect.fail(new ShemProvider.Unavailable({ kind: r.kind, name: r.definition.name, reason: r.kind === "actor" ? "not hosted" : "not registered" }))
      // the implementation must be built from the same definition (compared part by part)
      if (fingerprint(found as never) !== fingerprint(r.definition as never)) return Effect.fail(new ShemProvider.Unavailable({ kind: r.kind, name: r.definition.name, reason: "the implementation's definition differs" }))
      return Effect.void
    },
    submit: (d, id, message, key) => Effect.suspend(() => {
      const handle = `c-${Idempotency.fresh()}`
      // (with its method: a receipt rebuilt from its parts with another method's name is not this invocation, pass 115)
      store.save(`~callee/${handle}`, JSON.stringify({ kind: "actor", actor: id.actor, key: id.key, method: message._tag }))
      // (a receipt is durable: given once its invoke is handed to the cluster, whose message storage keeps it; given
      // before, a process ending right after it left a receipt whose invocation never ran, adversarial pass 122)
      return Effect.as(kept((done) => invoke(d, id, message._tag, message.argument, handle, key ?? Idempotency.fresh(), done, true), () => handedOver(id.actor, id.key)), handle)
    }),
    // (its callee, as `submit` kept it: a caller re-attached by receipt that stops interrupts it, as on memory)
    attach: (d, method, handle) => {
      const stored = store.load(`~callee/${handle}`)
      const parsed = stored === undefined ? undefined : JSON.parse(stored) as Address & { readonly method?: string }
      const m = methodOf(d, method)
      // (a receipt holding the handle of another method's or actor type's invocation, rebuilt from its parts, is not that
      // invocation: it ends interrupted, as on memory and SQLite (decision 303); decoded by the receipt's method, the
      // other method's outcome was a defect, adversarial pass 115; a record from before keeps no method)
      // (a handle never submitted has no record: `submit` saves it before it sends the invocation, in the store every
      // runner shares, so there is no invocation to wait for, and it ends interrupted at once, as on memory and SQLite;
      // it polled a `ShemCall` entity nothing would ever complete, and waited for ever: ticket 7)
      if (parsed === undefined || (parsed.method !== undefined && parsed.method !== method) || (parsed.kind === "actor" && parsed.actor !== d.name))
        return streams(m) ? Ch.fromEffect(Effect.interrupt) : Effect.interrupt
      const callee = { kind: "actor", actor: (parsed as { actor: string }).actor, key: (parsed as { key: string }).key } as Address
      // (a method that receives: what the re-attached caller pipes in goes to the invocation, as from `call`, decision 250)
      if (m.schemas.receives.ast._tag !== "Never") return receiving(m, handle, callee)
      return awaitEnd(m, handle, callee)
    },
    trigger: (d, id, message, at, key) => Effect.suspend(() => {
      const m = methodOf(d, message._tag)
      const wire: Wire = { t: "invoke", handle: `t-${Idempotency.fresh()}`, method: message._tag, argument: encode(m.schemas.argument, message.argument), key: key ?? Idempotency.fresh(), replyTo: { kind: "void" } }
      const delay = at ? Math.max(0, at.getTime() - Date.now()) : 0
      // (a call triggered at a time answers once its persisted send is saved in the message storage, as memory and SQLite keep
      // it in the store before answering: answered before, a runner stopping right after lost it, adversarial pass 123)
      if (delay > 0) return kept((done) => send({ kind: "actor", actor: id.actor, key: id.key }, wire, Date.now() + delay, false, done, true), () => Effect.void)
      return kept((done) => send({ kind: "actor", actor: id.actor, key: id.key }, wire, undefined, true, done, true), () => handedOver(id.actor, id.key))   // (once applied, as above)
    })
  }
  // (the call's record opened first, in the store every runner shares, so its `ShemCall` entity finds it whenever
  // anything comes for the call, and one that finds none knows the call has ended: ticket 16)
  const invoke = (d: ActorDefinitionBase<any, any, any>, id: ActorId<string>, method: string, argument: unknown, handle: string, key: string, done?: () => void, once = false) => {
    if (!stopped) store.save(`~call/${handle}`, JSON.stringify({ count: 0, seen: [] } satisfies CallHead))
    return send({ kind: "actor", actor: id.actor, key: id.key }, { t: "invoke", handle, method, argument: encode(methodOf(d, method).schemas.argument, argument), key, replyTo: { kind: "client", id: handle } }, undefined, false, done, once)
  }

  type Polled = { readonly elements: ReadonlyArray<unknown>; readonly end?: Extract<Wire, { t: "end" }> }
  /** What an external call received from the `from`-th element on: asked of its `ShemCall` entity wherever it
   *  is, and asked again if that runner goes away (until this provider stops). */
  const poll = (handle: string, from: number): Effect.Effect<Polled> => Effect.suspend(() => {
    if (stopped) return Effect.interrupt
    return callClient(handle).Poll({ from }).pipe(
      Effect.raceFirst(Effect.andThen(realSleep(POLL_GIVE_UP), Effect.fail("no answer" as const))),
      Effect.map((json) => JSON.parse(json) as Polled),
      Effect.catchCause(() => stopped ? Effect.interrupt : Effect.andThen(realSleep(200), poll(handle, from))))
  })
  /** An outside call's end (and its elements, as they arrive), from its `ShemCall` entity: an Effect, or a
   *  Channel yielding the elements if the method streams. */
  // (`own`: a call from Effect code, not a receipt's attachment: once its caller has the end, or goes away, it tells the
  // `ShemCall` entity, which collects the call's record; kept, every call left its elements and end in the store for
  // ever, ticket 10)
  const awaitEnd = (m: Definition<Signature>, handle: string, callee?: Address, own = false): unknown => {
    let ended = false
    let told = false
    if (own) waitingCalls.set(handle, "left")
    const done = (why: "ended" | "interrupted") => {
      if (!own || told || stopped) return
      told = true
      waitingCalls.set(handle, why)
      ordered(`c:${handle}`, callClient(handle).Done(new Envelope({ id: `done:${handle}`, wire: JSON.stringify(why) }), { discard: true }), () => { waitingCalls.delete(handle) })
    }
    // interrupting the caller interrupts the invocation (re-attached by receipt too, decision 249)
    const polled = (from: number) => {
      const p = Effect.tap(poll(handle, from), (r) => Effect.sync(() => { if (r.end) { ended = true; done("ended") } }))
      return callee ? Effect.onInterrupt(p, () => Effect.sync(() => { if (!ended && !stopped) { send(callee, { t: "end", handle, toCaller: false }); done("interrupted") } })) : p
    }
    const exitOf = (end: Extract<Wire, { t: "end" }>) => mapExit(end.exit ?? { _tag: "Interrupt" }, m.schemas, decode) as WireExit
    const settle = (exit: WireExit) => exit._tag === "Success" ? Effect.succeed(exit.value) : exit._tag === "Failure" ? Effect.fail(exit.error) : Effect.interrupt
    if (!streams(m)) {
      const loop = (from: number): Effect.Effect<unknown, unknown> => Effect.flatMap(polled(from), (r) =>
        r.end ? settle(exitOf(r.end)) : loop(from + r.elements.length))
      return loop(0)
    }
    // (a consumer that stops early, between polls, closes the channel: its scope's end interrupts the invocation,
    // as on memory, decision 248)
    return Ch.fromTransform((_upstream: Pull.Pull<unknown, unknown, unknown>, scope: Scope.Scope) => Effect.gen(function* () {
      if (callee) yield* Scope.addFinalizer(scope, Effect.sync(() => { if (!ended && !stopped) { send(callee, { t: "end", handle, toCaller: false }); done("interrupted") } }))
      let from = 0
      const buffer: Array<unknown> = []
      let end: Extract<Wire, { t: "end" }> | undefined
      const pull: Effect.Effect<unknown, unknown> = Effect.suspend(() => {
        if (buffer.length > 0) return Effect.succeed(buffer.shift())
        if (end) { const exit = exitOf(end); return exit._tag === "Success" ? Cause.done(exit.value) : settle(exit) }
        return Effect.flatMap(polled(from), (r) => {
          from += r.elements.length
          for (const e of r.elements) buffer.push(decode(m.schemas.emits, e))
          if (r.end) end = r.end
          return pull
        })
      })
      return pull
    }))
  }
  /** A call of a method that receives, opened: what the caller pipes in goes to the actor as elements (no end of
   *  input is sent, spec §4.3); what it emits and its end come back. */
  const receiving = (m: Definition<Signature>, handle: string, actor: Address, own = false) =>
    Ch.fromTransform((upstream: Pull.Pull<unknown, unknown, unknown>, scope) => Effect.gen(function* () {
      const forward = Effect.forever(Effect.flatMap(upstream, (v) => Effect.sync(() =>
        send(actor, { t: "element", handle, value: encode(m.schemas.receives, v), toCaller: false }))))
      yield* Effect.forkIn(Effect.ignore(forward), scope)
      return yield* Ch.toTransform(awaitEnd(m, handle, actor, own) as Channel.Channel<unknown, unknown, unknown>)(Effect.never, scope)
    }))
  /** A call from Effect code: an Effect, or a Channel if the method streams. */
  const call = (d: ActorDefinitionBase<any, any, any>, id: ActorId<string>, method: string, argument: unknown): unknown => {
    const m = methodOf(d, method)
    const actor: Address = { kind: "actor", actor: id.actor, key: id.key }
    if (m.schemas.receives.ast._tag !== "Never") {
      // a method that receives: what the caller pipes in goes to the actor as elements
      // (no end of input is sent, spec §4.3); what it emits and its end come back
      return Ch.unwrap(Effect.map(Effect.service(Idempotency.IdempotencyKey), (key) => {
        const handle = `c-${Idempotency.fresh()}`
        invoke(d, id, method, argument, handle, key ?? Idempotency.fresh())
        return receiving(m, handle, actor, true)
      }))
    }
    const start = Effect.map(Effect.service(Idempotency.IdempotencyKey), (key) => {
      const handle = `c-${Idempotency.fresh()}`
      invoke(d, id, method, argument, handle, key ?? Idempotency.fresh())
      return awaitEnd(m, handle, actor, true)
    })
    return m.schemas.emits.ast._tag === "Never"
      ? Effect.flatMap(start, (e) => e as Effect.Effect<unknown, unknown>)
      : Ch.unwrap(start as Effect.Effect<never>)
  }
  // (the calls from Effect code still waiting when it stops: their invocations go on, and their ends will come to records
  // nobody will read, so each `ShemCall` entity is told its caller left, and collects the record once the end comes)
  // (and those whose caller is done, its `Done` not yet handed over: the stop cuts it off, so it goes again here, under
  // the same id; kept out, the record was never collected, one key per call, ticket 29)
  const left = Effect.suspend(() => Effect.ignore(Effect.timeout(Effect.forEach([...waitingCalls], ([handle, why]) => Effect.ignore(
    callClient(handle).Done(new Envelope({ id: `done:${handle}`, wire: JSON.stringify(why) }), { discard: true })), { concurrency: 16, discard: true }), "2 seconds")))
  yield* Effect.addFinalizer(() => Effect.andThen(left, Effect.suspend(() => { stopped = true; triggeredWith.clear(); return Fiber.interruptAll([...fibers, watching]) })))
  // (what it keeps in memory, for the bookkeeping property, pass 109: not API)
  Object.defineProperty(provider, Symbol.for("shem/internal/system"), { value: { tails, fibers, createdHere, timerFibers, waitingCalls }, enumerable: false })
  return provider
})) as never

// ---------------------------------------------------------------- runners

/** Where every runner of one cluster keeps its state: one SQLite file. */
export interface RunnerOptions {
  /** The SQLite file all runners share: the cluster's messages, runners and shard locks, and Shem's store. */
  readonly sqlite: string
  /** This runner's address, as the other runners reach it (`host` defaults to `localhost`). */
  readonly runner: { readonly host?: string; readonly port: number; readonly listenHost?: string }
  /** Effect Cluster's sharding configuration, over these defaults (they find a runner gone within seconds);
   *  its addresses are `runner`'s, so it takes no `runnerAddress` or `runnerListenAddress` (decision 276). */
  readonly sharding?: ShardingSettings
  /** How long the message storage keeps a message once it has been processed (default one hour): long past any
   *  redelivery, so a message sent again is still dropped by its id; checked a few times per `retention`, at most once a
   *  minute. */
  readonly retention?: Duration.Input
}
/**
 * Sharding settings that notice a runner gone within seconds (the cluster's
 * defaults take a minute): shard locks refreshed each second and expiring
 * after five, runners checked every two seconds, due messages polled twice a
 * second.
 */
/** Effect Cluster's sharding settings but the runner's addresses, which `runner` gives (refused even
 *  from a variable, decision 277). */
export type ShardingSettings = Partial<Omit<ShardingConfig.ShardingConfig["Service"], "runnerAddress" | "runnerListenAddress">>
  & { readonly runnerAddress?: never; readonly runnerListenAddress?: never }
export const shardingDefaults: ShardingSettings = {
  shardLockRefreshInterval: "1 second",
  shardLockExpiration: "5 seconds",
  refreshAssignmentsInterval: "1 second",
  runnerHealthCheckInterval: "2 seconds",
  entityMessagePollInterval: "500 millis",
  entityTerminationTimeout: "5 seconds"
}

/**
 * A `Store` in a SQLite file several processes share (Node's `node:sqlite`,
 * in WAL mode, waiting up to five seconds for another writer).
 */
export const sqliteStore = (path: string): Layer.Layer<ShemProvider.Store> => Layer.effect(ShemProvider.Store, Effect.acquireRelease(Effect.sync(() => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const db = new DatabaseSync(path)
  db.exec("pragma busy_timeout = 5000")
  db.exec("pragma journal_mode = wal")
  db.exec("create table if not exists shem_actors (id text primary key, snapshot text not null)")
  db.exec("create table if not exists shem_runtime (k text primary key, v text not null)")
  const put = db.prepare("insert into shem_actors (id, snapshot) values (?, ?) on conflict(id) do update set snapshot = excluded.snapshot")
  const get = db.prepare("select snapshot from shem_actors where id = ?")
  const all = db.prepare("select id from shem_actors")
  const del = db.prepare("delete from shem_actors where id = ?")
  const putClients = db.prepare("insert into shem_runtime (k, v) values ('clients', ?) on conflict(k) do update set v = excluded.v")
  const getClients = db.prepare("select v from shem_runtime where k = 'clients'")
  // (one statement, so two runners taking a number at once never take the same one, nor set the sequence back: read in
  // one statement and written in another, a runner could write back a number below one another had taken since)
  const next = db.prepare("insert into shem_actors (id, snapshot) values (?, cast(? + 1 as text)) on conflict(id) do update set snapshot = cast(max(cast(snapshot as integer), ?) + 1 as text) returning snapshot")
  return {
    db,
    store: {
      [NEXT_RUN]: (key: string, floor: number) => Number((next.get(key, floor, floor) as { snapshot: string }).snapshot),
      save: (id: string, snap: string) => { put.run(id, snap) },
      remove: (id: string) => { del.run(id) },
      load: (id: string) => (get.get(id) as { snapshot?: string } | undefined)?.snapshot,
      ids: () => (all.all() as Array<{ id: string }>).map((r) => r.id),
      saveClients: (json: string) => { putClients.run(json) },
      loadClients: () => (getClients.get() as { v?: string } | undefined)?.v
    }
  }
}), ({ db }) => Effect.sync(() => db.close())).pipe(Effect.map(({ store }) => store)))

/**
 * A socket runner of the cluster, with its storage: `Sharding` (messages,
 * runners and shard locks in SQLite, through `@effect/sql-sqlite-node`) and
 * Shem's `Store` in the same file. Under `provider`, it runs Shem actors;
 * `host` puts them together.
 */
/** A port: an integer from 1 to 65535. */
const refusePort = (where: string, port: unknown): void => {
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${where}: port ${shown(port)} is not a port (an integer from 1 to 65535)`)
}
const refuseHost = (where: string, key: string, host: unknown): void => {
  if (host != null && (typeof host !== "string" || host === "")) throw new Error(`${where}: ${key} ${shown(host)} is not a host name (a non-empty string)`)
}
/** A runner's options checked: the SQLite file a non-empty string; `runner` an object with a port and host names. */
const refuseRunner = (where: string, options: { readonly sqlite?: unknown; readonly runner?: unknown }): void => {
  if (typeof options.sqlite !== "string" || options.sqlite === "") throw new Error(`${where}: sqlite ${shown(options.sqlite)} is not a file name (a non-empty string)`)
  const r = options.runner as { host?: unknown; port?: unknown; listenHost?: unknown } | undefined
  if (r === null || typeof r !== "object" || Array.isArray(r)) throw new Error(`${where}: runner ${shown(r)} is not an object ({ port, host?, listenHost? })`)
  refuseUnknownKeys(`${where}: runner`, r, ["host", "port", "listenHost"])
  refusePort(`${where}: runner`, r.port)
  refuseHost(`${where}: runner`, "host", r.host)
  refuseHost(`${where}: runner`, "listenHost", r.listenHost)
}
/** How long a processed message is kept by default (`RunnerOptions.retention`). */
const RETENTION = 60 * 60_000
/** A retention: a duration of zero or more. */
const retentionOf = (where: string, retention: unknown): number => {
  if (retention == null) return RETENTION
  const d = Duration.fromInput(retention as Duration.Input)
  const ms = Option.isSome(d) ? Duration.toMillis(d.value) : Number.NaN
  if (!(ms >= 0)) throw new Error(`${where}: retention ${shown(retention)} is not a duration of zero or more`)
  return ms
}
/**
 * The message storage's collector: Effect Cluster keeps every message, and its reply, in SQLite once processed (its id
 * is how a message sent again is dropped), so the tables only grew (ticket 10). Each runner deletes the messages
 * processed more than `retention` ago, with their replies, a few times per `retention` (at most once a minute); a
 * message not yet processed (one due later, one a runner is applying) is never touched. A message's id is a snowflake,
 * whose high bits are the time it was made.
 */
const collector = (path: string, retention: number): Layer.Layer<never> => Layer.effectDiscard(Effect.acquireRelease(Effect.sync(() => {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const db = new DatabaseSync(path)
  db.exec("pragma busy_timeout = 5000")
  const sweep = () => {
    const before = Snowflake.make({ timestamp: Math.max(Snowflake.constEpochMillis, Date.now() - retention), machineId: 0 as never, sequence: 0 })
    try {
      db.exec("begin immediate")
      db.prepare("delete from cluster_replies where request_id in (select id from cluster_messages where processed = 1 and id < ?)").run(before)
      db.prepare("delete from cluster_messages where processed = 1 and id < ?").run(before)
      db.exec("commit")
    } catch {
      // (the tables not made yet, or the database busy past its timeout: the next sweep tries again)
      try { db.exec("rollback") } catch { /* no transaction */ }
    }
  }
  const timer = setInterval(sweep, Math.max(100, Math.min(60_000, retention / 4)))
  timer.unref()
  return { db, timer }
}), ({ db, timer }) => Effect.sync(() => { clearInterval(timer); db.close() })))

export const runner = (options: RunnerOptions): Layer.Layer<Sharding.Sharding | ShemProvider.Store, unknown> => {
  refuseNonObject("runner", options)
  refuseRunner("runner", (options ?? {}) as never)
  const retention = retentionOf("runner", options.retention)
  const address = RunnerAddress.make(options.runner.host ?? "localhost", options.runner.port)
  const listen = options.runner.listenHost != null ? Option.some(RunnerAddress.make(options.runner.listenHost, options.runner.port)) : Option.none()
  const cluster = NodeClusterSocket.layer({
    storage: "sql",
    shardingConfig: { ...shardingDefaults, ...options.sharding, runnerAddress: Option.some(address), runnerListenAddress: listen }
  }).pipe(Layer.provide(SqliteClient.layer({ filename: options.sqlite })))
  return Layer.mergeAll(cluster, sqliteStore(options.sqlite), collector(options.sqlite, retention)) as never
}

// ---------------------------------------------------------------- host

/** An HTTP port answering as Shem's `Http.handler` does, for every served actor type. */
export interface HttpOptions { readonly port: number; readonly host?: string }

/** A fetch handler served by Node's HTTP server (the body streams both ways). */
const listen = (handle: (request: Request) => Promise<Response>, options: HttpOptions) => Effect.acquireRelease(Effect.callback<Server>((resume) => {
  const server = createServer((req, res) => {
    // (from the path alone: an absolute-form target or an odd Host header would make no URL, decision 249)
    let url: URL
    // (appended to an origin, not resolved against one: a path starting `//` is a path, not a host, decision 250)
    const path = (req.url ?? "/").replace(/^[a-z]+:\/\/[^/]*/i, "") || "/"
    try { if (!path.startsWith("/")) throw new Error("not a path"); url = new URL(`http://localhost${path}`) } catch { res.writeHead(400).end(); return }
    const headers = new Headers()
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v); else if (Array.isArray(v)) for (const x of v) headers.append(k, x)
    const abort = new AbortController()
    res.on("close", () => { if (!res.writableFinished) abort.abort() })
    const hasBody = req.method !== "GET" && req.method !== "HEAD"
    let request: Request
    try { request = new Request(url, { method: req.method ?? "GET", headers, signal: abort.signal, ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream, duplex: "half" } : {}) } as RequestInit) }
    catch { res.writeHead(400).end(); return }
    handle(request).then(async (response) => {
      res.writeHead(response.status, Object.fromEntries(response.headers))
      if (response.body) for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) res.write(chunk)
      res.end()
    }).catch((e) => { if (!res.headersSent) res.writeHead(500); res.end(String(e)) })
  })
  server.once("error", (e) => resume(Effect.die(e)))   // (a port in use, say)
  server.listen(options.port, options.host ?? "0.0.0.0", () => resume(Effect.succeed(server)))
}), (server) => Effect.callback<void>((resume) => { server.closeAllConnections(); server.close(() => resume(Effect.void)) }))

/**
 * A runner hosting these actors: the cluster's runner (`runner`), this
 * provider, the actors hosted with their functions, and (with `http`) an
 * HTTP port answering as `Http.handler` does, so `Http.provider` or any
 * HTTP client reaches them through any runner.
 *
 *     Layer.launch(ShemCluster.host({ actors: [counter, desk], functions: price,
 *       sqlite: "cluster.db", runner: { port: 34431 }, http: { port: 8080 } })).pipe(NodeRuntime.runMain)
 *
 * Every runner of a cluster hosts the same actors and functions: an
 * actor type, or a function, is reached on whichever runner the cluster
 * places it. So `host` refuses, at the type level, actors whose functions
 * `functions` does not implement, or that create or call an actor type not
 * hosted here, as Cloudflare's and Golem's do; and an actor type listed
 * twice.
 */
/** The evidence `ShemProvider.host` provides for these actors. */
type Hosted<As extends ReadonlyArray<AnyActorImpl>> = Layer.Success<ReturnType<typeof ShemProvider.host<As>>>
export const host = <const As extends ReadonlyArray<AnyActorImpl>>(
  // `functions`: every function the actors call (`Fn.implement` Layers, needing at most the runner's store, as
  // `ClaudeAgent.storeSessions` does, decision 254)
  // (what the runner gives its functions: the store, sharding, and this provider, decision 269)
  options: HostOptions<As, ShemProvider.Store | Sharding.Sharding | ShemProvider.ShemProvider, unknown> & RunnerOptions & { readonly http?: HttpOptions },
  // every actor type of the cluster is hosted by every runner: the actor types they create or call must be hosted here
  ..._check: HostedTogether<ActorsRequired<As> | ActorTypesCalled<As> | DeclaredRequirements<As> | Relabelled<As>>) => {   // (and a loop harness's tool checks)
  // (a key it does not read is refused, as Cloudflare's `host` does, decisions 285, 286)
  if (options === undefined) throw new Error("host: no options (actors, sqlite and runner are required)")
  refuseNonObject("host", options)
  refuseUnknownKeys("host", options, ["actors", "functions", "sqlite", "runner", "sharding", "retention", "http"])
  // (each value of the right type, refused naming its option: a port of NaN, -1, 0 or Infinity was taken, and a port or
  // host of another type failed with "Schema validation failed", naming neither, pass 109)
  if (!Array.isArray(options.actors)) throw new Error(`host: actors ${shown(options.actors)} is not a list of implementations`)
  for (const a of options.actors as ReadonlyArray<unknown>) if (!isImplementation(a as never)) throw new Error(`host: actors holds ${(a as { definition?: { name?: string }; name?: string } | null)?.definition?.name ?? (a as { name?: string } | null)?.name ?? shown(a)}, which is not an implementation Actor.implement made of the definition it names`)
  if (options.functions != null && !Layer.isLayer(options.functions)) throw new Error(`host: functions ${shown(options.functions)} is not a Layer (Fn.implement's, merged)`)
  refuseRunner("host", options)
  retentionOf("host", options.retention)
  if (options.http !== undefined) {
    if (options.http === null || typeof options.http !== "object" || Array.isArray(options.http)) throw new Error(`host: http ${shown(options.http)} is not an object ({ port, host? })`)
    refuseUnknownKeys("host: http", options.http, ["port", "host"])
    refusePort("host: http", options.http.port)
    refuseHost("host: http", "host", options.http.host)
  }
  const actors = options.actors as unknown as ReadonlyArray<ActorImpl<any, any, any, any>>
  for (const a of options.actors) if (!isImplementation(a)) throw new Error(`host: ${a.definition?.name ?? "an actor"} is not an implementation Actor.implement made of the definition it names`)
  // an actor type is hosted once (a second implementation would never run)
  if (new Set(actors.map((a) => a.definition.name)).size !== actors.length) throw new Error(`host: an actor type is listed twice (${actors.map((a) => a.definition.name).join(", ")})`)
  const functions = (options.functions ?? Layer.empty) as Layer.Layer<never>
  const hostedLayer = (ShemProvider.host as (...impls: ReadonlyArray<unknown>) => Layer.Layer<never, never, ShemProvider.ShemProvider>)(...actors).pipe(Layer.provide(functions))
  const http = options.http
  // (the functions too, at POST /fn/<name>, as `Http.handler` serves them: every function `functions` implements; only
  // the actors were, so a function's calls and its `triggerAt` through `Http.provider` found no route, ticket 21)
  const front = http === undefined ? Layer.empty : Layer.effectDiscard(Effect.gen(function* () {
    const ctx = yield* Effect.context<never>()
    const served = [...ctx.mapUnsafe].filter(([k]) => k.startsWith("shem/fn/")).map(([, f]) => (f as FunctionService).definition)
    const handle = yield* (Http.handler as (...ds: ReadonlyArray<unknown>) => Effect.Effect<Http.Handler, never, ShemProvider.ShemProvider>)(...actors.map((a) => a.definition), ...served)
    yield* listen(handle, http)
  })).pipe(Layer.provide(functions))
  const layer = Layer.merge(hostedLayer, front).pipe(Layer.provideMerge(provider), Layer.provideMerge(runner(options)))
  // an actor type listed twice (only one would run): the result is not the Layer (checked in the result, not the
  // arguments, so a generic helper's names, not known there, still serve; it throws, too)
  // (with the hosted actors' evidence, as `host` gives it: Effect code on this runner uses them, decision 248)
  return layer as unknown as [TwiceHosted<As>] extends [never] ? Layer.Layer<Hosted<As> | ShemProvider.ShemProvider | Sharding.Sharding | ShemProvider.Store, unknown>
    : { readonly "an actor type is listed twice": TwiceHosted<As> }
}
