/**
 * The in-process system: actor hosts connected by a queue (the memory and
 * SQLite providers). Wires are delivered from one queue (no order between
 * them is promised, decision 293); each host's snapshot is
 * saved after every wire it receives; timers fire with the provider's clock;
 * function calls go to an executor the provider supplies; calls from Effect
 * code are client records (kept durably for receipts when submitted).
 * Recovery: hosting an actor type restores its stored actors and re-sends
 * their pending requests (at least once, same idempotency key).
 */
import type { CallTable, KeptEnd, Lookup, TableBounds } from "./call-table.js"
import { DEFAULT_TABLE_BOUNDS, emptyTable, FN_END_REFUSED, fnShardOf, fnStartRefused, fnUnconfirmedWhy, keptOf, lookup, record, type FnEnded } from "./call-table.js"
import { Cause, Duration, Effect, Exit as EffectExit, Fiber } from "effect"
import type { ActorDefinitionBase, ActorId } from "./actor.js"
import { respelled, showId } from "./actor.js"
import type { Definition, Exit, Signature } from "./function.js"
import type { AnyMessage, InvocationPort, MessageClient, MessageOf } from "./forms.js"
import { channelCall, effectCall } from "./forms.js"
import type { AnyDef } from "./node.js"
import type { Address, HostSnapshot, InOrder, Transport, Wire } from "./host.js"
import { ActorHost, arrive, heardAll, keptKey, mapExit, methodOf, SnapshotUndecodable } from "./host.js"
import { runUnendedWords, unavailableExit, unconfirmedExit, type FreeReason } from "./unavailable.js"
import { endOf, keptCall, listed, storeActors, submittedCall, type CallEnd, type ListedActor, type ListedCall, type Stamps } from "./inspection.js"
import { inspectedOf, type Inspected } from "./inspect.js"
import { cancelledOf, endJsonOf, NOT_SUBMITTED, type Cancelled } from "./cancel.js"
import { freshTimerId, TIMER_CANCELLED, TIMER_NOT_PENDING, type TimerCancelled, type TimerTarget } from "./timers.js"
import { Schema } from "effect"
import { fresh } from "../Idempotency.js"
import { DEFAULT_LEASE, hasInputRoom, hasRoom, sizeOf } from "./bounds.js"

/** The store key of a created actor's recorded init (before the actor's own snapshot exists). */
const INIT = "shem-init:"
/** What the in-process system keeps in a store. */
export interface SystemStore {
  /** Write an entry. The system runs the Effect at once; one that completes synchronously is used as it returns. */
  readonly save: (id: string, snapshot: string) => Effect.Effect<void, unknown>
  readonly load: (id: string) => string | undefined
  /** The file it keeps its entries in, for a store that has one (`sqliteStore`'s, as given): `shem doctor` names it. */
  readonly file?: string
  /** The ids stored (for recovery). Optional: without it the system names each actor it stores in entries of its own
   *  (`~actor/0`, `~actor/1`, ...), so recovery finds them all the same. */
  readonly ids?: () => ReadonlyArray<string>
  /** Client records of submitted invocations, all in one entry: read (and emptied) only to move a store from before
   *  ticket 32 to one entry per record (`~receipt/<handle>`, each written alone, `save`). */
  readonly saveClients?: (json: string) => Effect.Effect<void, unknown>
  readonly loadClients?: () => string | undefined
  /** Remove an entry (a fired timer, an applied triggered request); a store without it has the entry saved empty. */
  readonly remove?: (id: string) => Effect.Effect<void, unknown>
  /** Submitted invocations' records kept apart, with their deadlines indexed (`ReceiptStore`). Optional: without it
   *  the records are entries (`~receipt/<handle>`, or slots), all held in memory too. */
  readonly receipts?: ReceiptStore
  /**
   * Compare and set, atomically: if the entry is `expected` (`undefined`: absent), make it `next` (`undefined`: remove
   * it) and answer true; otherwise change nothing and answer false. Atomic against every writer of the store, in any
   * process that shares it. The in-process system does not use it; a provider that coordinates its processes through
   * the store needs it (Shem's Cluster provider, for its protocol record, `shem-cluster`).
   */
  readonly swap?: (id: string, expected: string | undefined, next: string | undefined) => Effect.Effect<boolean, unknown>
  /** For a store whose reads show its writes still waiting to be made (`load` and `ids` read them, made or waiting): the
   *  write of `id` it still waits to make, if any, as an Effect that completes once it is made and fails if it is
   *  refused. A provider that runs turns side by side (Effect Cluster) makes a turn that read such a value wait on it,
   *  and refuses the turn if the write is refused (the turn then runs again), so nothing leaves on a value the store
   *  may never hold. A store whose reads show only what it has made needs none. */
  readonly waiting?: (id: string) => Effect.Effect<void, unknown> | undefined
  /** When an entry was first and last written (milliseconds), for a store that keeps them with each write (decision
   *  496: no extra write; `sqliteStore` and `memoryStore` do): what `shem actors` lists as an actor's created and
   *  active times. A store without it lists none. */
  readonly stamps?: (id: string) => Stamps | undefined
}
/** Where a store keeps submitted invocations' records apart, by handle, with their deadlines indexed (ticket 32): an
 *  ended record is then held only here (read when attached, not in memory), a restart reads only the records without
 *  a deadline (their invocations still running), and records past their deadline are deleted in batches through the
 *  index, never reading the others: the work is the records due, not the records kept. */
export interface ReceiptStore {
  /** Write a record (its JSON) with its deadline (none while its invocation runs). */
  readonly save: (handle: string, record: string, until: number | undefined) => Effect.Effect<void, unknown>
  readonly load: (handle: string) => string | undefined
  readonly remove: (handle: string) => Effect.Effect<void, unknown>
  /** The records without a deadline, `[handle, record]`: those whose invocations had not ended. */
  readonly running: () => ReadonlyArray<readonly [string, string]>
  /** Delete at most `limit` of the records whose deadline is at or before `now`, earliest first; how many it deleted
   *  (a write: an Effect, as `save` and `remove` are). */
  readonly removeDue: (now: number, limit: number) => Effect.Effect<number, unknown>
  /** The earliest deadline kept, if any. */
  readonly next: () => number | undefined
  /** The ended records whose deadline is after `now`, `[handle, record]`: what `shem calls` lists of them (ticket 67;
   *  an inspection read, never on a call's path). */
  readonly ended: (now: number) => ReadonlyArray<readonly [string, string]>
}
/** Deadlines by when they fall, earliest first (a binary heap): the sweep takes only those due, O(log n) each. */
class Deadlines {
  private readonly at: Array<number> = []
  private readonly of: Array<string> = []
  get size(): number { return this.at.length }
  first(): number | undefined { return this.at[0] }
  push(at: number, handle: string): void {
    let i = this.at.length
    this.at.push(at); this.of.push(handle)
    while (i > 0) {
      const up = (i - 1) >> 1
      if (this.at[up]! <= at) break
      this.at[i] = this.at[up]!; this.of[i] = this.of[up]!
      i = up
    }
    this.at[i] = at; this.of[i] = handle
  }
  /** Take the earliest: `[at, handle]`. */
  pop(): readonly [number, string] | undefined {
    const n = this.at.length
    if (n === 0) return undefined
    const top = [this.at[0]!, this.of[0]!] as const
    const lastAt = this.at.pop()!, lastOf = this.of.pop()!
    if (n > 1) {
      let i = 0
      for (;;) {
        const l = 2 * i + 1, r = l + 1
        let m = i, mAt = lastAt
        if (l < n - 1 && this.at[l]! < mAt) { m = l; mAt = this.at[l]! }
        if (r < n - 1 && this.at[r]! < mAt) { m = r; mAt = this.at[r]! }
        if (m === i) break
        this.at[i] = this.at[m]!; this.of[i] = this.of[m]!
        i = m
      }
      this.at[i] = lastAt; this.of[i] = lastOf
    }
    return top
  }
}
/** How many records one batch of the sweep deletes from a `ReceiptStore` before it lets other work run. */
const SWEEP_BATCH = 500
interface ClientRecord {
  readonly actor: string
  readonly method: string
  readonly durable: boolean
  outcome?: Exit
  elements: Array<unknown>
  /** Its elements by index (decision 462; none: none numbered yet): `elements` holds those below `next`, in order;
   *  `ahead`, those arrived ahead of a gap, waiting for it. */
  heard?: InOrder
  /** Its end, arrived before elements it counts: its outcome once they are in (decision 462). */
  held?: { readonly exit: Exit; readonly count: number }
  /** A submitted invocation's invoke, kept with its record until its actor has it, so a restart re-sends it. */
  invoke?: { readonly to: Address; readonly wire: Wire }
  /** A submitted invocation's retention (ms), given at its submission (`Invocation.withRetention`, else the system's
   *  `ReceiptRetention`, at most its `MaxReceiptRetention`); a record from before has none, and keeps the system's. */
  retention?: number
  /** A submitted invocation's deadline (ms since the epoch): its end's time plus its retention, stamped when the end is
   *  recorded. An attach at or after it finds no record, whether or not the record has been deleted yet; the record
   *  is deleted once it has passed (ticket 32). */
  until?: number
  /** A submitted one's idempotency key, when it was submitted and when it ended (ms), kept in the record's own write
   *  (`shem calls`, ticket 67, decision 496: the key is in its invoke only until delivered). */
  key?: string
  at?: number
  endedAt?: number
}
type Impl = AnyDef & { readonly definition: ActorDefinitionBase<any, any, any> }
export interface Events { readonly element: (v: unknown) => void; readonly end: (exit: Exit) => void; readonly applied?: () => void }
/** How a provider executes a function call: the call's wire, and where answers go (an answer's promise, if any, settles
 *  once it is applied: an element whose actor's turn waits for room for a caller's elements holds its run until then,
 *  `bounds.ts`). */
// (`send`'s `taken`: told once the run has taken the element, `CallInput`; what it holds of its caller's input went down)
/** A function call's port: `interrupt` cuts the call, and calls `ended` once its run has ended (an uninterruptible
 *  part, a WorkspaceLocal write, runs to its end first: ticket 147). An executor must call it: until then the system
 *  holds the call (`functionPorts`). */
export type Executor = (wire: Extract<Wire, { t: "call" }>, answer: (wire: Wire) => Promise<void> | void) => { readonly send: (v: unknown, taken?: () => void) => void; readonly interrupt: (ended?: () => void) => void } | undefined
/** A delivery: where, the wire, and the id under which the store keeps it until applied. */
type Delivery = readonly [Address, Wire, string?]
/** A message whose turn waits for room for a caller's elements (`bounds.ts`), with the later messages of its own
 *  invocation (by handle) behind it, in order; `need`: by caller, the turn's elements and their characters. */
// (`need` keys: a caller from Effect code's handle, or a stream between actors, `streamKey`)
// (`trying`: the first of them, taken out to be tried again, once there is room; the others wait behind it until it is
// applied, so a read lets one turn go, not every message behind it tried and parked again, which was quadratic)
// (`at`: the actor whose turns wait, for the cycle check, `cycleFrom`)
type RoomWait = { need: ReadonlyMap<string, { readonly count: number; readonly chars: number }>; readonly wires: Array<Delivery>; trying?: Delivery; readonly at?: Extract<Address, { kind: "actor" }> }
/** A stream an actor's turns send on, as `RoomWait.need` names it: its input to a request it made (`in`), or its
 *  output to an actor calling it (`out`), by the invocation's handle (`bounds.ts`). */
const streamKey = (dir: "in" | "out", handle: string) => `\u0001${dir}\u0000${handle}`
const streamOf = (key: string): { readonly dir: "in" | "out"; readonly handle: string } | undefined =>
  key.startsWith("\u0001") ? { dir: key.slice(1, key.indexOf("\u0000")) as "in" | "out", handle: key.slice(key.indexOf("\u0000") + 1) } : undefined

const encode = toJson
const decode = fromJson
import { fromJson, toJson } from "./json.js"
const keyOf = (a: { readonly actor: string; readonly key: string }) => `${a.actor}/${a.key}`
/** The store entry holding pending timers, all in one (a store that cannot list its ids, and stores from before
 *  pass 104; not an actor id: no actor type is "~timers"). */
const TIMERS = "~timers"
/** The store entry holding triggered requests not yet applied, all in one (as `TIMERS`). */
const TRIGGERED = "~triggered"
/** The prefixes of the store entries holding one pending timer, and one triggered request, each (adversarial pass
 *  104: the one entry holding them all was rewritten whole at each send and each delivery, O(n^2) bytes). */
const TIMER = "~timer/"
const TRIGGERED_PREFIX = "~triggered/"
/** The prefix of the entries naming the actors a store that cannot list its ids holds, one actor each, numbered from 0
 *  with no gaps (`~actor/0`, `~actor/1`, ...): written once per actor, before its first snapshot or its creation's
 *  record, so a restart finds every stored actor and resumes its pending work when its type is hosted (ticket 6:
 *  without them such a store's actors resumed only when each was next used). */
const ACTOR_INDEX = "~actor/"
/** The prefix of the entry holding one submitted invocation's record, by handle (ticket 32: all of them were one entry,
 *  rewritten whole at every change, and kept for ever). */
const RECEIPT = "~receipt/"
/** The prefix of the entries holding the records of a store that cannot list its ids or remove an entry, one record
 *  each (`[handle, record]`), numbered from 0 with no gaps: a record deleted frees its slot (saved empty) for the next
 *  one, so there are never more slots than records held at once (by handle, such a store kept an empty entry of every
 *  record ever made). */
const RECEIPT_SLOT = "~receipt-slot/"
/** The prefix of the entries holding the functions' tables of calls by key (decision 815), one per shard: a function
 *  and the scope of the calls it holds (`fnShardOf`; the calling actor's id, or "" for keys their callers gave). Each is
 *  a `CallTable` as JSON, bounded by the provider's `CallTableBounds`, written when a call one per key ends (before its
 *  end is sent) or, unsafe to repeat, starts (before it runs). A store from before has none: no table, nothing kept. */
const FN_TABLE = "~fntable/"
/**
 * A function call one per key that is running here (decision 815): its first caller (`handle`, `replyTo`, its `run`),
 * the time that caller first sent it, the elements it has emitted (encoded, as sent), the calls of its key attached to
 * it (each hears what it emitted so far, then the rest and its end, under its own handle), and the ids of the stored
 * deliveries of it (a triggered or timed call) released once its end is recorded. `first`: its first caller still
 * hears it (it went away while calls were attached: the run goes on for them).
 */
interface FnRun {
  readonly rk: string; readonly shard: string; readonly name: string
  readonly handle: string; readonly replyTo: Address; readonly run?: number; readonly sent: number
  readonly elements: Array<unknown>
  readonly attached: Array<{ readonly handle: string; readonly replyTo: Address; readonly run?: number }>
  readonly keptIds: Array<string>
  first: boolean
  /** its end recorded (or its start refused): nothing more of it is recorded or sent */
  done?: boolean
  /** every caller left and it was asked to stop, at this time (ms): its key held until it has ended (ticket 425) */
  leaving?: number
  /** the calls of its key that came while it was ending: run once it has ended, or `RunUnended` within one bound */
  waiting?: Array<{ readonly wire: Extract<Wire, { t: "call" }>; readonly kept: string | undefined; timer?: ReturnType<typeof setTimeout> }>
}
/** The run an actor caller hears a function call's answers as (ticket 27: `run`, none the first); none for any other. */
const runOfCaller = (replyTo: Address, run: number | undefined): number | undefined => replyTo.kind === "actor" ? run ?? 1 : undefined
/** An answer of a call one per key, for another caller of it: under that caller's handle and run. */
const restamped = (w: Wire, handle: string, run: number | undefined): Wire => {
  const { run: _r, ...rest } = w as Wire & { readonly run?: number }
  void _r
  return { ...rest, handle, ...(run !== undefined ? { run } : {}) } as Wire
}
/** An Effect caller's call of a function with a key it gave (`callOnce`), in this process: its events, and its stream's
 *  elements by index and its end held until they are in (decision 462). */
interface FnCaller { readonly events: Events; heard?: InOrder; held?: { readonly exit: Exit; readonly count: number } }
/** How long a submitted invocation's record is kept after its end by default: 24 hours (`ShemProvider.ReceiptRetention`). */
export const RECEIPT_RETENTION = 24 * 60 * 60_000
/** The longest retention a submission may ask for by default: 7 days (`ShemProvider.MaxReceiptRetention`). */
export const MAX_RECEIPT_RETENTION = 7 * 24 * 60 * 60_000
interface Timer { readonly id: string; readonly at: number; readonly to: Address; readonly wire: Wire
  /** when it was set (ms), for `shem calls` (ticket 67); none in a store from before */
  readonly made?: number }

/** What is stored for an actor: its host's snapshot, and the system's bookkeeping beside it (adversarial pass 107). */
type Saved = HostSnapshot & {
  /** the next element number each of its requests expects */
  readonly got?: Readonly<Record<string, number>>
  /** the elements it sent its callers that their snapshots do not hold yet */
  readonly emitted?: Readonly<Record<string, { readonly base: number; readonly wires: Array<Wire> }>>
  /** the elements it sent its requests (`send`) that their callees' snapshots do not hold yet (all of them, to a
   *  function, which runs again from the start), replayed after the request is re-sent (adversarial pass 111) */
  readonly sent?: Readonly<Record<string, { readonly base: number; readonly wires: Array<Wire> }>>
  /** the next element number each invocation it serves expects from its caller */
  readonly gotIn?: Readonly<Record<string, number>>
  /** the elements and ends it sent submitted invocations that their client records may not hold (adversarial pass 112) */
  readonly toClients?: Readonly<Record<string, { readonly base: number; readonly wires: Array<Wire> }>>
}
/** A delivery longer than this (ms) has taken real time: the delivery burst's clock is read again after it. */
const SLOW_DELIVERY = 5
/** The longest single wait a timer allows. */
const MAX_WAIT = 2 ** 31 - 1

/** For tests: told of every `LocalSystem` as it is made (a provider's, built inside its Layer), so a check can read
 *  its state (`requestsSent`); none set: nothing. */
export const localSystems: { built?: (s: LocalSystem) => void } = {}

export class LocalSystem {
  private readonly impls = new Map<string, Impl>()
  private readonly hosts = new Map<string, ActorHost>()
  private readonly pendingInit = new Map<string, unknown>()
  // (a fired timer's wire carries the timer's id: the timer stays in the store until its wire has been applied)
  private readonly queue: Array<readonly [Address, Wire, string?]> = []
  private readonly clients = new Map<string, ClientRecord>()
  private readonly listeners = new Map<string, Events>()
  private readonly functionPorts = new Map<string, { readonly send: (v: unknown, taken?: () => void) => void; readonly interrupt: (ended?: () => void) => void; readonly name?: string }>()
  /** How long a run asked to stop may take to end before it is reported unended (`ShemProvider.MidCallBound`, ticket
   *  425). */
  midCallBound = 30_000
  /** For tests (not API): each `RunUnended` a waiting call is answered, with when its key's run was asked to stop
   *  (`left`), when the call came (`came`), when its answer was due (`due`), and when it was decided (`at`: at or
   *  after `due`, by the event loop's lateness), all on this provider's clock (ticket 425). */
  unendedAnswered: ((left: number, came: number, due: number, at: number) => void) | undefined = undefined
  /** A run asked to stop (`name`'s call `handle`) reported at each mid-call bound until it has ended, by name, with what
   *  it holds (ticket 425: nothing is freed before its end, and no such wait is silent). Ends the report. */
  private unended(name: string, handle: string, held: string): () => void {
    const since = Date.now()
    const timer = setInterval(() => { this.fork(Effect.logWarning(runUnendedWords(name, handle, Date.now() - since, held))) }, this.midCallBound)
    ;(timer as { unref?: () => void }).unref?.()
    return () => { clearInterval(timer) }
  }
  /** A function call cut by its caller (its end toward the function): interrupted, and held until its run has ended
   *  (ticket 147). Forgotten at once, as before, an uninterruptible part (a WorkspaceLocal upload's or edit's write)
   *  ran on after the system held nothing about it, so the interrupts property, waiting for the system to hold nothing,
   *  read an upload part-way and an edit before it landed. */
  private cutCall(handle: string, ended?: () => void): void {
    const port = this.functionPorts.get(handle)
    if (port === undefined) { ended?.(); return }
    // (reported at each mid-call bound until it has ended, ticket 425)
    const report = this.unended(port.name ?? "?", handle, ended === undefined ? "its port" : "its key")
    port.interrupt(() => { report(); if (this.functionPorts.get(handle) === port) this.functionPorts.delete(handle); ended?.() })
  }
  /** The functions' tables of calls by key, by shard (`fnShardOf`), as loaded from the store or kept here (decision
   *  815); the calls one per key running here, by their key in the table (`keptKey`), and by each caller's handle. */
  private readonly fnShards = new Map<string, CallTable>()
  private readonly fnRuns = new Map<string, FnRun>()
  private readonly fnRunOf = new Map<string, FnRun>()
  /** Effect callers' calls of functions with keys they gave, by handle (`callOnce`). */
  private readonly fnCallers = new Map<string, FnCaller>()
  /** Whether a function call's function is unsafe to repeat (`replay: "unsafe"`, decision 815): its start is recorded
   *  in its table before it runs. */
  unsafe?: (wire: Extract<Wire, { t: "call" }>) => boolean
  readonly defects: Array<string> = []
  /** How the system runs what it starts on its own (its logs, function calls): `Effect.runFork`, with the logging of
   *  the context its provider was built in once the provider sets it (under `shem`, stderr's, never stdout's). */
  fork: <A, E>(effect: Effect.Effect<A, E>) => Fiber.Fiber<A, E> = (effect) => Effect.runFork(effect)
  /** A defect: kept (for tests and tools) and logged, as every provider logs them. */
  defect(message: string): void { this.defects.push(message); this.fork(Effect.logError(message)) }
  private draining = false
  /** By call from Effect code that streams (its handle; not a receipt's): the elements its caller holds unread (their
   *  sizes, oldest first, and characters in all), which bound the turns of the actor serving it (`bounds.ts`). Gone
   *  once the call has ended. */
  private readonly unread = new Map<string, { readonly sizes: Array<number>; chars: number }>()
  /** Messages waiting for room for a caller's elements, by actor and handle (`RoomWait`). */
  private readonly roomWaits = new Map<string, RoomWait>()
  /** The messages taken out of a `RoomWait` to be tried again, with the wait's key (`RoomWait.trying`). */
  private readonly tryingKey = new WeakMap<Delivery, string>()
  /** The delivery `run` is making now; and whether `deliver` left it waiting for room. */
  private delivering: Delivery | undefined
  private roomParked = false
  /** Deliveries whose sender waits until each is applied (a function run's elements, `Executor`). */
  private readonly whenApplied = new WeakMap<Delivery, () => void>()
  /** Wait-for cycles of actors' turns (ticket 111, `cycleFrom`; decision 800): whom each bounded stream goes to; and the
   *  ends a cycle check made, which do not wait behind the room waits of their request. */
  private readonly streamTo = new Map<string, Address>()
  private readonly cycleEnds = new WeakSet<Wire>()
  /** Elements sent on a bounded stream, each with whom to tell once its receiver has applied it (`bounds.ts`): a turn of
   *  the receiving actor saved, a function run took it, or it was dropped, its invocation over. Not once it waits (for
   *  room, behind a refused turn, for its type to be hosted): then once it is applied in the end. */
  private readonly acks = new WeakMap<Wire, () => void>()
  /** What each bounded stream between actors holds unapplied (`streamKey`): the sizes of the elements sent on it and
   *  not yet applied, oldest first, and their characters; `gen` tells a stream begun again after its end from the one
   *  that ended, so a late element of the old one changes nothing. */
  private readonly streams = new Map<string, { readonly gen: number; readonly sizes: Array<number>; chars: number }>()
  private streamGen = 0
  executor?: Executor
  /** Whether a function call can run here now (an implementation of it is known): a call kept in the store waits for one
   *  rather than ending, so a restart that has not built the function's implementation yet does not lose it. */
  canCall?: (wire: Extract<Wire, { t: "call" }>) => boolean
  /** Observes every wire delivered to an actor (the provider's event stream), and each element and end an actor's
   *  invocation answers a caller that is no actor (an HTTP or Effect caller), under that actor (ticket 68): what a
   *  follower of an invocation called from outside sees of it. */
  observer?: (event: { readonly actor: string; readonly wire: Wire["t"]; readonly handle?: string; readonly method?: string; readonly end?: CallEnd; readonly toCaller?: true }) => void

  /** For tests: how many times each request (by handle) went to the host's transport, a call or an invoke, sent or
   *  re-sent; counted as `send` is called, before any write or queue, so a send is seen the moment it is made. */
  readonly requestsSent = new Map<string, number>()

  constructor(readonly store?: SystemStore, readonly receiptRetention: number = RECEIPT_RETENTION, readonly idleTime: number = 5 * 60_000) {
    localSystems.built?.(this)
    // (a store that cannot list its ids: the actors it holds, from their index entries; each entry is written once and
    // never removed, so the first missing number ends the list)
    if (store && store.ids === undefined) {
      for (let i = 0; ; i++) {
        const k = store.load(ACTOR_INDEX + i)
        if (k === undefined || k === "") { this.nextIndex = i; break }
        this.indexed.add(k)
      }
    }
    // submitted invocations' records: one entry each, by handle (`~receipt/<handle>`, listed by the store's ids) or, for
    // a store that cannot list or remove them, by slot (`~receipt-slot/<n>`); a store from before keeps them all in one
    // entry, moved to one each here
    const ids = store?.ids?.() ?? []
    if (store) {
      // (kept apart: only the running ones, the ended ones are read when attached)
      if (store.receipts) { for (const [h, json] of store.receipts.running()) this.clients.set(h, JSON.parse(json) as ClientRecord) }
      else if (this.byHandle) { for (const k of ids) if (k.startsWith(RECEIPT)) { const json = store.load(k); if (json) this.clients.set(k.slice(RECEIPT.length), JSON.parse(json) as ClientRecord) } }
      else for (let i = 0; ; i++) {
        const json = store.load(RECEIPT_SLOT + i)
        if (json === undefined) { this.nextSlot = i; break }
        if (json === "") { this.freeSlots.push(i); continue }
        const [h, r] = JSON.parse(json) as [string, ClientRecord]
        this.slots.set(h, i)
        this.clients.set(h, r)
      }
      const legacy = store.loadClients?.()
      if (legacy && legacy !== "[]") {
        for (const [h, r] of JSON.parse(legacy) as Array<[string, ClientRecord]>) {
          if (!r.durable || this.clients.has(h)) continue
          this.clients.set(h, r)
          this.migrating(() => this.saveRecord(h), "moving a receipt's record to an entry of its own")
        }
        this.migrating(() => store.saveClients!("[]"), "emptying the receipts' one entry")
      }
      for (const [h, r] of this.clients) {
        // (an ended one: by its deadline, in the store's index or here; one an earlier Shem version ended has none, and
        // is not migrated: Shem had no release before ticket 32)
        if (r.outcome !== undefined && r.until !== undefined) { if (store.receipts) this.clients.delete(h); else this.deadlines.push(r.until, h) }
        // a submitted invocation whose invoke had not reached its actor: sent again (delivered once its type is hosted)
        if (r.invoke && !r.outcome) { this.queue.push([r.invoke.to, r.invoke.wire]); this.resumedWork++; this.kept.requests++ }
      }
      this.sweepReceipts()
    }
    // timers a previous process left (with a store, timers are durable): the one entry of a store from before (or one
    // that cannot list its ids), then each entry of its own
    const legacyTimers = store?.load(TIMERS)
    // (a store from before: its timers each moved to an entry of their own, then the one entry emptied)
    const migrate = this.perKey && legacyTimers !== undefined && legacyTimers !== "[]"
    if (legacyTimers) for (const t of JSON.parse(legacyTimers) as Array<Timer>) { if (migrate) this.migrating(() => store!.save(TIMER + t.id, JSON.stringify(t)), "moving a timer to an entry of its own"); this.arm(t) }
    if (migrate) this.migrating(() => store!.save(TIMERS, "[]"), "emptying the timers' one entry")
    for (const k of ids) if (k.startsWith(TIMER)) { const s = store!.load(k); if (s) this.arm(JSON.parse(s) as Timer) }
    // (what of it is due now, which runs as the system starts: `shem inspect` says so, ticket 66)
    const now = Date.now()
    for (const t of this.timers.values()) { if (t.at <= now) this.resumedWork++; if (t.wire.t === "call") this.kept.functionCalls++; else this.kept.timers++ }
    // triggered requests a previous process sent and its receivers had not applied: sent again (at least once)
    const legacyTriggered = store?.load(TRIGGERED)
    const migrateTriggered = this.perKey && legacyTriggered !== undefined && legacyTriggered !== "[]"
    const resend = (id: string, to: Address, wire: Wire) => {
      this.triggered.set(id, [to, wire]); this.queue.push([to, wire, id]); this.resumedWork++
      if (wire.t === "call") this.kept.functionCalls++; else this.kept.triggers++
    }
    // (each `[to, wire, sender?, turn?]`: one made by a turn its sender's snapshot does not hold is dropped, as below;
    // the one entry of a store that cannot list its ids names them too, adversarial pass 110)
    let stale = false
    if (legacyTriggered) for (const [id, [to, wire, sender, turn]] of JSON.parse(legacyTriggered) as Array<[string, [Address, Wire, string?, number?]]>) {
      if (sender !== undefined && turn !== undefined) {
        const saved = store!.load(sender)
        if (saved === undefined || turn > (JSON.parse(saved) as Saved).turn) { stale = true; continue }
      }
      if (migrateTriggered) this.migrating(() => store!.save(TRIGGERED_PREFIX + id, JSON.stringify([to, wire])), "moving a triggered request to an entry of its own")
      resend(id, to, wire)
    }
    if (migrateTriggered) this.migrating(() => store!.save(TRIGGERED, "[]"), "emptying the triggered requests' one entry")
    else if (stale) this.drop(TRIGGERED)
    for (const k of ids) if (k.startsWith(TRIGGERED_PREFIX)) {
      const s = store!.load(k)
      if (!s) continue
      // (`[to, wire, sender, turn]`; an entry of passes 104 to 108 has a sequence number after the wire)
      const [to, wire, ...rest] = JSON.parse(s) as [Address, Wire, ...Array<string | number>]
      const [sender, turn] = (typeof rest[0] === "number" ? rest.slice(1) : rest) as [string?, number?]
      // one made by a turn its sender's snapshot does not hold is dropped: that turn runs again (its input is re-sent)
      // and makes it again, so it is not applied twice (adversarial pass 107)
      if (sender !== undefined && turn !== undefined) {
        const saved = store!.load(sender)
        if (saved === undefined || turn > (JSON.parse(saved) as Saved).turn) { this.drop(k); continue }
      }
      resend(k.slice(TRIGGERED_PREFIX.length), to, wire)
    }
  }
  // ---- the output gate
  // A store's writes are Effects, each run at once. One that completes synchronously (the memory and SQLite stores'
  // always do) is used as it returns, inline. One that suspends (a store waiting for another process's write lock)
  // closes the gate until it completes: nothing more is delivered (`run`), callers are told nothing (`notify`), and
  // every store write, turn and entry point waits behind it (`whenOpen`), in order; a turn's sends and the steps after
  // its delivery wait in its continuation. So one write is in flight at a time, in the order a synchronous store would
  // have made them, and nothing that depends on a write leaves before the write has completed: refused, it is refused
  // as a synchronous refusal is, with nothing of it out.
  /** A store write in flight that did not complete synchronously. */
  private pending = false
  /** What waits for the gate to open, in order. */
  private readonly behindGate: Array<() => void> = []
  /** Whether the gate is closed (a write in flight, or what waited for one still to run). */
  private get gateClosed(): boolean { return this.pending || this.behindGate.length > 0 }
  /** Run `f` now if the gate is open, else once it opens, after what waits already. */
  private whenOpen(f: () => void): void { if (this.gateClosed) this.behindGate.push(f); else f() }
  /** Make a store write (the gate open): `then` once it has completed, with whether it was made and, if not, why. */
  private attempt(make: () => Effect.Effect<void, unknown>, then: (ok: boolean, error?: unknown) => void): void {
    let fiber: Fiber.Fiber<void, unknown>
    try {
      const write = make()
      // (a store written as before stores' writes were Effects, its write made and returning nothing: said, not taken
      // for success)
      if (!Effect.isEffect(write)) throw new Error("the store's write did not return an Effect (Store: save, remove and saveClients return Effects)")
      fiber = Effect.runFork(write)
    } catch (e) { return then(false, e) }
    const exit = fiber.pollUnsafe()
    if (exit !== undefined) return EffectExit.isSuccess(exit) ? then(true) : then(false, Cause.squash(exit.cause))
    this.pending = true
    fiber.addObserver((exit) => {
      this.pending = false
      try { if (EffectExit.isSuccess(exit)) then(true); else then(false, Cause.squash(exit.cause)) }
      catch (e) { this.defect(`after a store write: ${e instanceof Error ? e.stack ?? e.message : String(e)}`) }
      this.reopen()
    })
  }
  /** The write in flight has completed: what waited for it runs, in order, until one closes the gate again; then the
   *  queue is delivered and callers told. */
  private reopen(): void {
    while (!this.pending && this.behindGate.length > 0) {
      const f = this.behindGate.shift()!
      try { f() } catch (e) { this.defect(`after a store write: ${e instanceof Error ? e.stack ?? e.message : String(e)}`) }
    }
    if (!this.gateClosed) { this.run(); this.notify() }
  }
  /** Make a store write, behind the gate: `then` once it has completed. */
  private write(make: () => Effect.Effect<void, unknown>, then: (ok: boolean, error?: unknown) => void): void {
    this.whenOpen(() => { this.attempt(make, then) })
  }
  /** Make a store write that no caller waits on (`then` once it is made): refused, at once or later, it is a defect and
   *  `then` never runs, the same whenever it is refused. (Refused at once it threw, refused later it was a defect: one
   *  write, two outcomes, by when the store answered.) */
  private writeOrSay(make: () => Effect.Effect<void, unknown>, what: string, then: () => void): void {
    this.write(make, (ok, e) => { if (ok) then(); else this.defect(`${what} (refused by the store): ${e instanceof Error ? e.message : String(e)}`) })
  }
  /** A store from before moved to its entries of their own, as the system starts: the first such write refused, at once
   *  or later, refuses the start (`opened` dies with it, so the provider's Layer fails, whenever the store answers). */
  private migrating(make: () => Effect.Effect<void, unknown>, what: string): void {
    this.write(make, (ok, e) => { if (!ok) this.startRefused ??= { error: new Error(`${what} (refused by the store): ${e instanceof Error ? e.message : String(e)}`, { cause: e }) } })
  }
  private startRefused: { readonly error: unknown } | undefined
  /** Once what the system wrote as it started has completed (the gate first opens): dies if the store refused it. */
  readonly opened: Effect.Effect<void> = Effect.callback<void>((resume) => {
    this.whenOpen(() => { resume(this.startRefused === undefined ? Effect.void : Effect.die(this.startRefused.error)) })
  })
  /** Timers and triggered requests are kept one entry each (the store can list its ids, so a restart finds them). */
  private get perKey(): boolean { return this.store?.ids !== undefined }
  /** The actors a store that cannot list its ids holds (from its `~actor/` entries), and the next entry's number. */
  private readonly indexed = new Set<string>()
  private nextIndex = 0
  /** Name an actor in the store's index, once (a store that cannot list its ids), before anything of it is stored: a
   *  write the store refuses fails, refusing what would have stored the actor. */
  private index(k: string): Effect.Effect<void, unknown> {
    return Effect.suspend(() => {
      if (this.stopped || !this.store || this.perKey || this.indexed.has(k)) return Effect.void
      return Effect.tap(this.store.save(ACTOR_INDEX + this.nextIndex, k), () => Effect.sync(() => { this.nextIndex++; this.indexed.add(k) }))
    })
  }
  /** Remove an entry of the store (or save it empty, for a store that cannot remove); for `~timers` and `~triggered`,
   *  the one entry of a store that cannot list its ids, rewrite it as memory holds it. */
  private drop(key: string): void {
    if (this.stopped || !this.store) return
    const store = this.store
    // (a removal the store refuses, busy or full, is retried later: thrown here, from a timer's callback, it was an
    // uncaught exception that ended the process, adversarial pass 107; left in the store meanwhile, a restart applies
    // its entry again, at least once, as a crash would)
    // (so is a refused rewrite of the one entry: only logged, a cancelled, fired or applied entry stayed in the store
    // for good, and a restart armed or sent it again, adversarial pass 110)
    this.write(() => key === TIMERS ? this.saveTimers() : key === TRIGGERED ? this.saveTriggered() : store.remove ? store.remove(key) : store.save(key, ""), (ok, e) => {
      if (ok) return
      if (!this.dropsLater.has(key)) this.defect(`removing ${key} from the store (retried later): ${e instanceof Error ? e.message : String(e)}`)
      this.dropsLater.add(key)
      if (this.dropRetry === undefined) {
        this.dropRetry = setTimeout(() => {
          this.dropRetry = undefined
          const keys = [...this.dropsLater]
          this.dropsLater.clear()
          for (const k of keys) this.drop(k)
        }, 100)
        ;(this.dropRetry as { unref?: () => void }).unref?.()
      }
    })
  }
  /** Removals the store refused, retried later. */
  private readonly dropsLater = new Set<string>()
  private dropRetry: ReturnType<typeof setTimeout> | undefined

    /** Pending timers (scheduled wires), saved in the store when there is one. */
  private readonly timers = new Map<string, Timer>()
  private schedule(to: Address, wire: Wire, at: number, done?: (ok: boolean, error?: unknown) => void, id: string = fresh()): void {
    const t: Timer = { id, at, to, wire, made: Date.now() }
    // saved, then armed: a save the store refuses throws before the timer is armed (armed first, a schedule its caller
    // heard refused fired anyway, adversarial pass 107); inside a turn, saved with it and armed once it is
    const held = this.holding
    const write = () => Effect.suspend(() => {
      if (this.stopped || !this.store) return Effect.void
      if (this.perKey) return Effect.tap(this.store.save(TIMER + t.id, JSON.stringify(t)), () => Effect.sync(() => { held?.undo.push(TIMER + t.id) }))
      // (with the turn's timers written before it, not yet armed: written as the armed ones and this one, each write
      // of a turn setting two left out the one before, and a restart lost it, adversarial pass 110)
      if (held) held.timers.push(t)
      return Effect.tap(this.store.save(TIMERS, JSON.stringify([...this.firing.values(), ...this.timers.values(), ...(held ? held.timers : [t])])),
        // (a turn refused after this write: the one entry written again without it, or a restart armed the timer of a
        // turn never applied, pass 109)
        () => Effect.sync(() => { held?.undoFns.push(() => { this.drop(TIMERS) }) }))
    })
    if (held) { held.writes.push(write); held.sends.push(() => { this.arm(t) }) }
    // (outside a turn: `done`, a caller waiting on the schedule, hears the refusal, at once or once it comes)
    else if (done === undefined) this.writeOrSay(write, "saving a timer", () => { this.arm(t) })
    else this.write(write, (ok, e) => { if (!ok) return done(false, e); this.arm(t); done(true) })
  }
  private arm(t: Timer): void {
    if (this.timers.has(t.id)) return   // (one a migration interrupted by a crash kept in both forms)
    this.timers.set(t.id, t)
    this.wait(t)
  }
  /** Wait for `t`, in steps no longer than a timer can be (about 24.8
   *  days), so a far-off time is not taken as now. */
  private wait(t: Timer): void {
    const left = t.at - Date.now()
    const handle = setTimeout(() => {
      this.handles.delete(t.id)
      if (!this.timers.has(t.id)) return
      // (not yet due by the clock its time is on, waited for again: Node's timers count on their own clock, which
      // may end a wait a millisecond before `Date.now()` reaches its time, and a fractional time is reached only at
      // the next whole millisecond: a timer ended early, the properties found, timers.ts (b) and (c))
      if (Date.now() < t.at) return this.wait(t)
      // (with every timer due no later, in the order set in this process: two of one time end in the order they were
      // set, whichever wait the clock let end first, as on TestRuntime, adversarial pass 52)
      const due = [...this.timers.values()].filter((x) => x.at <= t.at).sort((a, b) => a.at - b.at)
      // (each stays in the store, as firing, until its wire has been applied and its receiver saved: a crash in
      // between fires it again after the restart, adversarial pass 103; a sleep's end its actor already heard is
      // ignored, and a call triggered at a time is at least once, with its key, as every re-sent request is)
      for (const x of due) {
        this.timers.delete(x.id)
        this.firing.set(x.id, x)
        const h = this.handles.get(x.id)
        if (h !== undefined) { clearTimeout(h); this.handles.delete(x.id) }
        this.queue.push([x.to, x.wire, x.id])
      }
      this.run()
    }, Math.min(Math.max(0, left), MAX_WAIT))
    this.handles.set(t.id, handle)
  }
  private readonly handles = new Map<string, ReturnType<typeof setTimeout>>()
  /** Stop this system's timers in memory (the store keeps them). */
  /** Stop this system: its timers in memory (the store keeps them), its running function calls,
   *  and every delivery and store write from now on (a provider that went must not overwrite
   *  the store a new one is using). */
  stop(): Promise<void> | undefined {
    this.stopped = true
    for (const h of this.handles.values()) clearTimeout(h); this.handles.clear(); this.timers.clear(); this.firing.clear(); this.triggered.clear()
    if (this.dropRetry !== undefined) { clearTimeout(this.dropRetry); this.dropRetry = undefined }
    if (this.clientsRetry !== undefined) { clearTimeout(this.clientsRetry); this.clientsRetry = undefined }
    if (this.sweep !== undefined) { clearTimeout(this.sweep.timer); this.sweep = undefined }
    if (this.idleSweep !== undefined) { clearTimeout(this.idleSweep.timer); this.idleSweep = undefined }
    this.blocked.clear()
    this.blockedPause.clear()
    for (const t of this.refusedCalls.values()) if (t !== "told") clearTimeout(t)
    this.refusedCalls.clear()
    this.roomWaits.clear()
    this.unread.clear()
    this.parkedCalls.length = 0
    // (each running call interrupted, and waited for: the stop is over once every one has ended, its uninterruptible part
    // included, each reported at each mid-call bound until then, never freed on the assumption that it ended; ticket 425)
    const ends = [...this.functionPorts].map(([handle, port]) => new Promise<void>((resolve) => {
      const report = this.unended(port.name ?? "?", handle, "the provider's stop")
      port.interrupt(() => { report(); resolve() })
    }))
    this.functionPorts.clear()
    // (a run one per key cut by the stop is no end: nothing of it is recorded, and its callers here hear interruption)
    for (const r of this.fnRuns.values()) for (const w of r.waiting ?? []) if (w.timer !== undefined) clearTimeout(w.timer)
    this.fnRuns.clear(); this.fnRunOf.clear()
    const callers = [...this.fnCallers.values()]
    this.fnCallers.clear()
    for (const c of callers) c.events.end({ _tag: "Interrupt" })
    this.queue.length = 0
    // its running calls are interrupted (their answers would never come)
    const open = [...this.listeners.values()]
    this.listeners.clear()
    for (const l of open) l.end({ _tag: "Interrupt" })
    // (nothing running: the stop is over now, in the same step, so a Layer built and released with Effect.runSync, as
    // Cloudflare's startup check builds the functions' Layer, still runs synchronously; ticket 425's review)
    return ends.length === 0 ? undefined : Promise.all(ends).then(() => undefined)
  }
  private stopped = false
  /** Without a store: what is kept of each actor let go idle (ticket 33), its snapshot as a store would hold it, until
   *  its next message restores it. */
  private readonly suspended = new Map<string, string>()
  /** An actor's snapshot as kept: the store's, or, without one, what was kept of it as it was let go idle. */
  private savedOf(k: string): string | undefined { return this.store !== undefined ? this.store.load(k) : this.suspended.get(k) }
  /** When each actor in memory last had a message delivered (ms), and the sweep that lets go of idle ones, armed for the
   *  earliest that may be (ticket 33). */
  private readonly lastActive = new Map<string, number>()
  private idleSweep: { readonly at: number; readonly timer: ReturnType<typeof setTimeout> } | undefined
  /** Actors let go idle so far (tests). */
  readonly letGo = { count: 0 }
  /** A message delivered to actor `k`: it is active now, and the idle sweep is armed for it. */
  private active(k: string): void {
    const now = Date.now()
    this.lastActive.set(k, now)
    this.armIdle(now + this.idleTime)
  }
  private armIdle(at: number): void {
    if (this.stopped || (this.idleSweep !== undefined && this.idleSweep.at <= at)) return
    if (this.idleSweep !== undefined) clearTimeout(this.idleSweep.timer)
    const timer = setTimeout(() => { this.idleSweep = undefined; this.sweepIdle() }, Math.min(Math.max(0, at - Date.now()), MAX_WAIT))
    ;(timer as { unref?: () => void }).unref?.()
    this.idleSweep = { at, timer }
  }
  /**
   * Each actor in memory with no message for `idleTime` and no open work let go (ticket 33): its host goes, with what
   * the system kept for it (`forget`); its snapshot stays where it is kept, the store's (saved with its last turn), or,
   * without a store, kept here; its next message restores it (`hostOrThrow`). An actor is held while it has open work:
   * an invocation it serves or a request it waits on (but a sleep, whose timer the system keeps, and which wakes it); a
   * message for it queued, being delivered, held behind a refused one or waiting for room; or elements it numbered for
   * a caller or callee not yet held there. Nothing is let go while a write is in flight (the gate) or a drain runs; the
   * sweep comes back for the rest.
   */
  private sweepIdle(): void {
    if (this.stopped) return
    const now = Date.now()
    if (this.draining || this.gateClosed) { this.armIdle(now + Math.max(1, Math.min(this.idleTime, 1_000))); return }
    const queued = new Set<string>()
    for (const [to] of this.queue) if (to.kind === "actor") queued.add(keyOf({ actor: to.actor, key: respelled(this.impls.get(to.actor)?.definition, to.key) }))
    // (what the system keeps for an actor's invocations and requests is trimmed as its turns are saved, `saving`, and
    // an idle one serves and waits on nothing: elements still to be sent a submitted invocation's record hold it)
    const holding = (k: string): boolean => [...this.toClients.values()].some((e) => e.callee === k && e.wires.length > 0)
      || [...this.roomWaits.keys()].some((rk) => rk.startsWith(`${k}\u0000`)) || this.blocked.has(k)
    let next = Infinity
    for (const [k, h] of [...this.hosts]) {
      const at = (this.lastActive.get(k) ?? now) + this.idleTime
      if (at > now) { next = Math.min(next, at); continue }
      if (!h.idle() || queued.has(k) || this.delivering?.[0].kind === "actor" && keyOf(this.delivering[0]) === k || holding(k)) { next = Math.min(next, now + this.idleTime); continue }
      if (this.store === undefined) this.suspended.set(k, JSON.stringify(h.snapshot()))
      this.forget(k)
      this.lastActive.delete(k)
      this.letGo.count++
    }
    if (next !== Infinity) this.armIdle(next)
  }
  /** Timers fired whose wires have not been applied yet (still saved with the pending ones). */
  private readonly firing = new Map<string, Timer>()
  /** Triggered requests sent and not yet applied, saved in the store when there is one. */
  private readonly triggered = new Map<string, readonly [Address, Wire, string?, number?]>()
  private saveTriggered(): Effect.Effect<void, unknown> { return Effect.suspend(() => !this.stopped && this.store ? this.store.save(TRIGGERED, JSON.stringify([...this.triggered])) : Effect.void) }
  private saveTimers(): Effect.Effect<void, unknown> { return Effect.suspend(() => !this.stopped && this.store ? this.store.save(TIMERS, JSON.stringify([...this.firing.values(), ...this.timers.values()])) : Effect.void) }
  /** Invoke a method at a time, durably (fire and forget). */
  // (`done` once the timer is saved and armed, or refused: a refusal reaches the caller before anything is armed,
  // adversarial pass 107)
  // (its timer's id, `t-...` and unguessable, answered: the reference `triggerAt` returns, which `cancelTimer` takes,
  // ticket 71)
  // (`keyed`: its key the one its caller gave, so the invocation it fires is kept by (method, key) as a call is, and one
  // with the key whose record is kept runs nothing: ticket 141, decision 714)
  invokeAt(d: ActorDefinitionBase<any, any, any>, id: ActorId<string>, method: string, argument: unknown, at: number, key: string = fresh(), done: (ok: boolean, error?: unknown) => void = (ok, e) => { if (!ok) throw e }, timer: string = freshTimerId(), keyed = false): string {
    const m = methodOf(d, method)
    this.schedule({ kind: "actor", actor: id.actor, key: id.key }, { t: "invoke", handle: `t-${fresh()}`, method, argument: encode(m.schemas.argument, argument), key, replyTo: { kind: "void" }, ...(keyed ? { scope: "" } : {}) }, at, done, timer)
    return timer
  }
  /**
   * Drop a timed trigger that has not fired (ticket 71): one this system keeps armed, to `target`, is taken out of memory
   * and then out of the store, and answered `cancelled: true` once the store has the removal (a restart never arms it
   * again); one fired (its wire on its way, or applied), cancelled before, never made, or to another target answers
   * `cancelled: false`. Firing takes a timer out of the armed ones in the same callback that queues its wire, and this
   * runs in one callback too, so exactly one of them has it. A removal the store refuses arms it again and fails.
   */
  cancelTimer(target: TimerTarget, id: string, done: (c: TimerCancelled) => void, fail: (e: unknown) => void): void {
    if (this.stopped) { done(TIMER_NOT_PENDING); return }
    this.whenOpen(() => {
      const t = this.timers.get(id)
      const mine = t !== undefined && t.wire.t !== "end" && (t.wire as { replyTo?: { kind: string } }).replyTo?.kind === "void" && ("fn" in target
        ? t.to.kind === "function" && t.to.name === target.fn && t.wire.t === "call"
        : t.to.kind === "actor" && t.to.actor === target.actor && t.to.key === this.respell(target.actor, target.key) && t.wire.t === "invoke" && t.wire.method === target.method)
      if (!mine) return done(TIMER_NOT_PENDING)
      this.timers.delete(id)
      const h = this.handles.get(id)
      if (h !== undefined) { clearTimeout(h); this.handles.delete(id) }
      const store = this.store
      if (this.stopped || !store) return done(TIMER_CANCELLED)
      this.write(() => this.perKey ? (store.remove ? store.remove(TIMER + id) : store.save(TIMER + id, "")) : this.saveTimers(), (ok, e) => {
        if (ok) return done(TIMER_CANCELLED)
        this.arm(t)
        fail(e)
      })
    })
  }
  /** A key respelled through its type's definition, as every delivery respells it (the key as hosted here). */
  private respell(actor: string, key: string): string {
    const impl = this.impls.get(actor)
    if (impl === undefined) return key
    try { return respelled(impl.definition, key) } catch { return key }
  }

  /** Call a function at a time, durably (fire and forget, from Effect code; `argument` its JSON): a timer whose wire is
   *  the call, kept in the store until the call has ended, so a restart before then runs it (ticket 1: it ran in the
   *  caller's process, and a restart before its time lost it). */
  // (`keyed`: the key is the one its caller gave: the call is one per key in its function's table, decision 815)
  callAt(name: string, argument: unknown, at: number, key: string, handle: string = `ft-${fresh()}`, done: (ok: boolean, error?: unknown) => void = (ok, e) => { if (!ok) throw e }, timer: string = freshTimerId(), keyed = false): string {
    if (this.stopped) { this.defect(`a triggerAt of ${name} after its provider stopped (its Layer's scope closed): keep the provider's Layer for as long as its clients are used`); done(true); return timer }
    this.schedule({ kind: "function", name }, { t: "call", handle, name, argument, key, replyTo: { kind: "void" }, ...(keyed ? { scope: "" } : {}) }, at, done, timer)
    return timer
  }

  private readonly transport: Transport = {
    // a created actor's init is recorded in the store at once, inside its creator's turn, so it is
    // there before the creator's snapshot holding the new id is (a crash between loses nothing);
    // the actor itself starts from the queue, as every delivery does
    // (inside a turn, `holding`: its store writes made just before its snapshot is saved, its sends once it is; a store
    // that refuses one of them refuses the turn, adversarial pass 107)
    send: (to, wire) => {
      if (this.stopped) return
      if (wire.t === "call" || wire.t === "invoke") this.requestsSent.set(wire.handle, (this.requestsSent.get(wire.handle) ?? 0) + 1)
      const held = this.holding
      const later = (write: (() => Effect.Effect<void, unknown>) | undefined, enqueue: () => void) => {
        if (held) { if (write) held.writes.push(write); held.sends.push(enqueue); return }
        // (outside a turn: written, then sent; a caller waiting on it (`sending`, set by `fire`) hears how it went)
        const told = this.sending
        this.sending = undefined
        if (write === undefined) { enqueue(); told?.(true); return }
        if (told) this.write(write, (ok, e) => { if (!ok) return told(false, e); enqueue(); told(true) })
        else this.writeOrSay(write, `sending ${wire.t}`, enqueue)
      }
      // an element a turn sends on a stream between actors, its input to a request it made or its output to an actor
      // calling it: counted for the turn, whose receiver must have room for all it sends (`deliver`), and on the stream
      // once the turn is saved, until its receiver applies it (`counted`, `bounds.ts`)
      const bounded = held !== undefined && wire.t === "element" && (wire.toCaller ? to.kind === "actor" : to.kind === "actor" || to.kind === "function")
        ? streamKey(wire.toCaller ? "out" : "in", wire.handle) : undefined
      const size = bounded === undefined ? 0 : sizeOf((wire as { value?: unknown }).value)
      if (bounded !== undefined) {
        const room = held!.room ??= new Map()
        const r = room.get(bounded) ?? { count: 0, chars: 0 }
        r.count++; r.chars += size
        room.set(bounded, r)
      }
      const push = (w: Wire) => { this.queue.push([to, bounded === undefined ? w : this.counted(w, bounded, size, to)]) }
      // an element to an actor's request: numbered, and kept by its sender until the caller's snapshot holds it, so a
      // request re-sent after a restart replays it (adversarial pass 107: one sent before the caller saved was lost)
      // (only with a store: without one there is no restart nor refused turn to replay after, and `save`, which trims
      // them, writes nothing, so every element a stream between actors yielded stayed in memory until its end, pass 114)
      if (wire.t === "element" && wire.toCaller && to.kind === "actor" && this.store) {
        const e = this.emitted.get(wire.handle) ?? { callee: this.current ?? "", base: 0, wires: [] }
        const numbered = { ...wire, n: e.base + e.wires.length } as Wire
        e.wires.push(numbered)
        this.emitted.set(wire.handle, e)
        return later(undefined, () => { push(numbered) })
      }
      if (wire.t === "end" && wire.toCaller && to.kind === "actor") this.emitted.delete(wire.handle)
      // an element or the end to a submitted invocation: numbered, and kept by its sender (in its snapshot) until the
      // client record holding it is saved; a restored sender sends them again, and the record drops what it has (a
      // refused save of the record was only logged, and the process ending before the next save lost them: the receipt
      // missed the element, or waited for ever for the end, adversarial pass 112)
      if ((wire.t === "element" || wire.t === "end") && wire.toCaller && to.kind === "client" && this.clients.get(to.id)?.durable === true && this.store && this.current !== undefined) {
        const e = this.toClients.get(wire.handle) ?? { callee: this.current, base: 0, wires: [] }
        const numbered = wire.t === "element" ? { ...wire, n: e.base + e.wires.filter((w) => w.t === "element").length } as Wire : wire
        e.wires.push(numbered)
        this.toClients.set(wire.handle, e)
        return later(undefined, () => { push(numbered) })
      }
      // an element an actor sends its request (`send`): numbered, and kept by its sender until the callee's snapshot
      // holds it (a function's, until the request ends: re-sent, it runs again from the start), so a request re-sent
      // after a restart is followed by them again (adversarial pass 111: one sent by a turn saved just before the
      // process ended was lost, and the callee waited for it for ever)
      if (wire.t === "element" && !wire.toCaller && (to.kind === "actor" || to.kind === "function") && this.store && this.current !== undefined) {
        const e = this.sent.get(wire.handle) ?? { caller: this.current, fn: to.kind === "function", base: 0, wires: [] }
        const numbered = { ...wire, n: e.base + e.wires.length } as Wire
        e.wires.push(numbered)
        this.sent.set(wire.handle, e)
        return later(undefined, () => { push(numbered) })
      }
      // an element to a call from Effect code that streams: counted for the turn (whose caller must have room for all it
      // answers, `deliver`), and held by its caller, unread, once the turn is saved (`bounds.ts`)
      if (wire.t === "element" && wire.toCaller && to.kind === "client" && this.unread.has(to.id)) {
        const size = sizeOf(wire.value)
        if (held) {
          const room = held.room ??= new Map()
          const r = room.get(to.id) ?? { count: 0, chars: 0 }
          r.count++; r.chars += size
          room.set(to.id, r)
        }
        return later(undefined, () => {
          const u = this.unread.get(to.id)
          if (u !== undefined) { u.sizes.push(size); u.chars += size }
          this.queue.push([to, wire])
        })
      }
      // (a request its caller ends itself: its element count goes once the turn is saved; kept, every request a
      // long-running provider ever made stayed in memory, adversarial pass 108)
      if (wire.t === "end" && !wire.toCaller) { const hd = wire.handle; later(undefined, () => { this.got.delete(hd) }) }
      // a created actor's init is recorded in the store inside its creator's turn, before its snapshot
      if (wire.t === "init" && to.kind === "actor") {
        const ak = keyOf({ actor: to.actor, key: to.key } as ActorId<string>)
        const k = INIT + ak
        return later(() => Effect.suspend(() => {
          if (this.stopped || !this.store) return Effect.void
          const store = this.store
          return Effect.andThen(this.index(ak), Effect.tap(Effect.suspend(() => store.save(k, JSON.stringify({ argument: wire.argument }))), () => Effect.sync(() => { held?.undo.push(k) })))
        }), () => { this.queue.push([to, wire]) })
      }
      // a triggered request (no caller waits on it, so no recovery re-sends it) is kept in the store, inside its
      // sender's turn, until its actor has applied it: a crash between the sender's snapshot and the receiver's lost
      // it (adversarial pass 103); a restart sends it again (at least once, with its key and handle); the entry names
      // its sender and the turn that made it, so a restart drops one whose turn was never saved (adversarial pass 107)
      // (so is an interruption of a request to an actor, the end its caller sends: its caller no longer holds the
      // request, so nothing else sends it again, and a crash between the caller's snapshot and the send left the callee
      // serving it for ever, adversarial pass 110; sent again, an end of an invocation the callee no longer serves is
      // ignored)
      // (and a function call an actor triggers, no caller waiting on it: kept until the call has ended, so one the process
      // ended before running, or while running, runs after the restart, at least once, with its key; only queued, it was
      // lost, ticket 1)
      const keptForActor = ((wire.t === "invoke" && wire.replyTo.kind === "void") || (wire.t === "end" && !wire.toCaller)) && to.kind === "actor"
      const keptCall = wire.t === "call" && wire.replyTo.kind === "void" && to.kind === "function"
      if ((keptForActor || keptCall) && this.store) {
        const id = fresh()
        const store = this.store
        return later(() => Effect.suspend(() => {
          if (this.stopped) return Effect.void
          if (this.perKey) return Effect.tap(store.save(TRIGGERED_PREFIX + id, JSON.stringify([to, wire, ...(held?.meta ? [held.meta.sender, held.meta.turn] : [])])), () => Effect.sync(() => { held?.undo.push(TRIGGERED_PREFIX + id) }))
          // (with its sender and turn, as a per-key entry: a restart drops one whose turn was never saved; sent again, an
          // interruption of a turn never saved ended a request its caller still waits on, adversarial pass 110)
          this.triggered.set(id, held?.meta ? [to, wire, held.meta.sender, held.meta.turn] : [to, wire])
          return Effect.tap(Effect.onError(this.saveTriggered(), () => Effect.sync(() => { this.triggered.delete(id) })),
            // (a turn refused after this write: the request leaves memory and the one entry, or it stayed in both for
            // good, never sent, and a restart applied the request of a turn never applied, pass 109)
            () => Effect.sync(() => { held?.undoFns.push(() => { this.triggered.delete(id); this.drop(TRIGGERED) }) }))
        }), () => { if (!this.triggered.has(id)) this.triggered.set(id, [to, wire]); this.triggeredAt.set(id, Date.now()); this.queue.push([to, wire, id]) })
      }
      later(undefined, () => { push(wire) })
    },
    schedule: (to, wire, at) => { this.schedule(to, wire, at) },
    // (an interrupted sleep: its timer leaves memory and the store once the turn that interrupted it is saved; one
    // already firing is left to fire, its end ignored)
    cancel: (to, handle) => {
      const trigger = () => {
        for (const t of this.timers.values()) {
          if (t.wire.t !== "end" || t.wire.handle !== handle || t.to.kind !== "actor" || to.kind !== "actor" || t.to.actor !== to.actor || t.to.key !== to.key) continue
          this.timers.delete(t.id)
          const h = this.handles.get(t.id)
          if (h !== undefined) { clearTimeout(h); this.handles.delete(t.id) }
          this.drop(this.perKey ? TIMER + t.id : TIMERS)
          return
        }
      }
      if (this.holding) this.holding.sends.push(trigger); else trigger()
    },
    defect: (message) => { this.defect(message) },
    // (one time for a delivery burst: two timers of one length set in one burst fall due together, whichever
    // millisecond the clock reached between them, so they end together, as on TestRuntime; but read again after
    // anything in the burst that took real time, a function's answer, or once more than SLOW_DELIVERY has passed
    // since it was last read (many short deliveries add up), so a sleep started after it counts from then and
    // lasts its length, adversarial passes 78 and 79)
    now: () => this.burstNow ?? Date.now(),
    tableBounds: () => this.tableBounds
  }
  /** The bounds of each actor's table of calls by key (decision 780, `ShemProvider.CallTableBounds`). */
  tableBounds: TableBounds = DEFAULT_TABLE_BOUNDS
  /** The time the delivery burst running now began. */
  private burstNow: number | undefined
  /** Whoever waits on the send made now from outside a turn (`fire`): told once it is written and queued, or refused. */
  private sending: ((ok: boolean, error?: unknown) => void) | undefined

  register(impl: Impl): void {
    this.impls.set(impl.definition.name, impl)
    // what arrived for this type before it was hosted (as a resend during another type's recovery)
    const parked = this.parked.get(impl.definition.name)
    if (parked) { this.parked.delete(impl.definition.name); this.queue.push(...parked) }
    // (and what a restart re-sends: submitted invocations whose invoke had not reached its actor)
    if (this.queue.length > 0) this.run()
  }
  /** Wires for actor types not hosted yet, by type: delivered when the type is. */
  private readonly parked = new Map<string, Array<readonly [Address, Wire, string?]>>()

  /** The host of an actor (`then`, at once, or once its start's first snapshot is saved): running, restored from the
   *  store, or started (created on first use, or a created actor's init); none if there is none. */
  private host(given: ActorId<string>, then: (h: ActorHost | undefined) => void): void {
    // the key as deliveries spell it (respelled through the definition), whoever asks
    const id = { actor: given.actor, key: respelled(this.impls.get(given.actor)?.definition, given.key) } as ActorId<string>
    // an actor whose constructor (init) or restore throws is a defect: it does not exist, and callers hear interruption
    // (one whose snapshot the code now running cannot read, ticket 13: not hosted, its snapshot left as it is; each
    // caller of an invocation open in it hears `Unavailable`, and so does the caller of what is delivered, `unhosted`)
    const failed = (e: unknown) => {
      this.defect(`starting ${keyOf(id)}: ${e instanceof Error ? e.message : String(e)}`)
      if (e instanceof SnapshotUndecodable) {
        const saved = this.store?.load(keyOf(id))
        ActorHost.refuse(id, this.transport, saved === undefined ? undefined : JSON.parse(saved) as HostSnapshot, undefined, e.reason)
        this.unhosted = e.reason
      }
      then(undefined)
    }
    // (what `then` throws is its own: not taken for a failed start)
    let answered = false
    try { this.hostOrThrow(id, (h) => { answered = true; then(h) }, (e) => { answered = true; failed(e) }) }
    catch (e) { if (answered) throw e; failed(e) }
  }
  /** Actors restored once in this process (a store that cannot list its ids: their pending requests re-sent then). */
  private readonly resumed = new Set<string>()
  private hostOrThrow(id: ActorId<string>, then: (h: ActorHost | undefined) => void, fail: (e: unknown) => void): void {
    const k = keyOf(id)
    const running = this.hosts.get(k)
    if (running) return then(running)
    const impl = this.impls.get(id.actor)
    if (!impl) return then(undefined)
    const saved = this.savedOf(k)
    if (saved !== undefined) {
      // (one let go idle, without a store: restored from what was kept for it, which goes, ticket 33)
      this.suspended.delete(k)
      const snap = JSON.parse(saved) as Saved
      // (what the system keeps with an actor's snapshot: the elements it sent its callers and has not seen held, the
      // elements its own requests have had)
      for (const [hd, e] of Object.entries(snap.emitted ?? {})) this.emitted.set(hd, { callee: k, base: e.base, wires: e.wires })
      for (const [hd, n] of Object.entries(snap.got ?? {})) this.got.set(hd, n)
      for (const [hd, n] of Object.entries(snap.gotIn ?? {})) this.gotIn.set(hd, { callee: k, n })
      // (what it sent submitted invocations that their records may not hold: sent again, the records drop what they have)
      for (const [hd, e] of Object.entries(snap.toClients ?? {})) {
        if (!this.toClients.has(hd)) this.toClients.set(hd, { callee: k, base: e.base, wires: [...e.wires] })
        for (const w of e.wires) this.queue.push([{ kind: "client", id: hd }, w])
      }
      const h = ActorHost.restore(impl, id, this.transport, snap)
      this.hosts.set(k, h)
      const callees = new Map(h.pendingCalls())
      for (const [hd, e] of Object.entries(snap.sent ?? {})) this.sent.set(hd, { caller: k, fn: callees.get(hd)?.callee.kind === "function", base: e.base, wires: e.wires })
      // a sleep's timer it no longer waits on (interrupted in a turn whose snapshot was saved, the process dying before
      // the timer's entry was removed, or set in a turn whose snapshot never was): dropped, not kept until it falls
      // due (adversarial pass 108)
      for (const t of [...this.timers.values()]) if (t.wire.t === "end" && t.wire.toCaller && t.to.kind === "actor" && t.to.actor === id.actor && t.to.key === id.key && !h.waits(t.wire.handle)) this.transport.cancel!(t.to, t.wire.handle)
      // a store that cannot list its ids: an actor's pending requests are re-sent as it is first restored in this
      // process (at least once, as `resume` does; left, a function call running when the process ended was never
      // answered, and its invocation waited for ever, adversarial pass 110); `resume` restores every actor the store's
      // index names when its type is hosted (ticket 6), and an actor stored before the index, when it is first used
      if (this.store?.ids === undefined && !this.resumed.has(k)) {
        this.resumed.add(k)
        const holding = this.holding, current = this.current
        this.holding = undefined; this.current = undefined
        try { for (const [handle, o] of h.pendingCalls()) if (!this.functionPorts.has(handle)) this.resend(h, handle, o.callee) }
        finally { this.holding = holding; this.current = current }
      }
      return then(h)
    }
    let start: (() => ActorHost) | undefined
    if (id.key.startsWith("arg:")) start = () => ActorHost.start(impl, id, this.transport)
    else if (this.pendingInit.has(k)) { const a = this.pendingInit.get(k); start = () => ActorHost.start(impl, id, this.transport, a) }
    else {
      // a creation recorded before a crash, whose init never arrived
      const init = id.key.startsWith("create:") ? this.store?.load(INIT + k) : undefined
      if (init === undefined) return then(undefined)
      start = () => ActorHost.start(impl, id, this.transport, (JSON.parse(init) as { argument: unknown }).argument)
    }
    // its start is a turn: held until its first snapshot is saved, refused (it does not start) if the store refuses it
    const held = this.hold(k)
    let h: ActorHost
    try { h = start() } finally { this.holding = undefined; this.current = undefined }
    this.commit(h, held, (ok) => {
      if (!ok) { this.refused = true; return fail(new Error("the store refused its first snapshot")) }
      this.pendingInit.delete(k)
      this.hosts.set(k, h)
      then(h)
    })
  }
  /** A turn's effects, held while it runs: its store writes, made just before its snapshot is saved, and its sends,
   *  made once it is. A store that refuses any of it refuses the turn (adversarial pass 107: the caller heard success
   *  of a turn whose snapshot the store refused, the running actor kept it, and a restart lost it). */
  // (`room`: by call from Effect code, the elements the turn answers it and their characters, `bounds.ts`)
  private holding: { readonly writes: Array<() => Effect.Effect<void, unknown>>; readonly sends: Array<() => void>; readonly undo: Array<string>; readonly undoFns: Array<() => void>; readonly timers: Array<Timer>; meta?: { readonly sender: string; readonly turn: number }; room?: Map<string, { count: number; chars: number }> } | undefined
  /** The actor whose turn is running (the sender of what it sends). */
  private current: string | undefined
  /** Whether the last start was refused by the store (its delivery is refused, not taken for a missing actor). */
  private refused = false
  /** Why the last actor asked for could not be hosted, when its snapshot does not decode (ticket 13). */
  private unhosted: FreeReason | undefined
  private hold(k: string) {
    const held = { writes: [] as Array<() => Effect.Effect<void, unknown>>, sends: [] as Array<() => void>, undo: [] as Array<string>, undoFns: [] as Array<() => void>, timers: [] as Array<Timer> }
    this.holding = held
    this.current = k
    return held as NonNullable<LocalSystem["holding"]>
  }
  /** Save a turn: its writes, then its snapshot; then its sends. `then`: whether it was saved; nothing of it is kept,
   *  and nothing of it has left, if the store refused it (at once, or once its write completed: until then the gate
   *  holds everything else). */
  private commit(h: ActorHost, held: NonNullable<LocalSystem["holding"]>, then: (ok: boolean) => void): void {
    const refused = (e: unknown) => {
      const store = this.store
      // (each removal the store refuses too leaves its entry: applied at least once)
      if (store && held.undo.length > 0) this.write(() => Effect.forEach(held.undo, (k) => Effect.catchCause(Effect.suspend(() => store.remove ? store.remove(k) : store.save(k, "")), () => Effect.void), { discard: true }), () => {})
      for (const f of held.undoFns) { try { f() } catch { /* left: applied at least once */ } }
      this.forget(keyOf(h.id))
      this.defect(`the store refused a turn of ${keyOf(h.id)} (the turn is not applied): ${e instanceof Error ? e.message : String(e)}`)
      then(false)
    }
    let writes: Effect.Effect<void, unknown>
    try {
      const snap = h.snapshot()
      held.meta = { sender: keyOf(h.id), turn: snap.turn }
      writes = Effect.andThen(Effect.forEach(held.writes, (w) => Effect.suspend(w), { discard: true }), this.saving(h, snap))
    } catch (e) { return refused(e) }
    this.write(() => writes, (ok, e) => {
      if (!ok) return refused(e)
      // (without a store, an actor's times and turn are kept here, as a store keeps them with its snapshot: ticket 65)
      if (!this.store) this.stamp(keyOf(h.id), held.meta?.turn)
      for (const s of held.sends) s()
      then(true)
    })
  }
  /** An actor let go of in memory, to be reloaded from the store by its next wire: with what the system kept for it
   *  (the elements it numbered go with it: the actor, reloaded, sends them again). */
  private forget(k: string): void {
    this.hosts.delete(k)
    for (const [hd, e] of this.emitted) if (e.callee === k) this.emitted.delete(hd)
    for (const [hd, e] of this.sent) if (e.caller === k) this.sent.delete(hd)
    for (const [hd, e] of this.toClients) if (e.callee === k) this.toClients.delete(hd)
  }
  /** Deliveries tried again after waiting for room, observed already. */
  private readonly observed = new WeakSet<Delivery>()
  /** `h`'s snapshot, apart from the running actor, where a caller from Effect code of an invocation it serves holds
   *  elements unread (a turn of it may then wait for room); else none. */
  private beforeTurn(h: ActorHost): HostSnapshot | undefined {
    for (const [hd, u] of this.unread) if (u.sizes.length > 0 && h.serves(hd)) return JSON.parse(JSON.stringify(h.snapshot())) as HostSnapshot
    // (or one of the streams it sends on holds elements unapplied: its input to a request it made, its output to an
    // actor calling it)
    for (const [key, s] of this.streams) {
      const st = streamOf(key)
      if (st !== undefined && s.sizes.length > 0 && (st.dir === "in" ? h.waits(st.handle) : h.serves(st.handle))) return JSON.parse(JSON.stringify(h.snapshot())) as HostSnapshot
    }
    return undefined
  }
  /** Whether what `key` names (a caller from Effect code's handle, or a stream between actors) has room for `n` more. */
  private roomFor(key: string, n: { readonly count: number; readonly chars: number }): boolean {
    const st = streamOf(key)
    if (st === undefined) { const u = this.unread.get(key); return u === undefined || hasRoom(u.sizes.length, u.chars, n.count, n.chars) }
    const s = this.streams.get(key)
    if (s === undefined) return true
    return st.dir === "in" ? hasInputRoom(s.sizes.length, s.chars, n.count, n.chars) : hasRoom(s.sizes.length, s.chars, n.count, n.chars)
  }
  /** An element sent on a stream between actors, now queued: counted on it until its receiver applies it (`acks`). */
  private counted(wire: Wire, key: string, size: number, to: Address): Wire {
    this.streamTo.set(key, to)
    let s = this.streams.get(key)
    if (s === undefined) { s = { gen: ++this.streamGen, sizes: [], chars: 0 }; this.streams.set(key, s) }
    s.sizes.push(size); s.chars += size
    const gen = s.gen
    this.acks.set(wire, () => {
      const now = this.streams.get(key)
      if (now === undefined || now.gen !== gen || now.sizes.length === 0) return
      now.chars -= now.sizes.shift()!
      if (now.sizes.length === 0) { this.streams.delete(key); this.streamTo.delete(key) }
      this.roomChanged(key)
    })
    return wire
  }
  /** Invocation `handle` has ended (its end applied): its streams between actors bind their senders no more. */
  private streamEnded(handle: string): void {
    for (const dir of ["in", "out"] as const) { const key = streamKey(dir, handle); this.streamTo.delete(key); if (this.streams.delete(key)) this.roomChanged(key) }
  }
  /** The party of the wait-for graph that a receiver of a stream of call `handle` is: an actor's turns on the call (its
   *  room wait's key). A function run is none, nor a caller in Effect code: what each does meanwhile (a run's other
   *  fibers, whether it would take its input) Shem cannot see, so a cycle through one is not detected and waits, as a
   *  cycle of bounded pipes does (decision 800). */
  private partyOf(to: Address, handle: string): string | undefined {
    return to.kind === "actor" ? `${keyOf({ actor: to.actor, key: respelled(this.impls.get(to.actor)?.definition, to.key) })}\u0000${handle}` : undefined
  }
  /** Whom party `p` waits on, and through which stream (`via`, `streamKey`). An actor's turn parked for room (not one
   *  being tried again: that one is going) waits on each receiver of a stream between parties it lacks room on, which
   *  makes room only by applying what its turns on the call hold. */
  private waitsOn(p: string): ReadonlyArray<{ readonly next: string; readonly via: string }> {
    const w = this.roomWaits.get(p)
    if (w === undefined || w.trying !== undefined) return []
    const out: Array<{ readonly next: string; readonly via: string }> = []
    for (const [key, n] of w.need) {
      const st = streamOf(key), to = this.streamTo.get(key)
      if (st === undefined || to === undefined || this.roomFor(key, n)) continue
      const next = this.partyOf(to, st.handle)
      if (next !== undefined) out.push({ next, via: key })
    }
    return out
  }
  /** A wait-for cycle through party `start`: the parties in order, `start` first, each waiting on the next and the last
   *  on `start`; none if it is on none (Chandy, Misra and Haas, "Distributed Deadlock Detection", 1983: a process on a
   *  cycle of waits is deadlocked, p. 149). */
  private cycleFrom(start: string): ReadonlyArray<string> | undefined {
    const seen = new Set<string>([start])
    const go = (p: string, path: ReadonlyArray<string>): ReadonlyArray<string> | undefined => {
      for (const { next } of this.waitsOn(p)) {
        if (next === start) return path
        if (seen.has(next)) continue
        seen.add(next)
        const found = go(next, [...path, next])
        if (found !== undefined) return found
      }
      return undefined
    }
    return go(start, [start])
  }
  /** Party `start` began to wait: if that closed a cycle of actors' turns, the cycle is ended (`endCycle`), at once:
   *  each edge is a fact the provider sees whole. */
  private checkCycle(start: string): void {
    if (this.stopped) return
    const chain = this.cycleFrom(start)
    if (chain !== undefined) this.endCycle(start, chain)
  }
  /** A party in words, for `BackpressureCycle`'s chain. */
  private partyName(p: string): string {
    const at = this.roomWaits.get(p)?.at
    const h = p.slice(p.indexOf("\u0000") + 1)
    return at === undefined ? `actor ${p.slice(0, p.indexOf("\u0000"))} (call ${h})` : `actor ${keyOf(at)} (call ${h})`
  }
  /** End the wait that closed `chain` (its first party's, on the second): the call whose stream it waits on ends
   *  `Unavailable` (`BackpressureCycle`, naming the chain, `ran: true`) for its caller, ahead of what waits for room on it,
   *  and its callee is let go, as one whose caller went away. */
  private endCycle(start: string, chain: ReadonlyArray<string>): void {
    const names = chain.map((p) => this.partyName(p))
    const reason = { _tag: "BackpressureCycle" as const, chain: [...names, names[0]!] }
    const next = chain[1] ?? start
    const via = this.waitsOn(start).find((e) => e.next === next)?.via
    const st = via === undefined ? undefined : streamOf(via)
    const at = this.roomWaits.get(start)?.at
    if (st === undefined || at === undefined || via === undefined) return
    const handle = st.handle
    const other = this.streamTo.get(via)
    let caller: Address | undefined, callee: Address | undefined
    if (st.dir === "in") { caller = at; callee = other } else { caller = other; callee = at }
    if (caller === undefined || callee === undefined) return
    this.fork(Effect.logWarning(`shem: a wait-for cycle ended, its call ${handle} ended for its caller: ${names.join(" -> ")} -> ${names[0]}`))
    const end: Wire = { t: "end", handle, exit: unavailableExit(callee.kind === "function" ? "function" : "actor", callee.kind === "function" ? callee.name : callee.kind === "actor" ? callee.actor : "", reason, true), toCaller: true }
    this.cycleEnds.add(end)
    this.queue.push([caller, end])
    this.queue.push([callee, { t: "end", handle, toCaller: false }])
    this.run()
  }
  /** What a turn answers callers from Effect code that they have no room for (`bounds.ts`): by caller, its elements and
   *  their characters; none, if every one has room. (All of a turn's elements are held where none is.) */
  private roomNeeded(held: NonNullable<LocalSystem["holding"]>): ReadonlyMap<string, { readonly count: number; readonly chars: number }> | undefined {
    if (held.room === undefined) return undefined
    for (const [hd, r] of held.room) if (!this.roomFor(hd, r)) return held.room
    return undefined
  }
  /** What the caller of call `handle` holds changed (it read an element, or the call ended): the messages waiting for
   *  room for it that now have room for all they need are tried again. */
  private roomChanged(handle: string): void {
    let woke = false
    for (const [key, w] of this.roomWaits) {
      if (!w.need.has(handle)) continue
      let room = true
      for (const [hd, n] of w.need) if (!this.roomFor(hd, n)) { room = false; break }
      if (!room || w.trying !== undefined) continue
      this.retryNext(key, w)
      woke = true
    }
    if (woke) this.run()
  }
  /** The first message of a wait is tried again; the others wait behind it (`RoomWait.trying`). */
  private retryNext(key: string, w: RoomWait): void {
    const head = w.wires.shift()
    if (head === undefined) { this.roomWaits.delete(key); return }
    w.trying = head
    this.tryingKey.set(head, key)
    this.queue.unshift(head)
  }
  /** A message tried again was applied (or held for anything but room): the next behind it is tried. */
  private triedApplied(d: Delivery): void {
    const key = this.tryingKey.get(d)
    if (key === undefined) return
    this.tryingKey.delete(d)
    const w = this.roomWaits.get(key)
    if (w === undefined || w.trying !== d) return
    w.trying = undefined
    if (w.wires.length === 0) this.roomWaits.delete(key); else this.retryNext(key, w)
  }
  /** The caller of call `handle` read the oldest element it held (`InvocationPort.read`). */
  read(handle: string): void {
    const u = this.unread.get(handle)
    if (u === undefined || u.sizes.length === 0) return
    u.chars -= u.sizes.shift()!
    this.roomChanged(handle)
  }
  /** Call `handle` has ended: its caller holds nothing more that bounds a turn. */
  private unheld(handle: string): void {
    if (this.unread.delete(handle)) this.roomChanged(handle)
  }
  /** Save `h`'s snapshot, with what the system keeps beside it (then what it holds now leaves its senders). */
  private saving(h: ActorHost, given?: HostSnapshot): Effect.Effect<void, unknown> { return Effect.suspend(() => {
    if (this.stopped || !this.store) return Effect.void
    const store = this.store
    const snap = given ?? h.snapshot()
    const k = keyOf(h.id)
    const pending = h.pendingCalls().map(([hd]) => hd)
    const got = Object.fromEntries(pending.flatMap((hd) => { const n = this.got.get(hd); return n === undefined ? [] : [[hd, n]] }))
    // (elements of an invocation this actor no longer serves are no longer needed: its caller ended it, interrupting
    // it; kept, they stayed in the snapshot for good, adversarial pass 108)
    for (const [hd, e] of this.emitted) if (e.callee === k && !h.serves(hd)) this.emitted.delete(hd)
    // (one whose elements its caller holds is kept too, while it is served, for its count: left out, an actor reloaded,
    // after a refused turn or a restart, numbered its next element from 0 again, and the caller dropped it as one it
    // had, adversarial pass 108)
    const emitted = Object.fromEntries([...this.emitted].filter(([, e]) => e.callee === k && (e.wires.length > 0 || e.base > 0)).map(([hd, e]) => [hd, { base: e.base, wires: e.wires }]))
    // (the elements it sent requests it no longer waits on, and the counts of invocations it no longer serves, go)
    for (const [hd, e] of this.sent) if (e.caller === k && !h.waits(hd)) this.sent.delete(hd)
    for (const [hd, e] of this.gotIn) if (e.callee === k && !h.serves(hd)) this.gotIn.delete(hd)
    // (one whose elements its callee holds is kept too, while it waits on it, for its count: left out, the caller,
    // reloaded after a restart or a refused turn, numbered its next element from 0 again, and the callee dropped it as
    // one it had had, adversarial pass 113)
    const sent = Object.fromEntries([...this.sent].filter(([, e]) => e.caller === k && (e.wires.length > 0 || e.base > 0)).map(([hd, e]) => [hd, { base: e.base, wires: e.wires }]))
    const gotIn = Object.fromEntries([...this.gotIn].filter(([, e]) => e.callee === k).map(([hd, e]) => [hd, e.n]))
    // (one whose elements its record holds is kept too, while it is served, for its count: left out, an actor reloaded,
    // after a restart or a refused turn, numbered its next element from 0 again, and the record dropped it as one it had,
    // adversarial pass 113; one it no longer serves, with nothing left to send, goes)
    for (const [hd, e] of this.toClients) if (e.callee === k && e.wires.length === 0 && !h.serves(hd)) this.toClients.delete(hd)
    const toClients = Object.fromEntries([...this.toClients].filter(([, e]) => e.callee === k && (e.wires.length > 0 || e.base > 0)).map(([hd, e]) => [hd, { base: e.base, wires: e.wires }]))
    const json = JSON.stringify({ ...snap,
      ...(Object.keys(got).length > 0 ? { got } : {}), ...(Object.keys(emitted).length > 0 ? { emitted } : {}),
      ...(Object.keys(sent).length > 0 ? { sent } : {}), ...(Object.keys(gotIn).length > 0 ? { gotIn } : {}),
      ...(Object.keys(toClients).length > 0 ? { toClients } : {}) } satisfies Saved)
    return Effect.andThen(this.index(k), Effect.tap(Effect.suspend(() => store.save(k, json)), () => Effect.sync(() => { this.saved(got, gotIn) })))
  }) }
  /** A snapshot holding `got` and `gotIn` is saved: what it holds leaves the senders that kept it. */
  private saved(got: Readonly<Record<string, number>>, gotIn: Readonly<Record<string, number>>): void {
    // (the elements this actor's snapshot now holds leave their senders: a replay starts after them)
    for (const [hd, n] of Object.entries(got)) {
      const e = this.emitted.get(hd)
      if (e && n > e.base) { e.wires = e.wires.filter((w) => ((w as { n?: number }).n ?? 0) >= n); e.base = n }
    }
    // (and the elements its callers sent it that it now holds leave them; a function's stay until its request ends)
    for (const [hd, n] of Object.entries(gotIn)) {
      const e = this.sent.get(hd)
      if (e && !e.fn && n > e.base) { e.wires = e.wires.filter((w) => ((w as { n?: number }).n ?? 0) >= n); e.base = n }
    }
  }
  /** Elements sent to actors' requests, by handle: their sender, and those from `base` on (numbered `n`). */
  private readonly emitted = new Map<string, { readonly callee: string; base: number; wires: Array<Wire> }>()
  /** Elements and ends sent to submitted invocations, by handle: their sender, and those its record may not hold. */
  private readonly toClients = new Map<string, { readonly callee: string; base: number; wires: Array<Wire> }>()
  /** The next element number each of an actor's requests expects, by handle. */
  private readonly got = new Map<string, number>()
  /** Elements actors sent their requests (`send`), by handle: their sender, and those from `base` on (numbered `n`). */
  private readonly sent = new Map<string, { readonly caller: string; readonly fn: boolean; base: number; wires: Array<Wire> }>()
  /** The next element number each invocation an actor serves expects from its caller, by handle. */
  private readonly gotIn = new Map<string, { readonly callee: string; readonly n: number }>()
  /** Deliveries to an actor whose turn the store refused, held (in order) until a retry. */
  private readonly blocked = new Map<string, Array<readonly [Address, Wire, string?]>>()
  /** By actor, the pause before its refused delivery is tried again: 200 ms, doubling at each refusal in a row, at most
   *  `refusedTurnWait` (a store that keeps refusing is still tried, decision 481); gone once a turn of it is saved. */
  private readonly blockedPause = new Map<string, number>()
  /** By handle, invocations whose turn the store refused, not yet saved: the timer that tells the caller `Unavailable`
   *  at `refusedTurnWait` (`StoreRefused`, `ran: true`), or `"told"` once it has. */
  private readonly refusedCalls = new Map<string, ReturnType<typeof setTimeout> | "told">()
  private retryBlocked(k: string): void {
    const pause = this.blockedPause.get(k) ?? 200
    this.blockedPause.set(k, Math.min(pause * 2, Math.max(200, this.refusedTurnWait)))
    const t = setTimeout(() => {
      const list = this.blocked.get(k)
      this.blocked.delete(k)
      if (!list || this.stopped) return
      this.queue.unshift(...list)
      this.run()
    }, pause)
    ;(t as { unref?: () => void }).unref?.()
  }
  /** How long a caller waits on a turn the store keeps refusing before it hears `Unavailable` (ms; the provider's
   *  `RefusedTurnWait`, decision 481). */
  refusedTurnWait = Duration.toMillis(Duration.fromInputUnsafe(DEFAULT_LEASE))
  /** Records are kept by handle (`~receipt/<handle>`) where the store lists its ids and removes entries, else by slot. */
  private get byHandle(): boolean { return this.store?.ids !== undefined && this.store.remove !== undefined }
  /** Write one submitted invocation's record as memory holds it (one entry, whatever else is kept), or remove it once
   *  it is gone (by slot: its slot saved empty, and free for the next). */
  private saveRecord(handle: string): Effect.Effect<void, unknown> {
    return Effect.suspend(() => {
      const store = this.store
      if (this.stopped || !store) return Effect.void
      const r = this.clients.get(handle)
      const gone = r === undefined || !r.durable
      // (kept apart: a record no longer in memory is in the store, or deleted by the sweep there; nothing to write)
      if (store.receipts) return gone ? Effect.void : store.receipts.save(handle, JSON.stringify(r), r.until)
      if (this.byHandle) return gone ? store.remove!(RECEIPT + handle) : store.save(RECEIPT + handle, JSON.stringify(r))
      const held = this.slots.get(handle)
      if (gone) {
        if (held === undefined) return Effect.void
        return Effect.tap(store.save(RECEIPT_SLOT + held, ""), () => Effect.sync(() => {
          if (this.slots.get(handle) === held) { this.slots.delete(handle); this.freeSlots.push(held) }
        }))
      }
      // (a free slot first, so a slot never written, its write refused, is the next one used: no gap a restart's scan,
      // which stops at the first missing slot, would end at)
      const slot = held ?? (this.freeSlots.length > 0 ? this.freeSlots.pop()! : this.nextSlot++)
      this.slots.set(handle, slot)
      return Effect.tapError(store.save(RECEIPT_SLOT + slot, JSON.stringify([handle, r])), () => Effect.sync(() => {
        // (a new slot refused: free again)
        if (held === undefined && this.slots.get(handle) === slot) { this.slots.delete(handle); this.freeSlots.push(slot) }
      }))
    })
  }
  /** A store kept by slot: the slot holding each record, the free ones, and the next never used. */
  private readonly slots = new Map<string, number>()
  private readonly freeSlots: Array<number> = []
  private nextSlot = 0
  /** Save one record from a delivery: a save the store refuses is retried later (only logged, an element or an outcome
   *  it held was lost if the process ended before the next save, adversarial pass 112; until then, the invocation's
   *  invoke, kept with the stored record, is re-sent by a restart, and its callee keeps its elements). */
  private saveRecordLater(handle: string): void {
    this.recordSaves.set(handle, (this.recordSaves.get(handle) ?? 0) + 1)
    this.write(() => this.saveRecord(handle), (ok, e) => {
      const left = this.recordSaves.get(handle)! - 1
      if (left === 0) this.recordSaves.delete(handle); else this.recordSaves.set(handle, left)
      if (ok) { if (!this.recordsLater.has(handle)) { this.trimClientElements(handle); if (left === 0) this.leaveMemory(handle) } return }
      if (this.recordsLater.size === 0) this.defect(`saving a receipt's record (retried later): ${e instanceof Error ? e.message : String(e)}`)
      this.recordsLater.add(handle)
      if (this.clientsRetry !== undefined) return
      this.clientsRetry = setTimeout(() => {
        this.clientsRetry = undefined
        if (this.stopped) return
        const again = [...this.recordsLater]
        this.recordsLater.clear()
        for (const h of again) this.saveRecordLater(h)
      }, 100)
      ;(this.clientsRetry as { unref?: () => void }).unref?.()
    })
  }
  /** Records whose save the store refused, saved again later. */
  private readonly recordsLater = new Set<string>()
  /** By record, the saves of it not yet made. */
  private readonly recordSaves = new Map<string, number>()
  /** An ended record kept apart (`ReceiptStore`), its last save made: held only in the store from now on (read when
   *  attached), and the sweep armed for its deadline there. */
  private leaveMemory(handle: string): void {
    const r = this.clients.get(handle)
    if (!this.store?.receipts || r === undefined || !r.durable || r.outcome === undefined || r.until === undefined) return
    this.clients.delete(handle)
    this.armSweep(r.until)
  }
  private clientsRetry: ReturnType<typeof setTimeout> | undefined
  /** A wire for a submitted call whose outcome its record holds (replayed by a restored sender, or arriving after the
   *  end): what the sender kept for the record goes, once the record is saved (left, a restored sender's replay was
   *  dropped and its entry kept in memory and in its snapshot for good, re-sent at every restart; decision 307). */
  private settled(handle: string): void { if (!this.recordsLater.has(handle)) this.toClients.delete(handle) }
  /** What a saved record holds leaves its sender: an ended record's all, otherwise the elements it has. */
  private trimClientElements(handle: string): void {
    const e = this.toClients.get(handle)
    if (e === undefined) return
    const r = this.clients.get(handle)
    if (!r || r.outcome !== undefined) { this.toClients.delete(handle); return }
    // (what it holds without a gap: one numbered above a gap, decision 462, stays with its sender)
    const n = r.heard?.next ?? r.elements.length
    if (n > e.base) { e.wires = e.wires.filter((w) => w.t !== "element" || ((w as { n?: number }).n ?? 0) >= n); e.base = n }
  }
  /** A submitted invocation's end recorded: its deadline stamped (ticket 32), its record saved, the sweep armed. */
  private receiptEnded(handle: string, r: ClientRecord): void {
    r.until = Date.now() + (r.retention ?? this.receiptRetention)
    if (!this.store?.receipts) this.deadlines.push(r.until, handle)
    this.saveRecordLater(handle)
    this.armSweep(r.until)
  }
  /** The sweep of records past their deadline, armed for the earliest. */
  private sweep: { readonly at: number; readonly timer: ReturnType<typeof setTimeout> } | undefined
  /** The deadlines of the records held in memory (without a `ReceiptStore`), earliest first. */
  private readonly deadlines = new Deadlines()
  /** What the sweeps have read (tests: the work is the records due, not the records kept): the deadlines taken, and
   *  the records deleted. */
  readonly sweeps = { taken: 0, deleted: 0 }
  /** Arm the sweep for a deadline, unless it is armed for one no later. */
  private armSweep(at: number): void {
    if (this.stopped || (this.sweep !== undefined && this.sweep.at <= at)) return
    if (this.sweep !== undefined) clearTimeout(this.sweep.timer)
    const timer = setTimeout(() => { this.sweep = undefined; this.sweepReceipts() }, Math.min(Math.max(0, at - Date.now()), MAX_WAIT))
    ;(timer as { unref?: () => void }).unref?.()
    this.sweep = { at, timer }
  }
  /** Delete the records whose deadline has passed, taking only those (by the deadlines' order: here, or the store's
   *  index), and arm the sweep for the next deadline. A record past its deadline and not yet deleted is already
   *  found by no attach (`attach`): when it goes changes only what is stored. */
  private sweepReceipts(): void {
    if (this.stopped) return
    const now = Date.now()
    const kept = this.store?.receipts
    if (kept) {
      // (in batches, each a write of its own, other work let run between them: a restart after an outage deletes what
      // came due meanwhile without holding up calls)
      // (nothing due, by the index: no write at all, so a store opened read-only, as `shem doctor` opens one, is only read)
      const first = kept.next()
      if (first === undefined) return
      if (first > now) { this.armSweep(first); return }
      // (a deletion the store refuses, at once or later: a defect, tried again later; an attach is decided by the
      // deadline meanwhile. A write of its own, outside the gate: nothing waits on it, at once if made at once)
      const swept = (exit: EffectExit.Exit<number, unknown>) => {
        if (this.stopped) return
        if (!EffectExit.isSuccess(exit)) {
          const e = Cause.squash(exit.cause)
          this.defect(`deleting the receipts past their deadline (tried again later): ${e instanceof Error ? e.message : String(e)}`)
          this.armSweep(now + 1_000)
          return
        }
        const n = exit.value
        this.sweeps.taken += n
        this.sweeps.deleted += n
        if (n === SWEEP_BATCH) { this.armSweep(now); return }
        const next = kept.next()
        if (next !== undefined) this.armSweep(Math.max(next, now + 1))
      }
      const fiber = Effect.runFork(Effect.suspend(() => kept.removeDue(now, SWEEP_BATCH)))
      const exit = fiber.pollUnsafe()
      if (exit !== undefined) swept(exit)
      else fiber.addObserver(swept)
      return
    }
    for (let first = this.deadlines.first(); first !== undefined && first <= now; first = this.deadlines.first()) {
      const [at, h] = this.deadlines.pop()!
      this.sweeps.taken++
      const r = this.clients.get(h)
      if (r === undefined || r.until !== at) continue
      this.clients.delete(h)
      this.toClients.delete(h)
      this.recordsLater.delete(h)
      this.sweeps.deleted++
      if (this.store) this.saveRecordLater(h)
    }
    const next = this.deadlines.first()
    if (next !== undefined) this.armSweep(next)
  }
  /** Deliver queued wires until none are left. */
  run(): void {
    // (nothing while the gate is closed: delivered once it opens, `reopen`)
    if (this.draining || this.stopped || this.gateClosed) return
    this.draining = true
    this.burstNow = Date.now()
    try {
      let delivered = 0
      // (and none once the system has stopped, even one a turn saved during this drain sends: a stopped provider
      // delivers nothing more, so its store's next owner has the work)
      while (this.queue.length > 0 && !this.stopped && !this.gateClosed) {
        // a long burst yields to the event loop (and says so), rather than starving it
        if (++delivered > 100_000) { this.defect("100000 deliveries without a pause: continuing later"); setTimeout(() => this.run(), 0); break }
        const next = this.queue.shift()!
        const [to, wire, timer] = next
        // whatever goes wrong delivering one wire is a defect, never the problem of whoever started this drain
        const began = Date.now()
        this.delivering = next; this.roomParked = false
        // (what follows a delivery, once it is applied: at once, or, its turn's write suspended, once that completes)
        let done = false
        const after = (parked: boolean) => {
          if (done) return
          done = true
          this.delivering = undefined
          // (one whose sender waits on it, a function run's element: told once it is applied, or once it is held for
          // anything but room, as before; one waiting for room tells it when it is applied in the end)
          if (!this.roomParked) {
            const f = this.whenApplied.get(next)
            if (f !== undefined) { this.whenApplied.delete(next); f() }
          }
          // (a message tried again, done with but for room: the next behind it is tried)
          if (!this.roomParked) this.triedApplied(next)
          // (an element on a bounded stream, applied: its sender is told, so it may send another, `bounds.ts`)
          if (!this.roomParked && !parked) { const a = this.acks.get(wire); if (a !== undefined) { this.acks.delete(wire); a() } }
          // (a stream's end: what it held binds its sender no more)
          if (!this.roomParked && !parked && wire.t === "end") this.streamEnded(wire.handle)
          // (a fired timer, or a triggered request, leaves the store once its wire is applied, its receiver saved)
          if (timer !== undefined && !parked) this.release(timer)
          // (a delivery that took real time moves the burst's clock on: what is set after it counts from now)
          const now = Date.now()
          if (now - (this.burstNow ?? began) > SLOW_DELIVERY) this.burstNow = now
        }
        try { this.deliver(to, wire, timer, after) } catch (e) { this.defect(`delivering ${wire.t} to ${JSON.stringify(to)}: ${e instanceof Error ? e.stack ?? e.message : String(e)}`); after(false) }
        // (its turn's write in flight: the drain goes on once it has completed)
        if (!done) break
      }
    } finally { this.draining = false; this.burstNow = undefined }
    this.notify()
  }
  /** A fired timer, or a triggered request, applied: it leaves memory and the store. */
  private release(id: string): void {
    // (a store refusing the rewrite of the one entry is a defect here, never an exception out of a timer's callback)
    try {
      if (this.firing.delete(id)) this.drop(this.perKey ? TIMER + id : TIMERS)
      else if (this.triggered.delete(id)) { this.triggeredAt.delete(id); this.drop(this.perKey ? TRIGGERED_PREFIX + id : TRIGGERED) }
    } catch (e) { this.defect(`removing ${id} from the store: ${e instanceof Error ? e.message : String(e)}`) }
  }
  /** Function calls kept in the store whose function has no implementation here yet, in order: run once one is. */
  private readonly parkedCalls: Array<readonly [Address, Extract<Wire, { t: "call" }>, string]> = []
  /** An implementation of a function became known here (registered, hosted with an actor, built over the provider):
   *  the kept calls waiting for one run. */
  functionsChanged(): void {
    if (this.stopped || this.parkedCalls.length === 0) return
    const waiting = this.parkedCalls.splice(0)
    for (const p of waiting) { if (this.canCall?.(p[1]) === false) this.parkedCalls.push(p); else this.queue.push(p) }
    this.run()
  }

  /**
   * What callers hear (elements, ends), told after the drain, never inside it: a listener resumes the caller's
   * code, which may call again, submit, or stop the provider; inside the drain its requests would only be queued,
   * and a stop would drop them (a submitted invocation, its receipt already given, lost).
   */
  private readonly notices: Array<() => void> = []
  private notify(): void {
    // (and nothing while the gate is closed: what a caller hears depends on what is being written)
    while (this.notices.length > 0 && !this.draining && !this.gateClosed) {
      const n = this.notices.shift()!
      try { n() } catch (e) { this.defect(`telling a caller: ${e instanceof Error ? e.stack ?? e.message : String(e)}`) }
    }
  }
  /** Deliver one wire (`kept`: the id under which the store keeps it until applied); `then` once it is applied (at
   *  once, or once its turn's write has completed), with whether it was parked. */
  private deliver(to: Address, wire: Wire, kept: string | undefined, then: (parked: boolean) => void): void {
    if (to.kind === "actor") this.deliverToActor(to, wire, kept, then)
    else then(this.deliverElsewhere(to, wire, kept))
  }
  private deliverToActor(to: Extract<Address, { kind: "actor" }>, wire: Wire, kept: string | undefined, then: (parked: boolean) => void): void {
    // the key respelled through its definition (an id may come in an argument, spelled as its sender spelled it)
    const id = { actor: to.actor, key: respelled(this.impls.get(to.actor)?.definition, to.key) } as ActorId<string>
    if (wire.t === "init") {
      this.active(keyOf(id))
      // (a creation, observed as every other wire delivered: ticket 68)
      this.observer?.({ actor: keyOf(id), wire: "init" })
      if (!this.hosts.has(keyOf(id)) && this.savedOf(keyOf(id)) === undefined) this.pendingInit.set(keyOf(id), wire.argument)
      return this.host(id, () => then(false))
    }
    const k = keyOf(id)
    this.active(k)
    // (behind a delivery the store refused: held, in order, until it is retried)
    const blocked = this.blocked.get(k)
    if (blocked) { blocked.push([to, wire, kept]); return then(true) }
    // (behind a message of its own invocation whose turn waits for room for a caller's elements: waits too, in
    // order, `bounds.ts`; the actor's other messages go on, decision 293; an interruption from the caller does not
    // wait, as on Cloudflare: the message waiting is applied after it, to an invocation that has ended)
    const waitKey = `${k}\u0000${"handle" in wire ? wire.handle : ""}`
    const waiting0 = wire.t === "end" && (!wire.toCaller || this.cycleEnds.has(wire)) ? undefined : this.roomWaits.get(waitKey)
    // (the one tried again goes on; the others wait behind it)
    const waiting = waiting0 !== undefined && waiting0.trying !== undefined && waiting0.trying === this.delivering ? undefined : waiting0
    if (waiting) {
      const d = this.delivering ?? [to, wire, kept]
      waiting.wires.push(d); this.roomParked = true
      return then(true)
    }
    /** A delivery whose turn the store refused (at once, or late): held, with the actor's later ones behind it, and
     *  run again, the actor reloaded from what the store holds, until a run of it is saved; its caller hears that run
     *  (decision 481). A call's caller hears interruption no more: on Cluster a refused turn's message is delivered
     *  again, so an interruption there could still be applied. */
    const refuse = (): boolean => {
      this.blocked.set(k, [[to, wire, kept]]); this.retryBlocked(k)
      // (an invocation a caller waits on: past `refusedTurnWait` from its first refusal, the caller hears
      // `Unavailable`, once, and the message is still tried, so the call may yet be applied)
      if (wire.t === "invoke" && wire.replyTo.kind !== "void" && !this.refusedCalls.has(wire.handle)) {
        const since = Date.now(), replyTo = wire.replyTo, handle = wire.handle
        const t = setTimeout(() => {
          if (this.stopped || this.refusedCalls.get(handle) !== t) return
          this.refusedCalls.set(handle, "told")
          const detail = `the store refused its turn for ${Date.now() - since} ms (RefusedTurnWait ${this.refusedTurnWait} ms); it is still tried`
          this.queue.push([replyTo, { t: "end", handle, exit: unavailableExit("actor", id.actor, { _tag: "StoreRefused", detail }, true), toCaller: true }])
          this.run()
        }, this.refusedTurnWait)
        ;(t as { unref?: () => void }).unref?.()
        this.refusedCalls.set(handle, t)
      }
      return true
    }
    this.refused = false
    this.unhosted = undefined
    this.host(id, (h) => {
      // (whatever goes wrong applying it is a defect, and it is done with, as `run` does with a throw)
      try {
        if (!h && this.refused) return then(refuse())
        if (!h && !this.impls.has(id.actor)) {
          const p = this.parked.get(id.actor) ?? []
          // usually a sibling Layer hosting it in a moment (a restart resuming one type before
          // another); worth a warning only if it is still not hosted a second later
          if (p.length === 0) {
            const t = setTimeout(() => { if (!this.impls.has(id.actor)) this.fork(Effect.logWarning(`actor type ${id.actor} is not hosted (ShemProvider.host): wires for it are held until it is`)) }, 1000)
            ;(t as { unref?: () => void }).unref?.()
          }
          p.push([to, wire, kept]); this.parked.set(id.actor, p); return then(true)
        }
        if (!h && this.unhosted !== undefined) {
          if (wire.t === "invoke" && wire.replyTo.kind !== "void") this.queue.push([wire.replyTo, { t: "end", handle: wire.handle, exit: unavailableExit("actor", id.actor, this.unhosted, false), toCaller: true }])
          else this.defect(`${keyOf(id)}: a wire (${wire.t}) dropped: it is not hosted`)
          return then(false)
        }
        if (!h) {
          this.defect(`no actor ${keyOf(id)}`)
          // its caller hears interruption rather than waiting for ever
          if (wire.t === "invoke") this.queue.push([wire.replyTo, { t: "end", handle: wire.handle, exit: { _tag: "Interrupt" }, toCaller: true }])
          return then(false)
        }
        // (once: not again when a message that waited for room is tried again)
        if (this.delivering === undefined || !this.observed.has(this.delivering)) this.observer?.({ actor: keyOf(id), wire: wire.t, ...("handle" in wire ? { handle: wire.handle } : {}), ...(wire.t === "invoke" ? { method: wire.method } : {}), ...(wire.t === "end" ? { end: endOf(wire.exit) } : {}) })
        // a request re-sent (a restart) that this actor still serves: the elements it sent and its caller's snapshot
        // does not hold are sent again (the caller drops those it has, by number)
        if (wire.t === "invoke" && h.serves(wire.handle)) for (const w of this.emitted.get(wire.handle)?.wires ?? []) this.queue.push([wire.replyTo, w])
        // an element of a stream whose end has arrived (a request this actor no longer waits on, an invocation it no
        // longer serves) is dropped here, before any count is kept, as the host would drop it (decision 307: counted, a
        // late element's number stayed in `got` for good)
        if (wire.t === "element" && (wire.toCaller ? !h.waits(wire.handle) : !h.serves(wire.handle))) return then(false)
        // an element its request already had (a replay): dropped
        // (the count before this delivery is put back if the store refuses its turn: kept, the element, retried, was
        // taken for one already had and dropped, adversarial pass 108)
        const gotBefore = wire.t === "element" || wire.t === "end" ? this.got.get(wire.handle) : undefined
        // (an element toward its caller is deduplicated by its index in its stream, by the host, which may hear one out
        // of order; the count kept, what the caller's snapshot holds, is then the host's mark below which it heard all,
        // so a sender keeps any above it: decision 462. One without its index is a sender's defect, not delivered)
        if (wire.t === "element" && wire.toCaller && wire.i === undefined) {
          this.defect(`an element toward the caller of ${wire.handle} without its index in its stream (decision 462)`)
          return then(false)
        }
        // an element its caller sent that it already had (a replay after a restart): dropped
        const gotInBefore = wire.t === "element" && !wire.toCaller ? this.gotIn.get(wire.handle) : undefined
        if (wire.t === "element" && !wire.toCaller) {
          const n = (wire as { n?: number }).n
          if (n !== undefined) {
            if (n < (gotInBefore?.n ?? 0)) return then(false)
            this.gotIn.set(wire.handle, { callee: k, n: n + 1 })
          }
        }
        // (without a store, what a turn that waits for room goes back to: taken only where a caller of this actor holds
        // elements unread, the only case a turn can wait; with one, the actor is reloaded from what it holds)
        const before = this.store ? undefined : this.beforeTurn(h)
        const held = this.hold(k)
        try { h.receive(wire) } finally { this.holding = undefined; this.current = undefined }
        if ((wire.t === "element" || wire.t === "end") && wire.toCaller) {
          if (!h.waits(wire.handle)) this.got.delete(wire.handle)
          else if (wire.t === "element") { const below = h.heardBelow(wire.handle); if (below !== undefined) this.got.set(wire.handle, below) }
        }
        const counts = () => {
          if (wire.t === "element" || wire.t === "end") { if (gotBefore === undefined) this.got.delete(wire.handle); else this.got.set(wire.handle, gotBefore) }
          if (wire.t === "element" && !wire.toCaller) { if (gotInBefore === undefined) this.gotIn.delete(wire.handle); else this.gotIn.set(wire.handle, gotInBefore) }
        }
        // a turn that would leave a caller from Effect code holding more than it may is not applied: the actor goes back
        // to what it was, and the message waits, with the later ones of its own invocation, until the caller has read
        // enough (`bounds.ts`; as on Cloudflare, `ShemActor.deliver`)
        const need = this.roomNeeded(held)
        if (need !== undefined && (this.store !== undefined || before !== undefined)) {
          counts()
          if (this.store) this.forget(k)
          else this.hosts.set(k, ActorHost.restore(this.impls.get(id.actor)!, id, this.transport, before!))
          const parked = this.delivering ?? [to, wire, kept]
          this.observed.add(parked)
          // (one tried again that still lacks room goes back first, ahead of those behind it)
          const again = this.roomWaits.get(waitKey)
          if (again !== undefined && again.trying === parked) { this.tryingKey.delete(parked); again.trying = undefined; again.need = need; again.wires.unshift(parked) }
          else this.roomWaits.set(waitKey, { need, wires: [parked], at: { kind: "actor", actor: id.actor, key: id.key } })
          this.checkCycle(waitKey)
          this.roomParked = true
          return then(true)
        }
        this.commit(h, held, (ok) => {
          if (!ok) { counts(); return then(refuse()) }
          this.blockedPause.delete(k)
          if (wire.t === "invoke") { const t = this.refusedCalls.get(wire.handle); if (t !== undefined) { if (t !== "told") clearTimeout(t); this.refusedCalls.delete(wire.handle) } }
          // a submitted invocation's invoke has reached its actor (now in the actor's snapshot): no more to re-send
          if (wire.t === "invoke" && wire.replyTo.kind === "client") {
            const r = this.clients.get(wire.replyTo.id)
            if (r?.invoke) { delete r.invoke; this.saveRecordLater(wire.replyTo.id) }
          }
          then(false)
        })
      } catch (e) { this.defect(`delivering ${wire.t} to ${JSON.stringify(to)}: ${e instanceof Error ? e.stack ?? e.message : String(e)}`); then(false) }
    })
  }
  /** Deliver one wire to a function call or a client record; true if it was parked. */
  private deliverElsewhere(to: Exclude<Address, { kind: "actor" }>, wire: Wire, kept?: string): boolean {
    switch (to.kind) {
      case "function": {
        if (wire.t === "call") {
          // a call kept in the store (a function triggered at a time, or by an actor) whose function has no
          // implementation here yet waits for one, still kept (ended at once, it was lost: a restart runs it before the
          // Layer building its implementation has; ticket 1)
          if (kept !== undefined && this.canCall?.(wire) === false) {
            if (!this.parkedCalls.some((p) => p[1].name === wire.name)) {
              const t = setTimeout(() => { if (!this.stopped && this.parkedCalls.some((p) => p[1].name === wire.name)) this.fork(Effect.logWarning(`function ${wire.name} has no implementation here (Fn.implement, ShemProvider.register): its triggered calls are held until it has`)) }, 1000)
              ;(t as { unref?: () => void }).unref?.()
            }
            this.parkedCalls.push([to, wire, kept])
            return true
          }
          // (a call one per key, decision 815: a duplicate attaches to its running call, or is answered from its
          // function's table, and does not run)
          if (wire.scope !== undefined) return this.callOncePerKey(wire, kept)
          this.execute(wire, kept, undefined)
          // (a kept call stays kept until its end, released then)
          return kept !== undefined
        } else if (wire.t === "element") {
          // (its sender told once the run takes it, `CallInput`; with no run, as a dropped one, once delivered)
          const port = this.functionPorts.get(wire.handle)
          const a = this.acks.get(wire)
          if (port !== undefined) {
            if (a !== undefined) this.acks.delete(wire)
            port.send(wire.value, a === undefined ? undefined : () => { this.notices.push(a); this.notify() })
          }
        }
        else if (wire.t === "end") {
          // (a caller of a call one per key going away: the call runs on while another caller of it is left, decision
          // 815 as 714 has it for actors)
          const fr = this.fnRunOf.get(wire.handle)
          if (fr !== undefined) { this.fnCallerLeft(fr, wire.handle); return false }
          this.cutCall(wire.handle)
        }
        return false
      }
      case "client": {
        // (an Effect caller's call of a function with a key it gave, `callOnce`)
        const fc = this.fnCallers.get(to.id)
        if (fc !== undefined) { this.toFnCaller(to.id, fc, wire); return false }
        const r = this.clients.get(to.id)
        // (a record gone, its deadline passed: what its restored sender still kept for it goes too)
        if (!r) { this.toClients.delete(to.id); return false }
        if (wire.t === "element") {
          // (one that arrives after its call's end, a re-send: nothing is heard after the end, decision 307; kept, a
          // submitted record stored it after its outcome, and every re-attach replayed it)
          if (r.outcome !== undefined) { this.settled(to.id); return false }
          // (one the record has, by its index in its stream: dropped; one without its index is a sender's defect,
          // decision 462)
          if (wire.i === undefined) { this.defect(`an element toward the caller of ${to.id} without its index in its stream (decision 462)`); return false }
          const got = arrive(r.heard, wire.i, wire.value)
          if (got === undefined) return false
          r.heard = got.state
          const ready = got.ready
          if (r.durable && ready.length === 0) this.saveRecordLater(to.id)
          if (r.durable && ready.length > 0) { r.elements.push(...ready); this.saveRecordLater(to.id) }
          // (each element the caller now has, in order, once: what a follower sees of the invocation, ticket 68)
          if (this.observer !== undefined) for (let n = 0; n < ready.length; n++) this.observer({ actor: r.actor, wire: "element", handle: to.id, toCaller: true })
          const l = this.listeners.get(to.id)
          if (l) for (const v of ready) this.notices.push(() => l.element(v))
          // (the element its held end waited for: the end follows it)
          if (r.held !== undefined && heardAll(r.heard, r.held.count)) this.ended(to.id, r, r.held.exit)
        }
        if (wire.t === "end") {
          const outcome: Exit = wire.exit ?? { _tag: "Interrupt" }
          // (a second end, replayed by its restored sender: the first is the outcome)
          if (r.outcome !== undefined) { this.settled(to.id); return false }
          if (r.held !== undefined) return false
          // (an end before elements it counts is held until they are in, decision 462)
          if (wire.count !== undefined && !heardAll(r.heard, wire.count)) { r.held = { exit: outcome, count: wire.count }; if (r.durable) this.saveRecordLater(to.id); return false }
          this.ended(to.id, r, outcome)
        }
        return false
      }
      case "void": return false
    }
    return false
  }

  // ---- functions' tables of calls by key (decision 815, ticket 118)
  /** Run a function call through its executor: its answers go to its caller (`wire.replyTo`), stamped with its run for
   *  an actor caller (ticket 27); for a call one per key (`r`), to the calls attached to it as well, its elements kept
   *  and its end recorded in its function's table before it is sent (`fnEnded`). Whether it is held (`kept`, a stored
   *  delivery released at its end). */
  private execute(wire: Extract<Wire, { t: "call" }>, kept: string | undefined, r: FnRun | undefined): boolean {
    let over = false
    // (an actor's call: its answers carry the run they are of, the call's `run`, none the first; its actor hears one
    // run only, ticket 27's rule: a call re-sent after a restart runs again from the start, and need not answer the
    // same, so, unnumbered, its caller heard two runs spliced)
    const run = runOfCaller(wire.replyTo, wire.run)
    const port = this.executor?.(wire, (answer0) => {
      const answer: Wire = run !== undefined && (answer0.t === "element" || answer0.t === "end") && answer0.toCaller ? { ...answer0, run } : answer0
      // (a function's answer comes after real time, even within a burst: the burst's clock is read again)
      if (this.draining) this.burstNow = Date.now()
      if (answer.t === "end") {
        over = true; this.functionPorts.delete(wire.handle)
        // (one per key: recorded in its function's table, and written, before its end goes to anyone, decision 815)
        if (r !== undefined) { this.fnEnded(r, answer); return undefined }
        // the call is over (one kept in the store leaves it now: kept until then, a restart while it ran ran it again)
        if (kept !== undefined) this.release(kept)
      }
      if (r !== undefined && answer.t === "element" && answer.toCaller) {
        // (kept for a later duplicate, and heard by each call attached to it)
        r.elements.push(answer.value)
        for (const a of r.attached) if (a.replyTo.kind !== "void") this.queue.push([a.replyTo, restamped(answer, a.handle, a.run)])
        if (!r.first) { this.run(); return undefined }
      }
      const d: Delivery = [wire.replyTo, answer]
      // (an element to an actor: the run waits until it is applied, so a run whose actor's turn waits for room for a
      // caller's elements waits too, as on Cloudflare, `bounds.ts`)
      const applied = answer.t === "element" && wire.replyTo.kind === "actor" ? new Promise<void>((resolve) => { this.whenApplied.set(d, resolve) }) : undefined
      this.queue.push(d); this.run()
      return applied
    })
    // (one that ended before its executor returned, failing or dying at once, is not kept: kept, its port stayed
    // in memory for good, one per such call, pass 109)
    // (and one that ended so is no missing implementation: that defect was logged for every call answered at once,
    // adversarial pass 112; the executor reports a missing one itself)
    if (!port) {
      this.defect(`no implementation for function ${wire.name}`)
      if (r !== undefined) this.fnEnded(r, { t: "end", handle: wire.handle, exit: { _tag: "Interrupt" }, toCaller: true, count: 0 })
      return false
    }
    if (!over) this.functionPorts.set(wire.handle, { send: port.send, interrupt: port.interrupt, name: wire.name })
    return kept !== undefined
  }
  /** A function's shard of its table (`fnShardOf`): as kept here, else as the store holds it (none: empty). */
  private fnShard(shard: string): CallTable {
    const held = this.fnShards.get(shard)
    if (held !== undefined) return held
    const saved = this.store?.load(FN_TABLE + shard)
    let t: CallTable = emptyTable
    if (saved !== undefined && saved !== "") {
      try { t = JSON.parse(saved) as CallTable }
      catch (e) { this.defect(`the table of calls by key ${shard} does not read (taken as empty): ${e instanceof Error ? e.message : String(e)}`) }
    }
    this.fnShards.set(shard, t)
    return t
  }
  /** Keep a shard of a function's table, and write it to the store: `then` once written (at once without a store),
   *  with whether it was. */
  private keepShard(shard: string, t: CallTable, name: string, then: (ok: boolean) => void): void {
    this.fnShards.set(shard, t)
    const store = this.store
    if (store === undefined || this.stopped) return then(true)
    this.write(() => Effect.suspend(() => this.stopped ? Effect.void : store.save(FN_TABLE + shard, JSON.stringify(t))), (ok, e) => {
      if (!ok) this.defect(`saving ${name}'s table of calls by key (refused by the store; kept in memory): ${e instanceof Error ? e.message : String(e)}`)
      then(ok)
    })
  }
  /**
   * A function call one per key (decision 815), `scope` its caller's (the calling actor's id; "" for a key its caller
   * gave): while a call of its key runs, it attaches to it, hearing what it emitted so far and then the rest and its
   * end; once one has ended, it hears the table's kept elements and end, or `Unconfirmed` when the table cannot confirm
   * (an end too large to keep, a start of a function unsafe to repeat that never ended, or a key the table may have
   * evicted: first sent at or below its watermark). None of these runs. Else it runs: a function unsafe to repeat
   * once its start is recorded and written. Whether it is held (`kept`, released once its end is recorded).
   */
  private callOncePerKey(wire: Extract<Wire, { t: "call" }>, kept: string | undefined): boolean {
    const scope = wire.scope ?? ""
    const rk = keptKey(wire.name, wire.key, scope), shard = fnShardOf(wire.name, scope)
    const run = runOfCaller(wire.replyTo, wire.run)
    const running = this.fnRuns.get(rk)
    // (its key's run was left by every caller and is ending: this call waits for that end, and runs then; past one
    // mid-call bound without it, a caller hears `RunUnended`, never a second run beside the first, ticket 425)
    if (running !== undefined && running.leaving !== undefined) {
      const w: { readonly wire: Extract<Wire, { t: "call" }>; readonly kept: string | undefined; timer?: ReturnType<typeof setTimeout> } = { wire, kept }
      ;(running.waiting ??= []).push(w)
      // (each such caller is answered one bound after the run was asked to stop, as counted here, where the run is
      // held, not from its own call: the run has been known unended since then; one arriving later, at once)
      if (wire.replyTo.kind !== "void") {
        const left = running.leaving
        const came = Date.now()
        const due = Math.max(came, left + this.midCallBound)
        w.timer = setTimeout(() => {
          const at = running.waiting?.indexOf(w) ?? -1
          if (at < 0) return
          running.waiting!.splice(at, 1)
          if (kept !== undefined) this.release(kept)
          const detail = runUnendedWords(wire.name, running.handle, Date.now() - left, "its key")
          this.unendedAnswered?.(left, came, due, Date.now())
          this.queue.push([wire.replyTo, { t: "end", handle: wire.handle, exit: unavailableExit("function", wire.name, { _tag: "RunUnended", detail }, false), toCaller: true, count: 0, ...(run !== undefined ? { run } : {}) }])
          this.run()
        }, due - Date.now())
      }
      return kept !== undefined
    }
    if (running !== undefined) {
      if (kept !== undefined) running.keptIds.push(kept)
      // (a caller already hearing it, sent again: it hears the run already)
      if (running.handle === wire.handle || running.attached.some((a) => a.handle === wire.handle)) return kept !== undefined
      if (wire.replyTo.kind !== "void") running.elements.forEach((value, i) => this.queue.push([wire.replyTo, { t: "element", handle: wire.handle, value, toCaller: true, i, ...(run !== undefined ? { run } : {}) }]))
      running.attached.push({ handle: wire.handle, replyTo: wire.replyTo, ...(run !== undefined ? { run } : {}) })
      this.fnRunOf.set(wire.handle, running)
      return kept !== undefined
    }
    // (a call with no first send of its caller's, an outside caller's, is never refused by the watermark)
    const found = lookup(this.fnShard(shard), rk, wire.sent ?? Number.POSITIVE_INFINITY)
    if (found.tag !== "new") { this.answerKept(wire, found); return false }
    const r: FnRun = { rk, shard, name: wire.name, handle: wire.handle, replyTo: wire.replyTo, ...(run !== undefined ? { run } : {}), sent: wire.sent ?? this.transport.now(), elements: [], attached: [], keptIds: kept !== undefined ? [kept] : [], first: true }
    this.fnRuns.set(rk, r); this.fnRunOf.set(wire.handle, r)
    if (this.unsafe?.(wire) !== true) { this.execute(wire, undefined, r); return kept !== undefined }
    // (unsafe to repeat: its start recorded, and written, before it runs, so a duplicate after a crash mid-run finds it
    // and is `Unconfirmed`; one the store refuses does not run, its callers told it did not)
    const before = this.fnShard(shard)
    this.keepShard(shard, record(before, this.tableBounds, rk, r.sent, { tag: "started", ...(run !== undefined ? { run } : {}) }), wire.name, (ok) => {
      if (this.fnRuns.get(rk) !== r) return
      if (ok) { this.execute(wire, undefined, r); return }
      this.fnShards.set(shard, before)
      r.done = true
      this.fnRuns.delete(rk); this.fnRunOf.delete(r.handle)
      const exit = unavailableExit("function", wire.name, { _tag: "StoreRefused", detail: fnStartRefused(true) }, false)
      for (const c of [r, ...r.attached]) { this.fnRunOf.delete(c.handle); if (c.replyTo.kind !== "void") this.queue.push([c.replyTo, { t: "end", handle: c.handle, exit, toCaller: true, count: 0, ...(c.run !== undefined ? { run: c.run } : {}) }]) }
      for (const id of r.keptIds) this.release(id)
      this.run()
    })
    return kept !== undefined
  }
  /** A duplicate of a call its function's table holds (`found`), answered from it: the kept elements and end, under the
   *  run that produced them (an actor that heard some of that run's elements hears the rest and the end, each index
   *  once; one that heard none hears it all: ticket 27's `admitRun`); or `Unconfirmed`. */
  private answerKept(wire: Extract<Wire, { t: "call" }>, found: Exclude<Lookup, { tag: "new" }>): void {
    const to = wire.replyTo
    if (to.kind === "void") return
    const own = runOfCaller(to, wire.run)
    if (found.tag === "kept") {
      const e = JSON.parse(found.end) as FnEnded
      const run = own === undefined ? undefined : e.run ?? own
      const at = run !== undefined ? { run } : {}
      e.elements.forEach((value, i) => this.queue.push([to, { t: "element", handle: wire.handle, value, toCaller: true, i, ...at }]))
      this.queue.push([to, { t: "end", handle: wire.handle, exit: e.exit as Exit, toCaller: true, count: e.count, ...at }])
      return
    }
    const run = own === undefined ? undefined : found.run ?? own
    const why = fnUnconfirmedWhy(found.why)
    this.queue.push([to, { t: "end", handle: wire.handle, exit: unconfirmedExit("function", wire.name, why), toCaller: true, count: 0, ...(run !== undefined ? { run } : {}) }])
  }
  /** A call one per key ended (decision 815): its end is recorded in its function's table, with its elements (as `ran`
   *  when too large to keep), and written; only then is it sent to its callers, so a crash between the two leaves the
   *  end kept, and a resend hears it, once. Its stored deliveries leave the store then too. */
  private fnEnded(r: FnRun, end: Extract<Wire, { t: "end" }>): void {
    if (r.done === true) return
    r.done = true
    if (this.fnRuns.get(r.rk) === r) this.fnRuns.delete(r.rk)
    this.fnRunOf.delete(r.handle)
    for (const a of r.attached) this.fnRunOf.delete(a.handle)
    const ended: FnEnded = { elements: r.elements, exit: end.exit ?? { _tag: "Interrupt" }, count: end.count ?? r.elements.length, ...(r.run !== undefined ? { run: r.run } : {}) }
    const bounds = this.tableBounds
    const k0 = keptOf(bounds, JSON.stringify(ended))
    const k: KeptEnd = k0.tag === "ran" && r.run !== undefined ? { tag: "ran", run: r.run } : k0
    this.keepShard(r.shard, record(this.fnShard(r.shard), bounds, r.rk, r.sent, k), r.name, (ok) => {
      // (a record the store refused is not kept: the end is withheld, and its callers hear `Unconfirmed`, since a
      // duplicate of the key after a restart would find no record and run again; heard as the real end, the call would
      // read as once when it may not be)
      const sent: Extract<Wire, { t: "end" }> = ok ? end : { ...end, exit: unconfirmedExit("function", r.name, FN_END_REFUSED), count: 0 }
      if (r.first && r.replyTo.kind !== "void") this.queue.push([r.replyTo, sent])
      for (const a of r.attached) if (a.replyTo.kind !== "void") this.queue.push([a.replyTo, restamped(sent, a.handle, a.run)])
      for (const id of r.keptIds) this.release(id)
      this.run()
    })
  }
  /** A caller of a call one per key went away (its end toward the function): it hears nothing more; the run goes on
   *  while another caller of it is left (decision 714's rule for actors), else it is interrupted. A run cut so did not
   *  end, as one cut by a crash or a stop did not: nothing of it is recorded (a start recorded for one unsafe to
   *  repeat stays, so the same key later hears `Unconfirmed`), and the same key later runs again. Recorded as an
   *  interrupted end, a retry with the key its cut-off caller printed heard the interruption, never a run (cli.ts's
   *  CLI12, F1's dev run of 2026-12-26). */
  private fnCallerLeft(r: FnRun, handle: string): void {
    if (handle === r.handle) r.first = false
    else {
      const at = r.attached.findIndex((a) => a.handle === handle)
      if (at >= 0) r.attached.splice(at, 1)
      this.fnRunOf.delete(handle)
    }
    if (r.first || r.attached.length > 0) return
    // (its key held until the run has ended, its uninterruptible part included: before, its mark went at once, and a
    // next call of the key ran beside the part still running, ticket 425; the calls that came meanwhile run then)
    r.done = true
    r.leaving = Date.now()
    this.fnRunOf.delete(r.handle)
    this.cutCall(r.handle, () => {
      if (this.fnRuns.get(r.rk) === r) this.fnRuns.delete(r.rk)
      for (const id of r.keptIds) this.release(id)
      const waiting = r.waiting ?? []
      r.waiting = []
      if (this.stopped) return
      for (const w of waiting) { if (w.timer !== undefined) clearTimeout(w.timer); if (!this.callOncePerKey(w.wire, w.kept) && w.kept !== undefined) this.release(w.kept) }
      this.run()
    })
  }
  /** An answer to an Effect caller's call of a function with a key it gave (`callOnce`): its elements in order, each
   *  once, then its end once they are in (decision 462). */
  private toFnCaller(id: string, fc: FnCaller, wire: Wire): void {
    if (wire.t === "element") {
      if (wire.i === undefined) return
      const got = arrive(fc.heard, wire.i, wire.value)
      if (got === undefined) return
      fc.heard = got.state
      for (const v of got.ready) this.notices.push(() => fc.events.element(v))
      if (fc.held !== undefined && heardAll(fc.heard, fc.held.count)) this.fnCallerEnded(id, fc, fc.held.exit)
      return
    }
    if (wire.t !== "end" || fc.held !== undefined) return
    const exit: Exit = wire.exit ?? { _tag: "Interrupt" }
    if (wire.count !== undefined && !heardAll(fc.heard, wire.count)) { fc.held = { exit, count: wire.count }; return }
    this.fnCallerEnded(id, fc, exit)
  }
  private fnCallerEnded(id: string, fc: FnCaller, exit: Exit): void {
    this.fnCallers.delete(id)
    this.notices.push(() => fc.events.end(exit))
  }
  /**
   * Effect code's call of function `name` with a key its caller gave (decision 815; `argument` its JSON): sent as a
   * call with `scope` "", so its function's table holds it by its key: the same key while it runs attaches, after its
   * end hears the kept end, and nothing runs again. Its answers reach `events` (as JSON). `start`: told the call's
   * handle before it is sent (what runs it is bound to it). Its input goes by `send`; `interrupt` leaves it.
   */
  callOnce(name: string, argument: unknown, key: string, events: Events, start?: (handle: string) => void): { readonly send: (v: unknown, applied?: () => void) => void; readonly interrupt: () => void } {
    const handle = `fc-${fresh()}`
    if (this.stopped) {
      this.defect(`a call of ${name} after its provider stopped (its Layer's scope closed): keep the provider's Layer for as long as its clients are used`)
      events.end({ _tag: "Interrupt" })
      return { send: (_v, applied) => { applied?.() }, interrupt: () => {} }
    }
    start?.(handle)
    const to: Address = { kind: "function", name }
    this.fnCallers.set(handle, { events })
    this.queue.push([to, { t: "call", handle, name, argument, key, replyTo: { kind: "client", id: handle }, scope: "" }])
    this.run()
    return {
      send: (value, applied) => {
        const w: Wire = { t: "element", handle, value, toCaller: false }
        if (applied !== undefined) this.acks.set(w, () => { this.notices.push(applied) })
        this.queue.push([to, w]); this.run()
      },
      interrupt: () => { this.fnCallers.delete(handle); this.queue.push([to, { t: "end", handle, toCaller: false }]); this.run() }
    }
  }

  /** A client record's call ended (`outcome`): kept, if durable, and told to whoever listens. */
  private ended(handle: string, r: ClientRecord, outcome: Exit): void {
    r.outcome = outcome
    // (the end its caller hears, under the actor that served it: what a follower sees of the invocation, ticket 68)
    this.observer?.({ actor: r.actor, wire: "end", handle, end: endOf(outcome), toCaller: true })
    if (r.durable) r.endedAt = Date.now()
    delete r.held
    delete r.invoke
    if (r.durable) this.receiptEnded(handle, r); else this.clients.delete(handle)
    const l = this.listeners.get(handle)
    this.listeners.delete(handle)
    if (l) this.notices.push(() => l.end(outcome))
    this.unheld(handle)
  }
  /** Recovery: restore the stored actors of a type and re-send their pending requests. */
  resume(actorType: string): void {
    // a store that cannot list its ids: the actors its index names (restored here, each re-sends its pending requests as
    // it is first restored in this process, `hostOrThrow`); one named but never stored (a refused turn wrote its entry,
    // not its snapshot) is not started
    // (behind the gate, as every entry point: an actor started here saves its first snapshot)
    this.whenOpen(() => {
      const store = this.store
      if (store && !this.perKey) {
        const keys = [...this.indexed].filter((k) => k.startsWith(`${actorType}/`))
        return this.each(keys, (k, next) => {
          // (an entry saved empty is one a store without `remove` removed)
          if (!store.load(k) && !store.load(INIT + k)) return next()
          this.host({ actor: actorType, key: k.slice(actorType.length + 1) } as ActorId<string>, next)
        }, () => { this.run() })
      }
      this.each(store?.ids?.() ?? [], (k, next) => {
        // creations recorded before a crash start too (their init never arrived)
        if (k.startsWith(`${INIT}${actorType}/`)) return this.host({ actor: actorType, key: k.slice(INIT.length + actorType.length + 1) } as ActorId<string>, next)
        if (!k.startsWith(`${actorType}/`)) return next()
        this.host({ actor: actorType, key: k.slice(actorType.length + 1) } as ActorId<string>, (h) => {
          // its pending requests (the triggered requests it left are re-sent as the system starts)
          if (h) for (const [handle, o] of h.pendingCalls()) if (!this.functionPorts.has(handle)) { this.resend(h, handle, o.callee); this.resumedWork++; this.kept.requests++ }
          next()
        })
      }, () => { this.run() })
    })
  }
  /** `step` for each item, in order, each once the one before has called `next`; then `end`. (A loop while each step
   *  completes at once, so many items do not deepen the stack.) */
  private each<T>(items: ReadonlyArray<T>, step: (item: T, next: () => void) => void, end: () => void): void {
    let i = 0
    const loop = (): void => {
      while (i < items.length) {
        let now = true, stepped = false
        step(items[i++]!, () => { if (now) stepped = true; else loop() })
        now = false
        if (!stepped) return
      }
      end()
    }
    loop()
  }

  /** Re-send a pending request (recovery), then the elements its caller sent it that its callee may not hold. */
  private resend(h: ActorHost, handle: string, callee: Address): void {
    // (a function call goes as its next run, counted in the actor's snapshot: its answers carry the run, and the actor
    // hears one run only, ticket 27's rule, `Outgoing.heard` in host.ts. The count is saved before the call goes, and
    // a save the store refuses sends nothing, its input neither: sent with a count the store never took, the run would
    // be numbered again the same after the next restart, and its actor would hear two runs as one (ticket 170). The
    // request stays pending, re-sent at the next restart.)
    const inputs = () => { for (const w of this.sent.get(handle)?.wires ?? []) this.queue.push([callee, w]) }
    if (callee.kind !== "function") { h.resend(handle, true); inputs(); return }
    h.resend(handle, true, (send) => {
      this.write(() => this.saving(h), (ok, e) => {
        if (ok) { send(); inputs(); this.run(); return }
        this.defect(`saving ${keyOf(h.id)}'s count of runs of a function call (refused by the store; the call is not re-sent until the next restart): ${e instanceof Error ? e.message : String(e)}`)
      })
    })
  }
  /** Create an actor: a fresh key, its constructor argument delivered first. */
  // (`by`: the caller's definition, whose constructor Schema encodes the argument, as a call's argument is encoded with
  // the caller's; encoded with the hosted one, a value of another definition that agrees with it on JSON was refused,
  // a number carried as a string dying as "Expected string", adversarial pass 127)
  // (`done` once it is recorded and its actor started, or the store refused the record: the creation fails)
  create(name: string, argument: unknown, by: ActorDefinitionBase<any, any, any> | undefined, done: (id: ActorId<string> | undefined, error?: unknown) => void): void {
    const id = { actor: name, key: `create:${fresh()}` } as ActorId<string>
    const impl = this.impls.get(name)
    const ctor = (by ?? impl?.definition)?.constructorSchema
    const encoded = ctor ? encode(ctor, argument) : argument
    this.pendingInit.set(keyOf(id), encoded) // as an init wire carries it
    if (!this.store) this.stamp(keyOf(id))
    this.whenOpen(() => {
      // (a creation from Effect code, HTTP or the CLI carries no init wire, so it is observed here, once recorded, as
      // `deliverToActor` observes an actor's: without it the events stream had no line for it, ticket 404)
      const start = () => { this.observer?.({ actor: keyOf(id), wire: "init" }); this.host(id, () => { this.run(); done(id) }) } // (and what its start sent)
      // recorded in the store as an actor's creation is (`send`), so a restart knows it was created
      // (not by a stopped system: a provider that went must not write to the store a new one uses)
      const store = this.store
      if (this.stopped || !store) return start()
      this.attempt(() => Effect.andThen(this.index(keyOf(id)), Effect.suspend(() => store.save(INIT + keyOf(id), JSON.stringify({ argument: encoded })))),
        (ok, e) => { if (!ok) return done(undefined, e); start() })
    })
  }
  /** Whether an actor exists (running, stored, or an argument id): `done`, once it is known. */
  ensure(id: ActorId<string>, done: (exists: boolean) => void): void { this.whenOpen(() => { this.host(id, (h) => { this.run(); done(h !== undefined) }) }) }
  /** Whether a created id was created (its init recorded), whether or not its actor could start. */
  created(id: ActorId<string>): boolean { const k = keyOf(id); return this.hosts.has(k) || this.suspended.has(k) || this.pendingInit.has(k) || this.store?.load(INIT + k) !== undefined }

  /** A trigger from Effect code: an invocation no caller waits on (a refused turn holds and retries it, as any wire no
   *  caller waits on; opened as a call, a refused turn answered its handle "interrupted" and it was lost, adversarial
   *  pass 110). */
  // (`done` once it is kept and queued, or refused)
  // (`keyed`: as `invokeAt`'s, ticket 141)
  fire(d: ActorDefinitionBase<any, any, any>, id: ActorId<string>, method: string, argument: unknown, key: string, done: (ok: boolean, error?: unknown) => void, keyed = false): void {
    if (this.stopped) { this.defect(`a trigger of ${keyOf(id)} after its provider stopped (its Layer's scope closed): keep the provider's Layer for as long as its clients are used`); return done(true) }
    const m = methodOf(d, method)
    const wire: Wire = { t: "invoke", handle: `t-${fresh()}`, method, argument: encode(m.schemas.argument, argument), key, replyTo: { kind: "void" }, ...(keyed ? { scope: "" } : {}) }
    this.whenOpen(() => {
      // (sent as a triggered request is: kept in the store until its actor has applied it, so a restart sends it again;
      // only queued, a trigger held behind a refused turn, or parked for a type not yet hosted, was acknowledged and then
      // lost with the process, adversarial pass 111; a store refusing that write fails the trigger)
      let told = false
      const tell = (ok: boolean, e?: unknown) => { if (told) return; told = true; if (ok) this.run(); done(ok, e) }
      this.sending = tell
      try { this.transport.send({ kind: "actor", actor: id.actor, key: id.key }, wire) }
      catch (e) { this.sending = undefined; return tell(false, e) }
      // (a send that wrote nothing, or none at all, a stopped system's)
      if (this.sending === tell) { this.sending = undefined; tell(true) }
    })
  }
  /** A call from Effect code: open an invocation whose answers reach `events`. */
  // (`done`, a submission's: once its record is saved and its invoke queued, or the store refused the record)
  // (`retention`, a submission's: how long its record is kept after its end, in ms; else the system's)
  // (`keyed`: the key is the one its caller gave: the invoke is marked so (`scope` ""), kept in the actor's table, decision 714)
  open(d: ActorDefinitionBase<any, any, any>, id: ActorId<string>, method: string, argument: unknown, key: string, durable: boolean, events?: Events, done: (handle: string | undefined, error?: unknown) => void = (h, e) => { if (h === undefined) throw e }, retention?: number, keyed = false): string {
    const handle = `c-${fresh()}`
    const m = methodOf(d, method)
    if (this.stopped) {
      // a provider used after its scope closed (a Layer provided to one Effect, its clients kept): say so, and end the call
      this.defect(`a call to ${keyOf(id)} after its provider stopped (its Layer's scope closed): keep the provider's Layer for as long as its clients are used`)
      events?.end({ _tag: "Interrupt" })
      done(handle)
      return handle
    }
    const to: Address = { kind: "actor", actor: id.actor, key: id.key }
    const wire: Wire = { t: "invoke", handle, method, argument: encode(m.schemas.argument, argument), key, replyTo: { kind: "client", id: handle }, ...(keyed ? { scope: "" } : {}) }
    const record = () => {
      // (a submitted one keeps its invoke with its record, durably, until its actor has it: a restart re-sends it)
      this.clients.set(handle, { actor: keyOf(id), method, durable, elements: [], ...(durable ? { invoke: { to, wire }, retention: retention ?? this.receiptRetention, key, at: Date.now() } : {}) })
      if (events) this.listeners.set(handle, this.decoding(m, events))
      // (a call that streams, not a receipt's: what its caller holds unread bounds the actor's turns, `bounds.ts`)
      if (events && !durable && m.schemas.emits.ast._tag !== "Never") this.unread.set(handle, { sizes: [], chars: 0 })
    }
    if (!durable) { record(); this.queue.push([to, wire]); this.run(); done(handle); return handle }
    // (a submission whose record the store refuses fails, and is dropped: kept in memory, the next record saved held
    // it, and a restart applied the invocation its caller had heard fail, adversarial pass 111)
    this.whenOpen(() => {
      record()
      this.attempt(() => this.saveRecord(handle), (ok, e) => {
        if (!ok) { this.clients.delete(handle); this.listeners.delete(handle); return done(undefined, e) }
        this.queue.push([to, wire])
        this.run()
        done(handle)
      })
    })
    return handle
  }
  private decoding(m: Definition<Signature>, events: Events): Events {
    return {
      element: (v) => events.element(decode(m.schemas.emits, v)),
      // (an end that does not decode ends the call interrupted, as an actor's request hears it (host.ts), and is a
      // defect: thrown here, the caller was never told, and waited for ever, pass 114)
      end: (exit) => {
        let mapped: Exit
        try { mapped = mapExit(exit, m.schemas, decode) }
        catch (e) { this.defect(`the end of ${m.name} does not decode: ${e instanceof Error ? e.message : String(e)}`); mapped = { _tag: "Interrupt" } }
        events.end(mapped)
      }
    }
  }
  /** Re-attach to a submitted invocation: its elements so far, then the rest and its end. */
  // (`method`: the receipt's, which types the call: a receipt holding the handle of another method's invocation, rebuilt
  // from its parts, is not that invocation, as a handle never submitted is not; it was decoded by the handle's method and
  // answered that method's outcome, typed as the receipt's, adversarial pass 114)
  attach(d: ActorDefinitionBase<any, any, any>, method: string, handle: string, events: Events): boolean {
    // (after stop, as `open`: a defect, and the re-attached call interrupted, not left waiting)
    if (this.stopped) { this.defect(`a re-attach to ${handle} after its provider stopped (its Layer's scope closed)`); events.end({ _tag: "Interrupt" }); return true }
    let r = this.clients.get(handle)
    if (r === undefined && this.store?.receipts) { const json = this.store.receipts.load(handle); if (json) r = JSON.parse(json) as ClientRecord }
    if (!r?.durable || r.method !== method || r.actor.slice(0, r.actor.indexOf("/")) !== d.name) return false
    // (past its deadline: no record, deleted yet or not, on every provider alike, ticket 32)
    if (r.until !== undefined && r.until <= Date.now()) return false
    const e = this.decoding(methodOf(d, r.method), events)
    for (const v of r.elements) e.element(v)
    if (r.outcome) e.end(r.outcome)
    else {
      // several attachments of one receipt each hear the rest and the end
      // (one that leaves, `detach`, hears nothing more: an attach over HTTP at its bound, decision 517)
      const live = { on: true }
      this.attachments.set(events, live)
      const mine = { element: (v: unknown) => { if (live.on) e.element(v) }, end: (x: import("./function.js").Exit) => { if (live.on) e.end(x) } }
      const before = this.listeners.get(handle)
      this.listeners.set(handle, before ? { element: (v) => { before.element(v); mine.element(v) }, end: (x) => { before.end(x); mine.end(x) } } : mine)
    }
    return true
  }
  /** An attachment (`attach`, by its events) let go, its invocation running on: it hears nothing more (decision 517).
   *  (It stays in its handle's chain of listeners, silent, until the invocation ends: one per attach.) */
  detach(events: Events): void {
    const live = this.attachments.get(events)
    if (live !== undefined) { live.on = false; this.attachments.delete(events) }
  }
  /** The attachments made (`attach`), by their events, each live until it leaves (`detach`). */
  private readonly attachments = new WeakMap<Events, { on: boolean }>()
  /** Send an element to an invocation a client opened (its `receives`). */
  // (`applied`: told once the actor has applied it, a turn of it saved, so its caller may send another, `bounds.ts`;
  // one sent to no record, at once)
  send(d: ActorDefinitionBase<any, any, any>, handle: string, value: unknown, applied?: () => void): void {
    const r = this.clients.get(handle)
    if (!r) { applied?.(); return }
    const [actor, ...rest] = r.actor.split("/")
    const wire: Wire = { t: "element", handle, value: encode(methodOf(d, r.method).schemas.receives, value), toCaller: false }
    if (applied !== undefined) this.acks.set(wire, () => { this.notices.push(applied) })
    this.queue.push([{ kind: "actor", actor: actor!, key: rest.join("/") }, wire])
    this.run()
  }
  /** Interrupt an invocation a client opened. */
  interrupt(handle: string): void {
    const r = this.clients.get(handle)
    if (!r || r.outcome) return
    const [actor, ...rest] = r.actor.split("/")
    this.queue.push([{ kind: "actor", actor: actor!, key: rest.join("/") }, { t: "end", handle, toCaller: false }])
    // the invocation ends interrupted, and its record says so: the actor answers no end to the caller that ended it, so
    // a submitted record interrupted through an attach (or a call's record) was never ended, and every later attach of
    // its receipt waited for ever (ticket 20; a call's record also stayed in memory for good). An end the actor sent
    // before it heard the interruption is delivered first (the drain, once the gate lets it through), and is the outcome.
    const settle = (): void => {
      this.run()
      if (this.gateClosed) { this.behindGate.push(settle); return }
      const after = this.clients.get(handle)
      if (after && after.outcome === undefined) this.endClient(handle, after, { _tag: "Interrupt" })
    }
    settle()
  }
  /**
   * Cancel a submitted invocation (ticket 70): interrupted as `interrupt` does (a caller going away), and answered once
   * it has ended, its end kept (a listener is told only once the store has its write, `notify`): whether this cancel
   * ended it, and its end. An end reached before the interruption is its end (`cancelled: false`); one already reached
   * is answered at once. A handle this system keeps no submitted record of, or one of another method or actor type (a
   * receipt rebuilt from its parts), is no invocation of the receipt: nothing is interrupted, as `attach` treats it.
   */
  cancel(d: ActorDefinitionBase<any, any, any>, method: string, handle: string, done: (c: Cancelled) => void): void {
    if (this.stopped) { done(NOT_SUBMITTED); return }
    this.whenOpen(() => {
      // (an ended record kept apart is read from its store, as `attach` reads it; past its deadline there is no record,
      // deleted yet or not, ticket 32)
      let r = this.clients.get(handle)
      if (r === undefined && this.store?.receipts) { const json = this.store.receipts.load(handle); if (json) r = JSON.parse(json) as ClientRecord }
      if (!r?.durable || r.method !== method || r.actor.slice(0, r.actor.indexOf("/")) !== d.name) return done(NOT_SUBMITTED)
      if (r.until !== undefined && r.until <= Date.now()) return done(NOT_SUBMITTED)
      if (r.outcome) return done(cancelledOf(true, endJsonOf(r.outcome)))
      const mine: Events = { element: () => {}, end: (x) => done(cancelledOf(false, endJsonOf(x))) }
      const before = this.listeners.get(handle)
      this.listeners.set(handle, before ? { element: (v) => { before.element(v) }, end: (x) => { before.end(x); mine.end(x) } } : mine)
      this.interrupt(handle)
    })
  }
  /** A client record's end: its outcome, kept (a submitted one) or gone (a call's), and its listeners told. */
  private endClient(handle: string, r: ClientRecord, outcome: Exit): void {
    r.outcome = outcome
    if (r.durable) r.endedAt = Date.now()
    delete r.invoke
    if (r.durable) this.receiptEnded(handle, r); else this.clients.delete(handle)
    const l = this.listeners.get(handle)
    this.listeners.delete(handle)
    if (l) this.notices.push(() => l.end(outcome))
    this.unheld(handle)
    this.notify()
  }

  /** A message client for an actor: each message an invocation, seen as a call. */
  messageClient<D extends ActorDefinitionBase<any, any, any>>(d: D, id: ActorId<string>): MessageClient<MessageOf<D>> {
    return ((m: AnyMessage) => {
      const method = methodOf(d, m._tag)
      let handle: string | undefined
      let applied: (() => void) | undefined
      const port: InvocationPort = {
        applies: true,
        size: (v) => sizeOf(encode(method.schemas.receives, v)),
        start: (events, key, keyed) => { applied = events.applied; handle = this.open(d, id, m._tag, m.argument, key ?? fresh(), false, events, undefined, undefined, keyed === true) },
        send: (v) => { if (handle) this.send(d, handle, v, applied) },
        interrupt: () => { if (handle) this.interrupt(handle) },
        read: () => { if (handle) this.read(handle) }
      }
      const streams = method.schemas.emits.ast._tag !== "Never" || method.schemas.receives.ast._tag !== "Never"   // (by the AST: an annotated Schema.Never is another object)
      return streams ? channelCall(port) : effectCall(port)
    }) as never
  }
  /** The engine tree of a running actor (tests, tools). */
  tree(id: ActorId<string>) { return this.hosts.get(keyOf(id))?.tree() }
  /** The ids of the actors running here. */
  ids(): ReadonlyArray<string> { return [...this.hosts.keys()] }
  /** How much pending work a store held that this system took up as it started: timers due, triggered requests and
   *  submitted invocations sent again, and requests its actors made re-sent (`shem inspect` notes it, ticket 66). */
  resumedWork = 0
  /** What of it, by kind (`shem restart`'s `kept`, ticket 72): requests re-sent (submitted invocations, and requests its
   *  actors made), triggers to apply, timers armed, and function calls kept (triggered, or at a time). */
  readonly kept = { requests: 0, triggers: 0, timers: 0, functionCalls: 0 }
  /** When each triggered request kept in memory was made (ms; after a restart, the store's stamp of its entry). */
  private readonly triggeredAt = new Map<string, number>()
  /**
   * The calls this system keeps for later (ticket 67), in no order: each submitted invocation's record (a receipt's,
   * running or ended: kept for as long as it can be attached), each triggered request not yet applied (an invoke no
   * caller waits on, or a function call), and each call at a time not yet run (a timer whose wire is one). Without a
   * store, a trigger is applied as it is delivered, and kept nowhere. Reads only.
   */
  calls(): Array<ListedCall> {
    const out: Array<ListedCall> = []
    // (a record past its deadline is found by no attach, so it is not listed either, swept or not; an ended one kept
    // apart, `ReceiptStore`, is read from there)
    const now = Date.now()
    const submitted = (handle: string, r: ClientRecord) => {
      if (!r.durable || (r.until !== undefined && r.until <= now)) return
      const slash = r.actor.indexOf("/")
      out.push(submittedCall(r.actor.slice(0, slash), r.actor.slice(slash + 1), r.method, handle, r.outcome, { ...(r.key === undefined ? {} : { key: r.key }), ...(r.at === undefined ? {} : { submitted: r.at }), ...(r.endedAt === undefined ? {} : { ended: r.endedAt }) }))
    }
    for (const [handle, r] of this.clients) submitted(handle, r)
    for (const [handle, json] of this.store?.receipts?.ended(now) ?? []) if (!this.clients.has(handle)) submitted(handle, JSON.parse(json) as ClientRecord)
    const stamp = (entry: string) => this.perKey ? this.store?.stamps?.(entry)?.created : undefined
    for (const [id, [to, wire]] of this.triggered) {
      const c = keptCall(to, wire, undefined, this.triggeredAt.get(id) ?? stamp(TRIGGERED_PREFIX + id))
      if (c !== undefined) out.push(c)
    }
    // (a timer still armed carries its reference, ticket 71; one firing is no longer cancellable)
    for (const t of this.firing.values()) {
      const c = keptCall(t.to, t.wire, t.at, t.made ?? stamp(TIMER + t.id))
      if (c !== undefined) out.push(c)
    }
    for (const t of this.timers.values()) {
      const c = keptCall(t.to, t.wire, t.at, t.made ?? stamp(TIMER + t.id), t.id)
      if (c !== undefined) out.push(c)
    }
    return out
  }
  /**
   * One actor, read-only (ticket 66): its snapshot (the store's, else the one running here), the timers scheduled to it,
   * and no stored sends (a turn's sends leave as it commits); `undefined` for one that does not exist (no snapshot:
   * never created, or an argument key never called), which this does not start. Nothing is woken or written.
   */
  inspect(given: ActorId<string>): Inspected | undefined {
    const impl = this.impls.get(given.actor)
    if (impl === undefined) return undefined
    const id = { actor: given.actor, key: respelled(impl.definition, given.key) } as ActorId<string>
    const k = keyOf(id)
    let snapshot: HostSnapshot | undefined
    if (this.store) { const saved = this.store.load(k); if (saved !== undefined && saved !== "") snapshot = JSON.parse(saved) as HostSnapshot }
    else { const kept = this.suspended.get(k); snapshot = kept !== undefined ? JSON.parse(kept) as HostSnapshot : this.hosts.get(k)?.snapshot() }
    if (snapshot === undefined) return undefined
    // (a timed trigger still armed with its timer's id, ticket 71; one firing is no longer cancellable)
    const mine = (t: Timer) => t.to.kind === "actor" && t.to.actor === id.actor && t.to.key === id.key
    const triggered = (t: Timer) => t.wire.t === "invoke" && (t.wire as { replyTo?: { kind: string } }).replyTo?.kind === "void"
    const timers = [...[...this.firing.values()].filter(mine), ...[...this.timers.values()].filter(mine).map((t) => triggered(t) ? { ...t, timer: t.id } : t)]
    return inspectedOf(impl, id, snapshot, timers, [])
  }
  /** Without a store: when each actor was created and last ran a turn, and that turn (a store keeps them itself). */
  private readonly stamps = new Map<string, { readonly created: number; active: number; turn?: number }>()
  private stamp(k: string, turn?: number): void {
    const now = Date.now()
    const s = this.stamps.get(k)
    if (s === undefined) this.stamps.set(k, { created: now, active: now, ...(turn === undefined ? {} : { turn }) })
    else { s.active = now; if (turn !== undefined) s.turn = turn }
  }
  /**
   * The live actors of type `actor` (ticket 65), in no order: with a store, every actor it holds (its snapshot, or the
   * record of its creation) and every one running here; without one, every one this system has hosted or created.
   * Reads only: no actor is woken, and nothing is written.
   */
  list(actor: string): ReadonlyArray<ListedActor> {
    const prefix = `${actor}/`
    const store = this.store
    if (store === undefined) {
      const keys = new Set<string>()
      for (const k of [...this.hosts.keys(), ...this.suspended.keys(), ...this.pendingInit.keys(), ...this.stamps.keys()]) if (k.startsWith(prefix)) keys.add(k)
      return [...keys].map((k) => {
        const s = this.stamps.get(k)
        return listed(k.slice(prefix.length), s === undefined ? [] : [s as Stamps], s?.turn)
      })
    }
    const ids = store.ids?.() ?? [...this.indexed]
    const found = storeActors(store, ids, actor, [INIT])
    // (one running here whose first snapshot is still being written: listed too, its times not known yet)
    const have = new Set(found.map((a) => a.key))
    for (const k of [...this.hosts.keys(), ...this.pendingInit.keys()]) if (k.startsWith(prefix) && !have.has(k.slice(prefix.length))) found.push(listed(k.slice(prefix.length), [], undefined))
    return found
  }
}
void showId
