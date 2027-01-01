/**
 * An actor host: one actor's engine and its routes, speaking a small wire
 * protocol through a transport. Every provider runs actors in hosts; they
 * differ in the transport (an in-process queue, Golem triggers, Cluster
 * messages, Durable Object calls), the store, and how functions execute.
 *
 * A host owns the routes of its actor: `outgoing` (requests it made: the
 * child node waiting, and the callee's address) and `incoming` (invocations
 * it serves: the node handling it, and the caller's address). So a host
 * needs nothing global, and its whole state, engine tree and routes,
 * snapshots as one value.
 *
 * The wire protocol (all values encoded through their Schemas by the
 * sender's engine; JSON on every transport):
 *
 * - `init`: the constructor argument of a created actor (sent before use);
 * - `invoke`: open an invocation of a method (handle, argument, key, reply-to);
 * - `call`: open an invocation of a function (to a function executor);
 * - `element`: an element on an invocation, to its caller or its callee;
 * - `end`: an invocation's end (an exit toward the caller; none toward the
 *   callee, which is interruption).
 *
 * Handles are the requests' idempotency keys, derived deterministically, so
 * a replaying platform (Golem) re-derives the same handles.
 */
import type { ActorId } from "./actor.js"
import { showId, argumentOf } from "./actor.js"
import type { Exit } from "./function.js"
import type { ActorIn, Engine, NodeState, Path, Request } from "./engine.js"
import { childOf, engine, freshNode, get } from "./engine.js"
import type { AnyMessage } from "./forms.js"
import type { AnyDef } from "./node.js"
import type { ActorDefinitionBase } from "./actor.js"
import { derive } from "../Idempotency.js"
import { defectReport, turnMethodOf } from "./defect-report.js"
import { Schema } from "effect"
import { reasonText, unavailableExit, unconfirmedExit, type FreeReason } from "./unavailable.js"
import type { CallTable, TableBounds } from "./call-table.js"
import { DEFAULT_TABLE_BOUNDS, emptyTable, keptOf, lookup, record } from "./call-table.js"
import type { Definition, Signature } from "./function.js"
import type { InOrder } from "./heard.js"
import { arrive, heardAll } from "./heard.js"

/** Where a wire goes. */
export type Address =
  | { readonly kind: "actor"; readonly actor: string; readonly key: string }
  | { readonly kind: "function"; readonly name: string }
  | { readonly kind: "client"; readonly id: string }
  | { readonly kind: "void" }
export type Wire =
  | { readonly t: "init"; readonly argument: unknown }
  | { readonly t: "invoke"; readonly handle: string; readonly method: string; readonly argument: unknown; readonly key: string; readonly replyTo: Address
      /** the call is one per key (decision 780, ticket 118): its callee's table holds it by (method, key) and, for a
       *  key derived from the calling actor's invocation, that actor (`scope`, its id; "" for a key its caller gave,
       *  decision 714); none: the key is an implementation's own, passed on, and the call runs */
      readonly scope?: string
      /** when its caller first sent it (decision 780): persisted with the pending request and sent with every resend,
       *  for its callee's watermark; none: now */
      readonly sent?: number }
  | { readonly t: "call"; readonly handle: string; readonly name: string; readonly argument: unknown; readonly key: string; readonly replyTo: Address
      /** the calling actor's type (its implementations hold the function's), even when the outcome goes nowhere */
      readonly by?: string
      /** which run of the call this is (a call re-sent after a restart runs again: `resend` numbers it; none: the first) */
      readonly run?: number
      /** the call is one per key (decision 815, ticket 118): its function's table holds it by (key, scope), `scope` the
       *  calling actor's id ("" for a key its caller gave), as an invoke's; none: the call runs every time */
      readonly scope?: string
      /** when its caller first sent it, as an invoke's (persisted with the pending request, sent with every resend);
       *  none: an outside caller's, never refused by its function's watermark */
      readonly sent?: number }
  | { readonly t: "element"; readonly handle: string; readonly value: unknown; readonly toCaller: boolean
      /** the run of a function call that yielded it (see `Outgoing.heard`; none: it passes as before) */
      readonly run?: number
      /** (toward its caller) its index in its stream, from 0 (a function call's: in its run): a caller hears each index
       *  once, and the stream's end after every index below the end's `count` (decision 462; none: it passes as
       *  before, an older sender's) */
      readonly i?: number }
  | { readonly t: "end"; readonly handle: string; readonly exit?: Exit; readonly toCaller: boolean
      /** the run of a function call that ended (as an element's) */
      readonly run?: number
      /** (toward its caller) how many elements its stream emitted before it: its caller hears it only once it has heard
       *  that many (decision 462; none: heard at once, an end the receiving side makes, or an older sender's) */
      readonly count?: number }

export interface Transport {
  /** Deliver a wire (at least once; no order between wires is promised, decision 293). */
  readonly send: (to: Address, wire: Wire) => void
  /** Deliver a wire at a time (a core timer). */
  readonly schedule: (to: Address, wire: Wire, atMillis: number) => void
  /** Report a protocol defect. */
  readonly defect: (message: string) => void
  /** The current time (a provider's clock; durable on Golem). */
  readonly now: () => number
  /** Forget a timer `schedule` set for `to` whose wire is on `handle`: its sleep was interrupted, so its end is never
   *  needed (a provider without it keeps the timer, and its end is ignored when it fires; adversarial pass 108: on
   *  memory and SQLite each interrupted sleep left its `~timer/` entry, and its armed timeout, until it fell due). */
  readonly cancel?: (to: Address, handle: string) => void
  /** The bounds of each actor's table of calls by key (decision 780; `ShemProvider.CallTableBounds`); none: the
   *  defaults, `DEFAULT_TABLE_BOUNDS`. */
  readonly tableBounds?: () => TableBounds
}

interface Outgoing {
  readonly path: Path; readonly callee: Address; readonly request: Request; readonly key: string
  /**
   * One run of a function call at a time (ticket 27's rule, kept on every provider: decision 391). A call re-sent after
   * a restart runs again from the start, and a run again need not yield the same elements (an LLM's stream does not).
   * `runs`: the runs this request has had sent, counted by `resend(handle, true)` (none: one), kept with the request in
   * the actor's snapshot, so it only grows until the request's end is applied; `heard`: the run whose element this
   * actor heard first. An answer of an earlier run is dropped (a lost run's), one of a later run means the run it was
   * hearing is lost: the request ends interrupted, once, and the later run is interrupted (`lost`). An answer with no
   * run passes as before. (Before, the local providers' answers carried no run, and a caller heard two runs spliced.)
   */
  readonly runs?: number
  readonly heard?: number
  /** An invoke that is one per key at its callee (decision 780): its table's scope (`Wire`'s `scope`) and its first
   *  send's time, sent again with every resend. */
  readonly scope?: string
  readonly sent?: number
  /** Its stream's elements by index (decision 462): every one below `next` heard, in order, and those arrived ahead of
   *  a gap, encoded, waiting for it. */
  readonly got?: InOrder
  /** Its stream's end, arrived before every element it counts: applied once they are heard (decision 462). */
  readonly held?: { readonly exit?: Exit; readonly count: number }
}
export type { InOrder } from "./heard.js"
export { arrive, heardAll } from "./heard.js"
interface Incoming {
  readonly path: Path
  readonly caller: Address
  /** How many requests this invocation has made: with its key, what derives theirs. */
  made?: number
  /** How many elements it has emitted toward its caller: the next one's index, and its end's `count` (decision 462). */
  emitted?: number
  /** A call kept by its caller's key (decision 714): its record in `kept`, by `keptKey`. */
  readonly kept?: string
  /** Its first caller went away while retries were attached to it: it runs on for them (decision 714). */
  readonly left?: true
}
/**
 * A running call that is one per key (decision 780, ticket 118; decision 714 for a key its caller gave): a same-key call
 * while it runs attaches to it (`attached`: it hears what the call emitted so far, then the rest and its end, under its
 * own handle). Its elements are kept encoded, as they went; at its end the call, elements and end, goes into the
 * actor's table (`CallTable`), and a same-key call after it hears them there, and nothing runs. `sent`: its caller's
 * first send, the entry's for the watermark.
 */
export interface Kept {
  readonly handle: string
  readonly sent: number
  readonly elements: Array<unknown>
  attached: Array<{ readonly handle: string; readonly caller: Address }>
}
/** What the table keeps of a call's end (as JSON, `KeptEnd`'s `end`): the elements it emitted and its end. */
interface Ended { readonly elements: ReadonlyArray<unknown>; readonly exit: Exit; readonly count: number }
/** The key a call is found by in its callee's table: its method, its key, and its scope (none: a key its caller gave). */
export const keptKey = (method: string, key: string, scope = ""): string => JSON.stringify(scope === "" ? [method, key] : [method, key, scope])
/** A host's whole state: the engine tree (encoded) and the routes. */
export interface HostSnapshot {
  readonly node: unknown
  readonly outgoing: Readonly<Record<string, Outgoing>>
  readonly incoming: Readonly<Record<string, Incoming>>
  readonly turn: number
  /** A fingerprint of the Schemas the code that wrote it reads the tree with (`Engine.print`; none: written before
   *  Shem kept one). A restore by code with another reads it strictly (ticket 13). */
  readonly schemas?: string
  /** The running calls that are one per key (decision 780), by `keptKey`; none: none runs. */
  readonly running?: Readonly<Record<string, Kept>>
  /** The ended calls by key (decision 780, `call-table.ts`), committed with the turn that ended them; none: none. */
  readonly table?: CallTable
}

/**
 * A snapshot the code now running cannot read (ticket 13): its state, or a remembered argument, does not decode under
 * the current Schemas. The actor is not hosted and its snapshot is left as it is, so code whose Schemas read it hosts
 * it again; meanwhile `ActorHost.refuse` answers what comes for it.
 */
export class SnapshotUndecodable extends Error {
  constructor(readonly id: ActorId<string>, readonly detail: string, readonly wrote: string | undefined, readonly reads: string | undefined) {
    super(`${showId(id)}: its state does not decode under the current Schemas (written by Schemas ${wrote ?? "of an earlier Shem, unrecorded"}, read with ${reads ?? "Schemas that do not hold its nodes"}): ${detail}`)
  }
  /** The reason its callers hear (`Unavailable`'s). */
  get reason(): FreeReason { return { _tag: "StateUndecodable", detail: this.detail } }
}

const INTERRUPT: Exit = { _tag: "Interrupt" }
/** What `decoded` answers for a value that does not decode. */
const BAD: unique symbol = Symbol("bad")
/** A request made by a turn, opened after it: its own first turn, and sending it. (No order between messages is kept:
 *  a turn's elements, ends and triggered requests go out as it commits, decision 293.) */
interface Opening { readonly input: ActorIn; readonly send: () => void; readonly early: boolean }
/** Two openings of one place: the same node's slot and key. */
const samePlace = (a: ActorIn, b: ActorIn): boolean =>
  a._tag === "Opened" && b._tag === "Opened" && a.slot === b.slot && a.key === b.key && a.path.length === b.path.length && a.path.every((x, n) => b.path[n] === x)
/** A route by handle or child key: own entries only (keys are callers' data: "constructor", "__proto__"). */
const own = <V>(r: Readonly<Record<string, V>>, k: string): V | undefined => Object.hasOwn(r, k) ? r[k] : undefined
/** The latest time a timer is scheduled for: the start of 2189 (Cloudflare's alarms go no further). */
const LAST_TIMER = Date.UTC(2189, 0, 1)
/** Schemas that pass values through (core capabilities answered locally). */
const passthrough = { name: "", owner: "", schemas: { argument: Schema.Unknown, result: Schema.Unknown, error: Schema.Unknown, emits: Schema.Unknown, receives: Schema.Unknown } } as unknown as Definition<Signature>

/** Whether `path` is `p` or under it. */
const under = (path: Path, p: Path): boolean => p.length <= path.length && p.every((x, n) => path[n] === x)
export class ActorHost {
  private readonly engine: Engine
  private state: NodeState
  private outgoing: Record<string, Outgoing>
  private incoming: Record<string, Incoming>
  private kept: Record<string, Kept>
  private table: CallTable
  private turn: number
  readonly self: Address

  private constructor(
    private readonly impl: AnyDef & { readonly definition: ActorDefinitionBase<any, any, any> },
    readonly id: ActorId<string>,
    private readonly transport: Transport,
    snapshot: HostSnapshot | undefined,
    argument: unknown
  ) {
    this.engine = engine(impl, id)
    this.self = { kind: "actor", actor: id.actor, key: id.key }
    if (snapshot) {
      // (ticket 13) invocations of a method the definition no longer has: their nodes are not read, and they end
      // `Unavailable` for their callers below; the rest of the actor is restored
      const methods = impl.definition.methods as Record<string, unknown>
      const gone = Object.entries(snapshot.incoming).filter(([, i]) => !Object.hasOwn(methods, i.path[0]!))
      let raw = snapshot.node as NodeState
      if (gone.length > 0) {
        const children: Record<string, Readonly<Record<string, NodeState>>> = { ...raw.children }
        for (const m of new Set(gone.map(([, i]) => i.path[0]!))) delete children[m]
        raw = { ...raw, children }
      }
      // read strictly unless this code's Schemas wrote it: a key the current Schemas do not declare is an error, not
      // dropped (old code reading a newer state would lose it when it writes the state again)
      let reads: string | undefined
      try { reads = this.engine.print(raw) } catch { reads = undefined }
      try { this.state = this.engine.restore(raw, snapshot.schemas === undefined || snapshot.schemas !== reads) }
      catch (e) { throw new SnapshotUndecodable(id, e instanceof Error ? e.message : String(e), snapshot.schemas, reads) }
      this.outgoing = { ...snapshot.outgoing }
      this.incoming = { ...snapshot.incoming }
      // (copied: a record changes in place as its call answers, and the snapshot is its provider's)
      this.kept = snapshot.running === undefined ? {} : structuredClone(snapshot.running) as Record<string, Kept>
      this.table = snapshot.table ?? emptyTable
      this.turn = snapshot.turn
      for (const [handle, i] of gone) {
        delete this.incoming[handle]
        const at = i.path
        for (const [h, o] of Object.entries(this.outgoing)) if (under(o.path, at)) { delete this.outgoing[h]; this.release(h, o) }
        transport.defect(`${showId(id)}: an invocation of ${at[0]}, a method its definition no longer has, ends Unavailable`)
        this.answer(handle, i, { t: "end", handle, exit: unavailableExit("actor", id.actor, { _tag: "NoSuchMethod", method: String(at[0]) }, true), toCaller: true }, i.caller.kind !== "void")
      }
    } else {
      // not started yet: `begin` opens its linked children and runs its Start
      this.state = freshNode(impl, argument)
      // an initial state that does not encode is refused here, as an `init` that throws: the actor does not
      // start, and its callers hear interruption, on every provider (a host must always be able to snapshot)
      this.engine.snapshot(this.state)
      this.outgoing = {}
      this.incoming = {}
      this.kept = {}
      this.table = emptyTable
      this.turn = 0
    }
  }
  /** A new actor, from its constructor argument (or, for an argument id, from the id). */
  static start(impl: AnyDef & { readonly definition: ActorDefinitionBase<any, any, any> }, id: ActorId<string>, transport: Transport, argument?: unknown): ActorHost {
    // an argument id carries its input; a created actor's comes encoded on its `init` wire
    const arg = argument === undefined ? (id.key.startsWith("arg:") ? argumentOf(impl.definition, id) : undefined) : decodeWith(impl.definition.constructorSchema, argument)
    const host = new ActorHost(impl, id, transport, undefined, arg)
    host.process({ _tag: "Began" })
    return host
  }
  /** An actor restored from its snapshot. */
  static restore(impl: AnyDef & { readonly definition: ActorDefinitionBase<any, any, any> }, id: ActorId<string>, transport: Transport, snapshot: HostSnapshot): ActorHost {
    return new ActorHost(impl, id, transport, snapshot, undefined)
  }

  private target(o: Outgoing): Definition<Signature> {
    const t = this.engine.targetAt(o.path)
    if (t) return t
    if (o.request.name.startsWith("create:") || o.request.name.startsWith("shem.")) return passthrough
    throw new Error(`${showId(this.id)}: no definition for request ${o.request.name}`)
  }
  /** Decode what arrived, or report a defect and answer `BAD`. */
  private decoded<A>(f: () => A, what: string): A | typeof BAD {
    try { return f() } catch (e) { this.bad = String(e); this.transport.defect(`${showId(this.id)}: ${what} does not decode: ${String(e)}`); return BAD }
  }
  /** Why the last value `decoded` refused did not decode. */
  private bad = ""
  /** An answer of request `handle` this code cannot read (ticket 13): the request ends `Unavailable`, once, and its
   *  callee is let go, as a request this actor no longer waits on. */
  private unreadable(handle: string, o: Outgoing, reason: FreeReason): void {
    delete this.outgoing[handle]
    this.release(handle, o)
    return this.process({ _tag: "Closed", path: o.path, exit: unavailableExit(calleeKind(o), calleeName(o), reason, true) })
  }
  private method(i: Incoming): Definition<Signature> { return methodOf(this.impl.definition, i.path[0]!) }

  snapshot(): HostSnapshot {
    return { node: this.engine.snapshot(this.state), outgoing: this.outgoing, incoming: this.incoming, turn: this.turn, schemas: this.engine.print(this.state), ...(Object.keys(this.kept).length > 0 ? { running: this.kept } : {}), ...(this.table.entries.length > 0 || this.table.watermark !== undefined ? { table: this.table } : {}) }
  }
  /**
   * What comes for an actor that cannot be hosted (ticket 13: its snapshot does not decode, `SnapshotUndecodable`), as
   * every provider answers it: each caller with an invocation open in the snapshot (its routes need no Schema; `ran`)
   * and the caller of an `invoke` (not run) hear `Unavailable`; anything else (an element, an end of a request it made, a trigger, a
   * timer) is dropped. Each is reported as a defect. The snapshot is left as it is.
   */
  static refuse(id: ActorId<string>, transport: Transport, snapshot: HostSnapshot | undefined, wire: Wire | undefined, reason: FreeReason): void {
    const exit = unavailableExit("actor", id.actor, reason, true)
    transport.defect(`${showId(id)}: not hosted: ${reasonText(reason)}`)
    const open = snapshot?.incoming ?? {}
    for (const [handle, i] of Object.entries(open)) if (i.caller.kind !== "void") transport.send(i.caller, { t: "end", handle, exit, toCaller: true })
    // (and each retry attached to one of them, decision 714)
    for (const r of Object.values(snapshot?.running ?? {})) if (Object.hasOwn(open, r.handle)) for (const a of r.attached) transport.send(a.caller, { t: "end", handle: a.handle, exit, toCaller: true })
    if (wire === undefined) return
    if (wire.t === "invoke") {
      if (!Object.hasOwn(open, wire.handle) && wire.replyTo.kind !== "void") transport.send(wire.replyTo, { t: "end", handle: wire.handle, exit: { ...exit, ran: false }, toCaller: true })
    } else transport.defect(`${showId(id)}: ${wire.t === "init" ? "its creation" : `a wire (${wire.t})`} dropped: it is not hosted`)
  }
  /** The engine tree (for tests and tools). */
  tree(): NodeState { return this.state }
  /** Requests this actor made that have not answered, to functions and to
   *  actors (for recovery). Timers and creations are the provider's own. */
  pendingCalls(): ReadonlyArray<readonly [string, Outgoing]> {
    return Object.entries(this.outgoing).filter(([, o]) => !core(o.request))
  }
  /** Re-send a pending request (recovery: at least once, same key and
   *  handle; an actor that already has the invocation ignores it). */
  // (`numbered`: a function call is sent as its next run, `Outgoing.runs`, for a provider whose answers carry their run:
  // the local providers; Cluster and Cloudflare number runs their own way)
  // (`numbered` with `saved`: the run's count, raised here, is saved by `saved` before the call goes, and the call goes
  // only if that save is made: a run sent with a count the store never took would be numbered again the same after
  // the next restart, and its caller would hear two runs as one, ticket 170)
  resend(handle: string, numbered = false, saved?: (send: () => void) => void): void {
    const o = this.outgoing[handle]
    if (!o || core(o.request)) return
    let run: number | undefined
    if (numbered && o.callee.kind === "function") { run = Math.max(o.runs ?? 1, o.heard ?? 0) + 1; this.outgoing[handle] = { ...o, runs: run } }
    // (one per key, an actor's or a function's: the same scope, and the first send, decision 815)
    const keyedAs = o.scope !== undefined ? { scope: o.scope, sent: o.sent ?? this.transport.now() } : {}
    const send = () => this.transport.send(o.callee, o.callee.kind === "function"
      ? { t: "call", handle, name: o.request.name, argument: o.request.argument, key: o.key, replyTo: this.self, by: this.id.actor, ...(run !== undefined ? { run } : {}), ...keyedAs }
      : { t: "invoke", handle, method: o.request.name, argument: o.request.argument, key: o.key, replyTo: this.self, ...keyedAs })
    if (run !== undefined && saved !== undefined) saved(send)
    else send()
  }
  /** The end of request `handle`, as it arrived (`exit`, encoded): the request is closed. */
  private closeRequest(handle: string, o: Outgoing, exit: Exit | undefined): void {
    delete this.outgoing[handle]
    // an end that does not decode (another revision's definition, say) ends the request `Unavailable` (ticket 13)
    const decoded = this.decoded(() => mapExit(exit ?? INTERRUPT, this.target(o).schemas, decodeWith), `the end of ${o.request.name}`)
    return this.process({ _tag: "Closed", path: o.path, exit: decoded === BAD ? unavailableExit(calleeKind(o), calleeName(o), { _tag: "EndUndecodable", method: o.request.name, detail: this.bad }, true) : decoded as Exit })
  }
  /** One run at a time (`Outgoing.heard`): whether an answer of request `handle` is heard ("pass"), dropped (one of an
   *  earlier run), or heard as the request's interruption (one of a later run, after an element of the run heard). */
  private admitRun(handle: string, o: Outgoing, wire: Extract<Wire, { t: "element" | "end" }>): "pass" | "drop" | "lost" {
    const run = wire.run
    if (run === undefined) return "pass"
    if (o.heard === undefined) {
      // (the first run heard: kept, and the count of runs is at least it, so a run sent after a restart is a later one)
      if (wire.t === "element") this.outgoing[handle] = { ...o, heard: run, runs: Math.max(o.runs ?? 1, run) }
      return "pass"
    }
    return run === o.heard ? "pass" : run < o.heard ? "drop" : "lost"
  }
  /** The run request `handle` was hearing is lost, and a later one has begun: the request ends interrupted, once, and
   *  the later run is ended at its callee, as a request this actor no longer waits on (`release`), so it is interrupted
   *  and its executor's bookkeeping goes. (Before, the later run went on unheard, a receiving function waiting for input
   *  for ever and a model's stream running with nobody listening, until the provider stopped: adversarial audit 4.) An
   *  end of the later run (it ended before any element) is answered so too: the run is over, and its callee ignores an
   *  end for a call it no longer runs. */
  private lost(handle: string, o: Outgoing): void {
    delete this.outgoing[handle]
    this.release(handle, o)
    return this.process({ _tag: "Closed", path: o.path, exit: INTERRUPT })
  }

  /** How many of request `handle`'s elements it has heard without a gap, by their indices (decision 462; none: no
   *  numbered element heard, or no such request). */
  heardBelow(handle: string): number | undefined { return own(this.outgoing, handle)?.got?.next }
  /** Whether this actor waits on the request `handle` (a sleep's timer is one it may wait on). */
  waits(handle: string): boolean { return own(this.outgoing, handle) !== undefined }
  /** Whether this actor serves the invocation `handle` (a request re-sent to it after a restart is one it may serve). */
  serves(handle: string): boolean { return own(this.incoming, handle) !== undefined }
  /** Who the invocation `handle` this actor serves answers to (none: one it does not serve). A caller that ends an
   *  invocation is answered no end by the actor, so a provider whose caller keeps a record of the end (a submitted
   *  invocation's) writes the interruption there itself (ticket 20). */
  callerOf(handle: string): Address | undefined { return own(this.incoming, handle)?.caller }
  /** Whether this actor has no open work (ticket 33): no invocation it serves, and no request it waits on but its
   *  sleeps (a timer alone waits in the provider, and wakes it). A provider may let such an actor go from memory. */
  idle(): boolean {
    if (Object.keys(this.incoming).length > 0) return false
    return Object.values(this.outgoing).every((o) => o.request.owner === "" && o.request.name === "shem.sleep")
  }
  /**
   * A wire whose turn crashed in the provider's own code, before or around this host (ticket 489, decision 1086): it
   * is received as `receive` receives it, and its first turn crashes with `defect`, with what a crash means here
   * (`crashed`: the defect reported, the turn's invocation ended interrupted with its emitted count, nothing of the
   * turn kept). A wire that opens no turn (an init, a resent invocation, one refused before its handler) is received
   * as it is, with no crash. So a crashed turn means one thing on every provider.
   */
  receiveCrashed(wire: Wire, defect: unknown): void {
    this.crashing = { defect }
    try { this.receive(wire) } finally { this.crashing = undefined }
  }
  private crashing: { readonly defect: unknown } | undefined = undefined
  /** Process one wire addressed to this actor. */
  receive(wire: Wire): void {
    switch (wire.t) {
      case "init": return // the constructor argument was used when the host started
      case "invoke": {
        // decode first: an argument that does not decode is a defect, and the call ends interrupted
        let message: AnyMessage
        // (an invoke with no argument at all is one left out, sent by a caller that has not this definition, Golem's
        // waiter of another component, say: written here as this method's Schema writes undefined, decision 258)
        const argument = Object.hasOwn(wire, "argument") || !Object.hasOwn(this.impl.definition.methods, wire.method) ? wire.argument
          : (() => { try { return toJson(methodOf(this.impl.definition, wire.method).schemas.argument, undefined) } catch { return undefined } })()
        // (ticket 13: a method the definition no longer has, or an argument its Schema does not read, one sent by other
        // code or kept across a deploy, ends the invocation `Unavailable`)
        // (refused before any of its handler runs: it did not run; its end counts no elements, decision 462)
        const refused = (reason: FreeReason) => {
          this.transport.defect(`${showId(this.id)}: an invocation of ${wire.method} ends Unavailable: ${reasonText(reason)}`)
          if (wire.replyTo.kind !== "void") this.transport.send(wire.replyTo, { t: "end", handle: wire.handle, exit: unavailableExit("actor", this.id.actor, reason, false), toCaller: true, count: 0 })
        }
        if (!Object.hasOwn(this.impl.definition.methods, wire.method)) return refused({ _tag: "NoSuchMethod", method: wire.method })
        try { message = this.engine.messages.decode({ _tag: wire.method, argument }) as AnyMessage }
        catch (e) { return refused({ _tag: "ArgumentUndecodable", method: wire.method, detail: String(e) }) }
        if (this.incoming[wire.handle]) return   // a resent invocation this actor already serves
        // (a call that is one per key, decision 780 (714 for a key its caller gave): a duplicate is answered from the
        // running call or the table, and does not run)
        const scope = wire.scope
        const rk = scope !== undefined ? keptKey(wire.method, wire.key, scope) : undefined
        // (a call with no first send of its caller's, an outside caller's that keeps none, is not refused by the
        // watermark: past the window it runs again, as a new call)
        const sent = wire.sent ?? this.transport.now()
        if (rk !== undefined && this.retried(wire, rk, wire.sent ?? Number.POSITIVE_INFINITY)) return
        this.incoming[wire.handle] = { path: [wire.method, wire.handle], caller: wire.replyTo, ...(rk !== undefined ? { kept: rk } : {}) }
        if (rk !== undefined) Object.defineProperty(this.kept, rk, { value: { handle: wire.handle, sent, elements: [], attached: [] } satisfies Kept, enumerable: true, writable: true, configurable: true })
        return this.process({ _tag: "Invoked", message, handle: { id: wire.handle }, idempotencyKey: wire.key }, wire.key)
      }
      case "element": {
        if (wire.toCaller) {
          const o = this.outgoing[wire.handle]
          if (!o) return
          const admitted = this.admitRun(wire.handle, o, wire)
          if (admitted === "drop") return
          if (admitted === "lost") return this.lost(wire.handle, o)
          const heard = (encoded: unknown, at: Outgoing) => {
            const value = this.decoded(() => decodeWith(this.target(at).schemas.emits, encoded), `an element of ${at.request.name}`)
            // (ticket 13: an answer this code cannot read ends the request `Unavailable`, and its callee is let go)
            if (value === BAD) return this.unreadable(wire.handle, at, { _tag: "ElementUndecodable", from: "callee", method: at.request.name, detail: this.bad })
            this.process({ _tag: "Element", path: at.path, value: value })
          }
          // (every element toward its caller carries its index: one without is a sender's defect, not heard)
          if (wire.i === undefined) return this.transport.defect(`${showId(this.id)}: an element of ${o.request.name} toward its caller without its index in its stream (decision 462)`)
          // (in order, each index once: one ahead of a gap waits for it, one heard or waiting already is a re-send,
          // decision 462)
          const at = this.outgoing[wire.handle] ?? o
          const got = arrive(at.got, wire.i, wire.value)
          if (got === undefined) return
          this.outgoing[wire.handle] = { ...at, got: got.state }
          // (a handler may end the request, or an element it cannot read: what it would have heard next goes with it)
          for (const v of got.ready) { const now = own(this.outgoing, wire.handle); if (now === undefined) return; heard(v, now) }
          // (the element its held end waited for: the end follows it)
          const now = own(this.outgoing, wire.handle)
          if (now?.held !== undefined && heardAll(now.got, now.held.count)) return this.closeRequest(wire.handle, now, now.held.exit)
          return
        }
        const i = this.incoming[wire.handle]
        if (!i) return
        const value = this.decoded(() => decodeWith(this.method(i).schemas.receives, wire.value), `an element sent to ${i.path[0]}`)
        if (value === BAD) {
          // (ticket 13: an element this code cannot read ends the invocation `Unavailable` for its caller, and here as
          // its caller's going away ends it)
          delete this.incoming[wire.handle]
          this.answer(wire.handle, i, { t: "end", handle: wire.handle, exit: unavailableExit("actor", this.id.actor, { _tag: "ElementUndecodable", from: "caller", method: String(i.path[0]), detail: this.bad }, true), toCaller: true }, i.caller.kind !== "void")
          return this.process({ _tag: "Closed", path: i.path })
        }
        return this.process({ _tag: "Element", path: i.path, value })
      }
      case "end": {
        if (wire.toCaller) {
          const o = this.outgoing[wire.handle]
          if (!o) return
          const admitted = this.admitRun(wire.handle, o, wire)
          if (admitted === "drop") return
          if (admitted === "lost") return this.lost(wire.handle, o)
          // an end that arrived before elements it counts is held, until they are heard (decision 462); a second copy of
          // one held is the same end
          const at = this.outgoing[wire.handle] ?? o
          if (at.held !== undefined) return
          // (its run, if none was heard yet, becomes the one heard: a later run's answer is then that run lost, 411)
          if (wire.count !== undefined && !heardAll(at.got, wire.count)) {
            this.outgoing[wire.handle] = { ...at, held: { ...(wire.exit !== undefined ? { exit: wire.exit } : {}), count: wire.count }, ...(at.heard === undefined && wire.run !== undefined ? { heard: wire.run, runs: Math.max(at.runs ?? 1, wire.run) } : {}) }
            return
          }
          return this.closeRequest(wire.handle, at, wire.exit)
        }
        const i = this.incoming[wire.handle]
        // (a retry attached to a kept call, going away: decision 714)
        if (!i) return this.retryLeft(wire.handle)
        return this.callerLeft(wire.handle, i)
      }
      case "call": return this.transport.defect(`${showId(this.id)}: a function call reached an actor`)
    }
  }

  /** One turn, then the `Opened` turns of the requests it made (ahead of anything else). */
  /** The time processing an input began: every sleep it starts counts from it, so two set in one go end by their lengths alone,
   *  whichever millisecond the clock reached between them. */
  private processNow: number | undefined
  /** The openings this processing still holds: a turn within it (a creation answered as it begins) joins them, so a
   *  request it makes supersedes, and a node it removes purges, those of this processing, not of one of its own. */
  private processOpened: Array<Opening> | undefined
  private process(input: ActorIn, turnKey?: string): void {
    if (this.processOpened !== undefined) return this.turnOnce(input, turnKey, this.processOpened)
    this.processNow = this.transport.now()
    try { this.processOnce(input, turnKey) } finally { this.processNow = undefined; this.processOpened = undefined }
  }
  private processOnce(input: ActorIn, turnKey?: string): void {
    const opened: Array<Opening> = []
    this.processOpened = opened
    this.turnOnce(input, turnKey, opened)
    while (opened.length > 0) {
      const next = opened.shift()!
      // a call goes out before the request's own first turn, which may already send it
      // elements; a creation or a timer completes here, so it begins after that turn
      // (and not at all if the node that made it is gone by then: removed, it holds no request to begin)
      if (next.early && (next.input._tag !== "Opened" || get(this.state, next.input.path) !== undefined)) next.send()
      this.turnOnce(next.input, undefined, opened)
      if (!next.early) next.send()
    }
  }
  /**
   * One turn, atomically: the handlers run and everything the turn sends is
   * encoded before any of it takes effect, so a handler that throws (or a
   * value that does not encode) leaves the actor as it was. Such a turn is
   * a defect: the invocation it belongs to ends as interrupted (spec §7).
   */
  private turnOnce(input: ActorIn, turnKey: string | undefined, opened: Array<Opening>): void {
    let plan: ReturnType<ActorHost["plan"]>
    try {
      // (a turn its provider says crashed outside this host, `receiveCrashed`: its first turn crashes with that defect)
      const crash = this.crashing
      if (crash !== undefined) { this.crashing = undefined; throw crash.defect }
      plan = this.plan(input, turnKey)
    } catch (e) { return this.crashed(input, e, opened) }
    if (plan === undefined) return
    this.state = plan.state
    this.turn++
    for (const act of plan.acts) act()
    // a request still waiting to open whose maker this turn removed (a mode replaced, an invocation ended) never
    // opens, nor is sent: a node at its path now is another one, which did not make it
    for (let i = opened.length - 1; i >= 0; i--) {
      const q = opened[i]!.input
      // (and a request mode whose placeholder this turn removed: another mode was entered)
      if (q._tag !== "Opened") continue
      const place = this.engine.isModes(q.path, q.slot) ? [...q.path, q.slot, q.key] : q.path
      if (plan.removed.some((p) => under(place, p))) { opened.splice(i, 1); delete this.outgoing[q.handle.id] }
    }
    // a request for a place another request still waiting to open holds (a mode entered again, a
    // `one` called again) supersedes it: the older one never opens, and is never sent. Its maker hears it, interrupted,
    // in its place in the queue (a `one`'s or a `Call.many` key's: every request gets one response; a mode's
    // placeholder is no request, decision 385)
    for (const o of plan.opened) {
      const i = opened.findIndex((q) => samePlace(q.input, o.input))
      if (i >= 0) {
        const old = opened[i]!.input as Extract<ActorIn, { _tag: "Opened" }>
        delete this.outgoing[old.handle.id]
        if (this.engine.isModes(old.path, old.slot)) opened.splice(i, 1)
        else opened.splice(i, 1, { input: { _tag: "Dropped", path: old.path, slot: old.slot, key: old.key }, send: () => {}, early: false })
      }
      opened.push(o)
    }
  }
  private plan(input: ActorIn, turnKey: string | undefined): { state: NodeState; acts: Array<() => void>; opened: Array<Opening>; removed: ReadonlyArray<Path> } | undefined {
    const ops = this.engine.decide(this.state, input)
    if (ops === undefined) return undefined
    const pre = this.state
    const state = this.engine.evolve(ops, pre)
    // the new state must encode (as every snapshot does): one that does not is a crash, before anything commits
    this.engine.snapshot(state)
    // and so must the turn's ops (a node's end its Schema refuses, say), as TestRuntime encodes them, decision 264
    for (const op of ops) this.engine.encode(op)
    const turn = this.turn + 1
    let nth = 0
    // a request's key: from its invocation's key and how many requests that invocation made
    // before it (the same call, retried with the same key, makes the same keys), or else
    // from the turn (a one-turn method's key, or the actor's id)
    const made: Record<string, number> = {}
    // the key, and what else names the handle: a request keyed by its turn carries the turn's
    // number too (a one-turn method retried with the same key makes the same keys, but its
    // requests must not take the handles of the first attempt's, still open)
    // (and whether the request is one per key at its callee, decision 780: its key derives from a key that is one per
    // key itself (an invocation's that is, or the turn's of one), or from this actor's turn, which a turn's rerun after
    // a crash numbers again; one derived from an implementation's own key, passed on, is not: two calls under it run)
    // (and from the method invoked: a key its caller gave is one per (actor, method, key), decision 714, so two methods
    // invoked with one key make requests of their own keys, never answered as each other's at a callee, ticket 166)
    const turnOnce = input._tag === "Invoked" && own(this.incoming, input.handle.id)?.kept !== undefined
    const turnMethod = input._tag === "Invoked" ? input.message._tag : ""
    const keyFor = (path: Path): readonly [string, ReadonlyArray<string>, boolean] => {
      const ikey = ikeyAt(state, path)
      const i = path.length >= 2 ? own(this.incoming, path[1]!) : undefined
      if (ikey === undefined || !i || i.path[0] !== path[0]) return turnKey !== undefined ? [derive(turnKey, turnMethod, "turn", nth++), [`turn:${turn}`], turnOnce] : [derive(`actor:${showId(this.id)}`, turn, nth++), [], true]
      const n = made[path[1]!] ?? i.made ?? 0
      made[path[1]!] = n + 1
      return [derive(ikey, path[0]!, "request", n), [], i.kept !== undefined]
    }
    const acts: Array<() => void> = []
    const opened: Array<Opening> = []
    // (each element toward a caller numbered in its stream, and each end counting them: decision 462; kept on the
    // invocation only as the turn commits, so a turn that crashes numbers nothing)
    const emitted: Record<string, number> = {}
    const emittedOn = (handle: string): number => emitted[handle] ?? own(this.incoming, handle)?.emitted ?? 0
    for (const o of this.engine.outputs(pre, ops)) {
      switch (o._tag) {
        case "Send": {
          const toCaller = o.toCaller !== false && (o.toCaller === true || own(this.outgoing, o.to.id) === undefined) && own(this.incoming, o.to.id) !== undefined
          const n = toCaller ? emittedOn(o.to.id) : undefined
          const act = this.elementOn(o.to.id, o.value, o.toCaller, n)
          if (act) { acts.push(act); if (n !== undefined) emitted[o.to.id] = n + 1 }
          break
        }
        case "End": { const act = this.endOn(o.handle.id, o.exit, o.toCaller, emittedOn(o.handle.id)); if (act) acts.push(act); break }
        case "Defect": { const m = `${showId(this.id)}: ${o.message}`; acts.push(() => this.transport.defect(m)); break }
        case "Request": {
          const [key, salt, once] = keyFor(o.path)
          // the handle names this request among the callee's invocations: unique to this
          // caller and to the node that makes it (two callers, or two invocations of one
          // caller, may share a key), and deterministic (replay derives it again)
          const handle = derive(key, showId(this.id), ...salt, ...o.path)
          const callee = addressOf(o.request)
          const target = this.engine.targetAt([...o.path, o.slot, o.key ?? "_"]) ?? this.engine.targetAt([...o.path, o.slot, o.key ?? ""])
          // a triggered request has no child: its argument goes through the Schema its client knew (a function's,
          // an argument id's definition's method), else as the plain JSON value it is (none is null, as a void argument
          // encodes); one that does not encode is a defect, and only that request is dropped
          let argument: unknown
          try {
            const schema = target?.schemas.argument ?? o.request.argumentSchema
            argument = schema ? encodeWith(schema, o.request.argument) : JSON.parse(JSON.stringify(o.request.argument ?? null))
          } catch (e) {
            if (!o.trigger) throw e
            const m = `${showId(this.id)}: a triggered ${o.request.name}'s argument does not encode: ${String(e)}`
            acts.push(() => this.transport.defect(m)); break
          }
          const { argumentSchema: _s, ...request } = o.request
          void _s
          // (a request one per key: scoped by this actor, first sent now, decision 780; a function call too, decision 815)
          const keyedAs = once && !core(o.request) ? { scope: showId(this.id), sent: this.processNow ?? this.transport.now() } : undefined
          const wire: Wire = callee.kind === "actor"
            ? { t: "invoke", handle, method: o.request.name, argument, key, replyTo: this.self, ...keyedAs }
            : { t: "call", handle, name: o.request.name, argument, key, replyTo: this.self, by: this.id.actor, ...keyedAs }
          if (o.trigger) {
            // Shem's own requests are answered here, not sent: a triggered creation creates (its id dropped),
            // a triggered sleep is nothing
            if (o.request.owner === "" && o.request.name.startsWith("create:")) {
              const actor = o.request.name.slice("create:".length)
              acts.push(() => this.transport.send({ kind: "actor", actor, key: `create:${handle}` }, { t: "init", argument }))
              break
            }
            if (core(o.request)) break
            const w = { ...wire, replyTo: { kind: "void" } } as Wire; acts.push(() => this.transport.send(callee, w)); break
          }
          const keyIn = o.key ?? handle
          acts.push(() => { this.outgoing[handle] = { path: [...o.path, o.slot, keyIn], callee, request: { ...request, argument }, key, ...keyedAs } })
          opened.push({
            input: { _tag: "Opened", path: o.path, slot: o.slot, key: keyIn, handle: { id: handle }, argument: o.request.argument },
            send: () => this.begin(handle, callee, wire, o.request),
            early: !core(o.request)
          })
          break
        }
      }
    }
    for (const [handle, n] of Object.entries(made)) acts.push(() => { const i = this.incoming[handle]; if (i) i.made = n })
    // (before the turn's sends: an end deletes its invocation)
    for (const [handle, n] of Object.entries(emitted)) acts.unshift(() => { const i = this.incoming[handle]; if (i) i.emitted = n })
    return { state, acts, opened, removed: ops.flatMap((op) => op.k === "del" ? [op.path] : []) }
  }
  /**
   * A turn crashed: report it and remove what it belonged to, running no
   * handler (spec §7): its invocation (or, at the actor's root, the child
   * the input was about), with every open invocation in that subtree
   * interrupted, including requests made but not yet opened.
   */
  private crashed(input: ActorIn, e: unknown, opened: Array<Opening>): void {
    this.transport.defect(defectReport(`${showId(this.id)} ${turnMethodOf(input)}`, e instanceof Error ? e.stack ?? e.message : String(e)))
    if (input._tag === "Invoked") {
      const i = this.incoming[input.handle.id]
      if (i) { delete this.incoming[input.handle.id]; this.answer(input.handle.id, i, { t: "end", handle: input.handle.id, exit: INTERRUPT, toCaller: true, count: i.emitted ?? 0 }) }
      return
    }
    // a forced removal that crashed (it runs no handler, but what it holds might not encode): the node goes all the
    // same, its state dropped with no turn, and what it held is told below; never left in the tree (adversarial pass 78)
    if (input._tag === "Remove") {
      if (input.path.length === 0 || !get(this.state, input.path)) return
      this.state = this.engine.evolve([{ k: "del", path: input.path }], this.state)
      const rp = input.path, gone = (path: Path) => rp.length <= path.length && rp.every((x, n) => path[n] === x)
      for (let i = opened.length - 1; i >= 0; i--) {
        const q = opened[i]!.input
        if (q._tag === "Opened" && gone([...q.path, q.slot, q.key])) { opened.splice(i, 1); delete this.outgoing[q.handle.id] }
      }
      for (const [handle, i] of Object.entries(this.incoming)) {
        if (!gone(i.path)) continue
        delete this.incoming[handle]
        this.answer(handle, i, { t: "end", handle, exit: INTERRUPT, toCaller: true, count: i.emitted ?? 0 })
      }
      for (const [handle, o] of Object.entries(this.outgoing)) {
        if (!gone(o.path)) continue
        delete this.outgoing[handle]
        this.release(handle, o)
      }
      return
    }
    // a start that crashed: the actor begins without it (its invocations still reach it)
    if (input._tag === "Began") { this.state = { ...this.state, started: true }; return }
    // ... so does one whose start runs in a linked child's opening turn (the actor starts once its
    // linked children have): that request is interrupted below, and the actor begins without it
    if (input._tag === "Opened" && input.path.length === 0 && !this.state.started) this.state = { ...this.state, started: true }
    const p = input.path
    // the invocation the input belongs to, or (at the root) the child it was about
    const target: Path | undefined = p.length >= 2 && own(this.incoming, p[1]!)?.path[0] === p[0] ? p.slice(0, 2)
      // (or the node an opening turn crashed in, not yet begun, below the root: it goes, and its request with it,
      // decision 259)
      : p.length > 0 && (input._tag !== "Opened" || get(this.state, p)?.started === false) ? p : undefined
    if (target) {
      const incoming = Object.entries(this.incoming).find(([, i]) => i.path[0] === target[0] && i.path[1] === target[1] && target.length === 2)
      this.turnOnce({ _tag: "Remove", path: target }, undefined, opened)
      // an invocation removed without reaching its caller (it is no longer in the tree) is ended here
      if (incoming && this.incoming[incoming[0]]) { const now = this.incoming[incoming[0]]!; delete this.incoming[incoming[0]]; this.answer(incoming[0], now, { t: "end", handle: incoming[0], exit: INTERRUPT, toCaller: true, count: now.emitted ?? incoming[1].emitted ?? 0 }) }
    }
    // requests under it that were sent but never opened (their opening turn crashed)
    const under = (path: Path) => target !== undefined && target.every((x, n) => path[n] === x)
    for (const [handle, o] of Object.entries(this.outgoing)) {
      if (!under(o.path) && !(input._tag === "Opened" && handle === input.handle.id)) continue
      delete this.outgoing[handle]
      // (Shem's own, a creation or a sleep, is no call: nothing runs to interrupt, so nothing is sent)
      this.release(handle, o)
    }
  }
  /**
   * What goes toward the caller of invocation `handle` (an element, or its end): to its caller (unless `direct` is
   * false), and, for a call kept by its caller's key (decision 714), into its record and to each retry attached to it,
   * under the retry's handle. Its end sets the record's deadline, after which a same-key call runs again.
   */
  private answer(handle: string, i: Incoming, w: Wire, direct = true): void {
    if (direct) this.transport.send(i.caller, w)
    const r = i.kept === undefined ? undefined : own(this.kept, i.kept)
    if (r === undefined || r.handle !== handle) return
    if (w.t === "element") r.elements.push(w.value)
    for (const a of r.attached) this.transport.send(a.caller, { ...w, handle: a.handle } as Wire)
    if (w.t === "end") this.ended(i.kept!, r, w.exit ?? INTERRUPT, w.count ?? r.elements.length)
  }
  /** A running call's end (decision 780): it leaves the running calls for the table, elements and end (as `ran`, an
   *  entry too large to keep), in the commit of the turn that ends it. */
  private ended(rk: string, r: Kept, exit: Exit, count: number): void {
    delete this.kept[rk]
    const end = JSON.stringify({ elements: r.elements, exit, count } satisfies Ended)
    const bounds = this.transport.tableBounds?.() ?? DEFAULT_TABLE_BOUNDS
    this.table = record(this.table, bounds, rk, r.sent, keptOf(bounds, end))
  }
  /**
   * A call that is one per key (decision 780; 714 for a key its caller gave), `rk` its key in the table, first sent at
   * `sent`: while a call with its key runs, this one attaches to it, hearing what it emitted so far and then the rest;
   * once one has ended, it hears the table's kept elements and end, or, when the table cannot confirm (an end too large
   * to keep, or a key the table may have evicted: first sent at or below its watermark), an `Unconfirmed` end. Nothing
   * runs. False: a key the table has never held, first sent after its watermark: it runs.
   */
  private retried(wire: Extract<Wire, { t: "invoke" }>, rk: string, sent: number): boolean {
    const to = wire.replyTo, handle = wire.handle
    const r = own(this.kept, rk)
    if (r !== undefined) {
      if (r.handle === handle) return false
      if (r.attached.some((a) => a.handle === handle)) return true   // a retry re-sent
      r.elements.forEach((value, i) => this.transport.send(to, { t: "element", handle, value, toCaller: true, i }))
      r.attached.push({ handle, caller: to })
      return true
    }
    const found = lookup(this.table, rk, sent)
    if (found.tag === "new") return false
    if (to.kind === "void") return true
    if (found.tag === "kept") {
      const e = JSON.parse(found.end) as Ended
      e.elements.forEach((value, i) => this.transport.send(to, { t: "element", handle, value, toCaller: true, i }))
      this.transport.send(to, { t: "end", handle, exit: e.exit, toCaller: true, count: e.count })
      return true
    }
    const why = found.why === "evicted" ? "its key may have run: it is older than the oldest call its actor still holds by key"
      : "it ran, and its end was too large for its actor to keep"
    this.transport.send(to, { t: "end", handle, exit: unconfirmedExit("actor", this.id.actor, why), toCaller: true, count: 0 })
    return true
  }
  /**
   * The caller of invocation `handle` went away: the invocation is interrupted, unless it is a kept call with retries
   * attached (decision 714), which runs on for them. A kept call interrupted so is kept, interrupted: a retry hears
   * that, and does not run it again.
   */
  private callerLeft(handle: string, i: Incoming): void {
    const r = i.kept === undefined ? undefined : own(this.kept, i.kept)
    const mine = r !== undefined && r.handle === handle ? r : undefined
    if (mine !== undefined && mine.attached.length > 0) { this.incoming[handle] = { ...i, caller: { kind: "void" }, left: true }; return }
    delete this.incoming[handle]
    this.process({ _tag: "Closed", path: i.path })
    if (mine !== undefined) this.ended(i.kept!, mine, INTERRUPT, i.emitted ?? mine.elements.length)
  }
  /** A retry attached to a kept call went away (decision 714): it hears nothing more; the call, if its first caller
   *  went too and no retry is left, is interrupted, as a call whose caller goes away is. */
  private retryLeft(handle: string): void {
    for (const r of Object.values(this.kept)) {
      const at = r.attached.findIndex((a) => a.handle === handle)
      if (at < 0) continue
      r.attached.splice(at, 1)
      const first = own(this.incoming, r.handle)
      if (r.attached.length === 0 && first?.left === true) this.callerLeft(r.handle, first)
      return
    }
  }
  /** A request this actor no longer waits for: a call is ended at its callee; a sleep's timer is dropped. */
  private release(handle: string, o: Outgoing): void {
    if (!core(o.request)) this.transport.send(o.callee, { t: "end", handle, toCaller: false })
    else if (o.request.name === "shem.sleep") this.transport.cancel?.(this.self, handle)
  }
  /** Start a request: creation and timers are handled here; the rest go out. */
  private begin(handle: string, callee: Address, wire: Wire, request: Request): void {
    if (!this.outgoing[handle]) return // the requesting node was removed meanwhile
    if (request.owner === "" && request.name.startsWith("create:")) {
      const actor = request.name.slice("create:".length)
      const id = { actor, key: `create:${handle}` }
      this.transport.send({ kind: "actor", actor, key: id.key }, { t: "init", argument: (wire as { argument: unknown }).argument }) // encoded
      return this.receive({ t: "end", handle, exit: { _tag: "Success", value: id }, toCaller: true }) // ids encode as themselves
    }
    if (request.owner === "" && request.name === "shem.sleep") {
      const millis = (request.argument as { millis: number }).millis
      // a sleep ending past what every platform's timers reach (Cloudflare's alarms stop in 2189) never
      // ends: it is never scheduled (Infinity included, which no store can keep)
      const at = (this.processNow ?? this.transport.now()) + (millis > 0 ? millis : 0)
      if (!(at < LAST_TIMER)) return
      return this.transport.schedule(this.self, { t: "end", handle, exit: { _tag: "Success", value: encodeWith(Schema.Void, undefined) }, toCaller: true }, at)
    }
    this.transport.send(callee, wire)
  }
  /** An element on `handle`, encoded now and sent when the turn commits. */
  // (by the side the engine names; a call to my own actor holds one handle as both caller and callee)
  // (`index`: an element toward its caller, its index in its stream, decision 462)
  private elementOn(handle: string, value: unknown, toCaller?: boolean, index?: number): (() => void) | undefined {
    const o = toCaller === true ? undefined : this.outgoing[handle]
    if (o) { const w: Wire = { t: "element", handle, value: encodeWith(this.target(o).schemas.receives, value), toCaller: false }; return () => { if (this.outgoing[handle]) this.transport.send(o.callee, w) } }
    const i = toCaller === false ? undefined : this.incoming[handle]
    if (i) { const w: Wire = { t: "element", handle, value: encodeWith(this.method(i).schemas.emits, value), toCaller: true, ...(index !== undefined ? { i: index } : {}) }; return () => { const now = this.incoming[handle]; if (now) this.answer(handle, now, w) } }
    return undefined
  }
  /** The end of `handle`, encoded now and sent when the turn commits (`count`: toward its caller, how many elements its
   *  invocation emitted, decision 462). */
  private endOn(handle: string, exit: Exit, toCaller?: boolean, count?: number): (() => void) | undefined {
    const i = toCaller === false ? undefined : this.incoming[handle]
    if (i) { const w: Wire = { t: "end", handle, exit: mapExit(exit, this.method(i).schemas, encodeWith), toCaller: true, count: count ?? i.emitted ?? 0 }; return () => { const now = this.incoming[handle]; if (now) { delete this.incoming[handle]; this.answer(handle, now, w) } } }
    const o = toCaller === true ? undefined : this.outgoing[handle]
    if (o) return () => { if (this.outgoing[handle]) { delete this.outgoing[handle]; this.release(handle, o) } }
    return undefined
  }
}

/** The Schemas of a method this actor serves. */
export const methodOf = (d: ActorDefinitionBase<any, any, any>, name: string): Definition<Signature> =>
  (d.methods as Record<string, Definition<Signature>>)[name]!
const encodeWith = toJson
const decodeWith = fromJson
import { fromJson, toJson } from "./json.js"
/** An exit's value or error through the given Schemas. */
export const mapExit = (exit: Exit, sc: { readonly result: Schema.Top; readonly error: Schema.Top }, f: (s: Schema.Top, v: unknown) => unknown): Exit =>
  exit._tag === "Success" ? { _tag: "Success", value: f(sc.result, exit.value) } : exit._tag === "Failure" ? { _tag: "Failure", error: f(sc.error, exit.error) } : exit

/** Whose answer a request hears: an actor type's or a function's (as `Unavailable` names it). */
const calleeKind = (o: Outgoing): "actor" | "function" => o.callee.kind === "function" ? "function" : "actor"
const calleeName = (o: Outgoing): string => o.callee.kind === "function" ? o.callee.name : o.callee.kind === "actor" ? o.callee.actor : o.request.name

/** The address a request goes to. */
/** A core request (a timer, a creation): the provider completes it, nothing is sent. */
const core = (r: Request): boolean => r.owner === "" && (r.name === "shem.sleep" || r.name.startsWith("create:"))
// (the key as its sender spelled it: the provider delivering it respells it through the callee's definition)
const addressOf = (r: Request): Address =>
  r.owner !== "" ? { kind: "actor", actor: r.to!.actor, key: r.to!.key } : { kind: "function", name: r.name }

/** The idempotency key of the nearest invocation node on `path` (deepest first). */
const ikeyAt = (s: NodeState, path: Path): string | undefined => {
  let n: NodeState | undefined = s, found = s.ikey
  for (let i = 0; i + 1 < path.length && n; i += 2) { n = childOf(n, path[i]!, path[i + 1]!); if (n?.ikey) found = n.ikey }
  return found
}
