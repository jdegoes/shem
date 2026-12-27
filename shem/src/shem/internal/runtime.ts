/**
 * A deterministic test driver (not the production runtime).
 *
 * It holds actor implementations by definition name and running actors by
 * actor id; routes invocations between clients, actors and function
 * implementations; delivers `Opened` ahead of a caller's other messages;
 * provides the `sleep` function (timers); and keeps each actor's log
 * encoded through its Schemas, so `replay` proves the log round-trips.
 *
 * It implements `Actor.create(d)` for every registered `d`: creating an
 * actor is a request whose result is the new actor's id. Argument ids need no
 * driver: an actor with an argument id starts on its first invocation.
 *
 * Function implementations here are synchronous stand-ins (`provide`);
 * providers run functions as Effects (`ShemProvider`). Durability lives in
 * providers, not here.
 */
import type { CallTable, TableBounds } from "./call-table.js"
import { DEFAULT_TABLE_BOUNDS, emptyTable, keptOf, lookup, record } from "./call-table.js"
import { unconfirmedExit } from "./unavailable.js"
import type { ActorDefinitionBase as ActorDefinition, ActorId } from "./actor.js"
import { respelled, showId, idForArgument, argumentOf } from "./actor.js"
import type { ConstructorArgs } from "./actor.js"
import type { Definition, Exit, Fn, Incoming, Outgoing, ReservedName, Signature } from "./function.js"
import type { AnyActorImpl } from "./implement.js"
import { isImplementation } from "./implement.js"
import type { ActorIn, Engine, NodeState, Op, Path, Request } from "./engine.js"
import { childOf, engine, freshNode, get, nodePaths } from "./engine.js"
import { fromJson, toJson } from "./json.js"
import { sizeOf } from "./bounds.js"
import { defectReport, turnMethodOf } from "./defect-report.js"
import type { InOrder } from "./heard.js"
import { arrive, heardAll } from "./heard.js"
import { derive, fresh } from "../Idempotency.js"
/** The idempotency key of the nearest invocation node on `path` (deepest first). */
const ikeyAt = (s: NodeState, path: Path): string | undefined => {
  let n: NodeState | undefined = s, found = s.ikey
  for (let i = 0; i + 1 < path.length && n; i += 2) { n = childOf(n, path[i]!, path[i + 1]!); if (n?.ikey) found = n.ikey }
  return found
}
import type { AnyDef } from "./node.js"
import { Schema } from "effect"
import type { AnyMessage, MessageClient, InvocationPort, MessageOf } from "./forms.js"
import { channelCall, effectCall } from "./forms.js"
import { fingerprint, functionDefinitions, sameFunction } from "./launch.js"
import { reasonText, unavailableExit, type UnavailableReason } from "./unavailable.js"
import { RECEIPT_RETENTION } from "./local.js"

type Party = { readonly kind: "void" } | { readonly kind: "client" } | { readonly kind: "actor"; readonly id: string } | { readonly kind: "function" } | { readonly kind: "timer" }
interface Route { readonly caller: Party; readonly callerPath: Path; readonly callee: Party; readonly calleePath: Path; open: boolean
  /** How many elements its callee emitted toward an actor caller: the next one's index, and the end's count (462). */
  emitted?: number }
const handleId = () => `i-${fresh()}`
/** As the host: timers past what every platform reaches (Cloudflare's alarms stop in 2189) never fire. */
const LAST_TIMER = Date.UTC(2189, 0, 1)
/** A client's call made with a key it gave (decision 714), kept by (actor, method, key): what it emitted, its end once
 *  ended (kept while its actor's table holds it, decision 780), the calls with the same key attached to it while it
 *  runs, and whether its first caller went away while they were (it runs on for them). */
interface Kept { readonly first: string; readonly route: Route; readonly elements: unknown[]; end?: Exit; readonly attached: string[]; firstLeft: boolean }
interface Running { readonly engine: Engine; initial: NodeState; state: NodeState; readonly log: string[]; startedByCrash?: boolean }

export type SyncFunction<Sg extends Signature> = (input: Sg["argument"]) => { readonly ok: true; readonly result: Sg["result"] } | { readonly ok: false; readonly error: Sg["error"] }

/** `T` for one signature, `never` for a union (at runtime the definition is one of its members). */
type OneSig<Sg, T> = [Sg] extends [(Sg extends unknown ? (x: Sg) => void : never) extends (x: infer I) => void ? I : never] ? T : never
/** A signature of Shem's own kind (`Timer.Sleep` is "core", a creation "create"). */
type ShemsOwnKind<Sg> = "kind" extends keyof Sg ? (NonNullable<Sg["kind" & keyof Sg]> extends "core" | "create" ? true : false) : false
type IsUnion<T> = [T] extends [(T extends unknown ? (x: T) => void : never) extends (x: infer I) => void ? I : never] ? false : true
export class Runtime {
  private readonly impls = new Map<string, AnyDef & { definition: ActorDefinition<string, unknown, unknown> }>()
  private readonly running = new Map<string, Running>()
  private readonly functions = new Map<string, SyncFunction<any>>()
  /** The definition each function implementation was provided for, by name. */
  private readonly functionDefs = new Map<string, Definition<Signature>>()
  readonly routes = new Map<string, Route>()
  readonly inbox: string[] = []
  readonly defects: string[] = []
  readonly dropped: string[] = []
  readonly timers = new Map<string, number>()
  private readonly listeners = new Map<string, { readonly element: (v: unknown) => void; readonly end: (exit: Exit) => void }>()
  // (`call`: a function call waiting its turn, as a provider's call wire waits in its queue: no actor's input)
  // (`n`: toward a caller, an element's index in its stream, or an end's count of the elements before it, decision 462)
  private readonly queue: { to: string; message: ActorIn; guard?: string; n?: number; call?: () => void }[] = []
  /** By request handle, the indices of its elements its caller has heard, and its end, held until they are in (462). */
  private readonly heardOn = new Map<string, { heard?: InOrder<ActorIn>; held?: { readonly to: string; readonly message: ActorIn } }>()
  private created = 0
  now = 0
  /** The bounds of each actor's table of calls made with a key their caller gave (decision 780), as a provider's
   *  (`ShemProvider.CallTableBounds`): an ended call is kept while its actor's table holds it, by count and bytes. */
  callTableBounds: TableBounds = DEFAULT_TABLE_BOUNDS
  /** Each actor's table (`call-table.ts`), by actor; its entries' keys are those of `kept`. */
  private readonly tables = new Map<string, CallTable>()
  /** The calls kept by their callers' keys, by (actor, method, key); the kept call of each first handle; of each
   *  attached one. */
  private readonly kept = new Map<string, Kept>()
  private readonly keptOf = new Map<string, string>()
  private readonly attachedTo = new Map<string, string>()

  /** Make an actor implementation available. */
  /** An implementation `Actor.implement` made (of the definition it names), as `ShemProvider.host` takes. */
  // (a relabelled one, `{ ...a, definition: B }`, is refused when registered: the runtime keeps no actor
  // types in its types to check it against, and a conditional here would stop a generic helper's)
  register(impl: AnyActorImpl): this {
    if (!isImplementation(impl)) throw new Error(`TestRuntime.register: ${impl.definition?.name ?? "this"} is not an implementation Actor.implement made of the definition it names`)
    // (another implementation of a registered type would never run: refused, as a provider's `host` refuses it)
    const already = this.impls.get(impl.definition.name)
    if (already !== undefined && (already as unknown) !== impl) throw new Error(`TestRuntime.register: the actor type ${impl.definition.name} is already registered, by another implementation`)
    // (a function it requests provided from another definition of the name is refused, as a provider's `host` refuses
    // it when its Layer is built; pass 119: the implementation ran on the other definition's argument)
    for (const [name, ds] of functionDefinitions(impl)) {
      const provided = this.functionDefs.get(name)
      if (provided !== undefined) for (const d of ds) this.sameFunctionHere("register", provided, d)
    }
    this.impls.set(impl.definition.name, impl as never); return this
  }
  /** Supply a synchronous function implementation (tests; `Fn.implement` makes Layers for the Effect driver). */
  // (a definition typed by a union signature is one of them at runtime: none of these take one)
  // (not Shem's own, `Timer.Sleep` or a creation, which the runtime answers itself: as `Fn.implement`, an
  // overload a helper generic over a name, or `Fn<any>`, does not take; refused when run)
  // (and by kind, `core` or `create`, which a helper generic only over a name still has decided)
  provide<Sg extends Signature & { readonly name: `shem.${string}` | `create:${string}` }>(f: Fn<Sg> & (0 extends 1 & Sg ? never : unknown), run: never): this
  provide<Sg extends Signature>(f: Fn<Sg> & (ShemsOwnKind<Sg> extends true ? ReservedName<Sg["name"]> : unknown), run: OneSig<Sg, SyncFunction<Sg>>): this
  provide<Sg extends Signature>(f: Fn<Sg>, run: unknown): this {
    if (/^(shem\.|create:)/.test(String(f.name))) throw new Error(`TestRuntime.provide: ${String(f.name)} is Shem's own (the runtime answers it itself), so an implementation would never run`)
    // (the same check from this side: a registered actor requesting another definition of the name)
    for (const impl of this.impls.values()) for (const d of functionDefinitions(impl as never).get(f.name) ?? []) this.sameFunctionHere("provide", f as never, d)
    this.functions.set(f.name, run as never); this.functionDefs.set(f.name, f as never); return this
  }
  private sameFunctionHere(where: string, provided: Definition<Signature>, requested: Definition<Signature>): void {
    try { sameFunction({ definition: provided, call: () => { throw new Error("unreachable") } }, requested) } catch (e) { throw new Error(`TestRuntime.${where}: ${(e as Error).message}`) }
  }
  /** The registered implementation's definition is `d` (or one of the same meaning), as a provider's clients require
   *  (`sameDefinition` in launch.ts): another definition of the name would encode with its Schemas and read the
   *  answers as its own types (pass 118: a `string` result arrived as the registered definition's number). */
  private sameDefinition(where: string, d: ActorDefinition<any, any, any>): void {
    const registered = this.impls.get(d.name)?.definition
    if (registered !== undefined && registered !== d && fingerprint(registered as never) !== fingerprint(d as never))
      throw new Error(`TestRuntime.${where}: the actor type ${d.name} registered here was built from a different definition`)
  }
  /** The same for one method's definition, as `invoke` takes it. */
  private sameMethod(m: Definition<Signature>): void {
    const registered = (this.impls.get(m.owner)?.definition.methods as Record<string, Definition<Signature>> | undefined)
    if (registered === undefined) return
    const r = Object.hasOwn(registered, m.name) ? registered[m.name] : undefined
    if (r === undefined || (r !== m && fingerprint(r as never) !== fingerprint(m as never)))
      throw new Error(`TestRuntime.invoke: the method ${m.owner}.${m.name} is not the registered definition's`)
  }
  /** A client creates an actor (in production: an Effect needing the runtime). */
  // (per member of a definition typed as a union, as `Actor.create`: an argument fitting each)
  create<D extends ActorDefinition<any, any, any>>(d: D): (...argument: ConstructorArgs<D>) => ActorId<D["name"], D> {
    this.sameDefinition("create", d)
    return (...argument) => {
      // (again when used: an implementation registered after the constructor was taken, pass 119)
      this.sameDefinition("create", d)
      // (through the constructor's Schema, as a provider's `create` encodes it and the host decodes it; one
      // that does not encode throws here, as there)
      const cs = (this.impls.get(d.name)?.definition ?? d).constructorSchema
      // (a created actor that cannot start still has its id, as on a provider: its calls end interrupted)
      return (this.make(d.name, fromJson(cs, toJson(cs, argument[0]))) ?? this.refusedCreation(d.name)) as never
    }
  }
  /** Created ids whose actors could not start: their calls end interrupted. */
  private readonly refused = new Set<string>()
  private refusedCreation(actor: string): ActorId<string> {
    const id = { actor, key: `create:${fresh()}` } as ActorId<string>
    this.refused.add(showId(id))
    return id
  }
  private make(name: string, input: unknown): ActorId<string> | undefined {
    const id = { actor: name, key: `create:${fresh()}` } as ActorId<string>
    return this.start(id, input) ? id : undefined
  }
  private start(id: ActorId<string>, input: unknown): boolean {
    const impl = this.impls.get(id.actor)
    if (!impl) throw new Error(`no implementation registered for ${id.actor}`)
    // not yet started: its first delivery is `Began` (its `on.start`, its linked children), as a provider's host processes it
    // an `init` that throws starts nothing: a defect (the caller hears interruption, as on a provider)
    let initial: NodeState
    try { initial = freshNode(impl, input) } catch (e) { this.defects.push(`${showId(id)}: its init crashed: ${String(e)}`); return false }
    // (an initial state that does not encode is refused, as a provider's host refuses it: a defect, not started)
    const eng = engine(impl, id)
    try { eng.snapshot(initial) } catch (e) { this.defects.push(`${showId(id)}: its initial state does not encode: ${String(e)}`); return false }
    this.running.set(showId(id), { engine: eng, initial, state: initial, log: [] })
    this.deliver(showId(id), { _tag: "Began" }, true)
    return true
  }
  /** Whether an actor of this id runs here (an argument id starts it). */
  private ensure(id: ActorId<string>): boolean {
    if (this.running.has(showId(id))) return true
    if (!id.key.startsWith("arg:")) return false
    const impl = this.impls.get(id.actor)
    if (!impl) return false
    // a key that does not decode starts nothing: a defect, as a provider's (not an exception out of the caller)
    let input: unknown
    try { input = argumentOf(impl.definition, id) } catch (e) { this.defects.push(`${showId(id)}: ${String(e)}`); return false }
    return this.start(id, input)
  }
  /** An id as providers key it: an argument key respelled through its definition (one actor however spelled). */
  private canon(id: ActorId<string>): ActorId<string> {
    const impl = this.impls.get(id.actor)
    return { actor: id.actor, key: respelled(impl?.definition, id.key) } as ActorId<string>
  }

  /** The ids of the actors running here. */
  ids(): ReadonlyArray<ActorId<string>> {
    return [...this.running.keys()].map((k) => ({ actor: k.slice(0, k.indexOf("/")), key: k.slice(k.indexOf("/") + 1) }) as ActorId<string>)
  }
  // (an id that names no running actor, one never created or one whose creation was refused, is said so, not read
  // through as a TypeError)
  private runningAt(id: ActorId<string>) {
    const r = this.running.get(showId(this.canon(id)))
    if (!r) throw new Error(`TestRuntime: no actor ${showId(this.canon(id))} is running here (never created, or its creation was refused)`)
    return r
  }
  state(id: ActorId<string>): NodeState { return this.runningAt(id).state }
  paths(id: ActorId<string>): string[] { return nodePaths(this.state(id)).slice(1).map((p) => p.join("/")) }
  /** Rebuild an actor's state from its encoded log. */
  replay(id: ActorId<string>): NodeState {
    const r = this.runningAt(id)
    const s = r.log.map((line) => (JSON.parse(line) as unknown[]).map(r.engine.decode)).reduce((s, ops) => r.engine.evolve(ops, s), r.initial)
    // (a start that crashed is no logged turn: the actor began without it)
    return r.startedByCrash ? { ...s, started: true } : s
  }

  /** A client invokes a method of an actor. */
  // (a void argument is given, `undefined`: a documented limit, decision 232; leaving it out, typed through a
  // conditional, let a helper generic over the method leave out a required one)
  // (a key given here is the caller's own: the call is one per (actor, method, key) within `receiptRetention`,
  // decision 714, as on every provider)
  invoke<Sg extends Signature>(id: ActorId<Sg["owner"]>, m: Definition<Sg>, input: OneSig<Sg, Sg["argument"]>, idempotencyKey?: string): Outgoing<Sg> {
    this.sameMethod(m as Definition<Signature>)
    return this.invokeFor(id as ActorId<string>, m as Definition<Signature>, input, idempotencyKey, undefined, idempotencyKey !== undefined) as unknown as Outgoing<Sg>
  }
  /**
   * A client calls a function provided here (`provide`), as Effect code calls one through `Fn.client`. A key given
   * here is the caller's own: the call is one per (function, key) in the function's table, kept while the table holds
   * it (`callTableBounds`), as on every provider (decision 815): the same key again before its call has run attaches
   * to it, and after its end hears the kept end (`Unconfirmed` for an end too large to keep), and nothing runs again.
   * With no key, it runs every time. Its outcome is an inbox line (`<handle> = ...`), as `invoke`'s.
   */
  call<Sg extends Signature>(f: Fn<Sg>, input: OneSig<Sg, Sg["argument"]>, idempotencyKey?: string): Outgoing<Sg> {
    const name = String(f.name)
    const run = this.functions.get(name)
    if (run === undefined) throw new Error(`TestRuntime.call: no implementation of ${name} is provided`)
    this.sameFunctionHere("call", this.functionDefs.get(name)!, f as never)
    const h = { id: handleId() } as Outgoing<Sg>
    const sc = (f as Definition<Signature>).schemas
    // (encoded at the caller, as a provider's client encodes it: one its Schema refuses is the caller's defect)
    const argument = fromJson(sc.argument, toJson(sc.argument, input))
    const route: Route = { caller: { kind: "client" }, callerPath: [], callee: { kind: "function" }, calleePath: [name, h.id], open: true }
    const fk = idempotencyKey === undefined ? undefined : JSON.stringify([name, idempotencyKey])
    if (fk !== undefined) {
      const waiting = this.fnWaiting.get(fk)
      if (waiting !== undefined) { waiting.push(h.id); return h }
      const found = lookup(this.fnTables.get(name) ?? emptyTable, fk, Number.POSITIVE_INFINITY)
      if (found.tag === "kept") { this.toClient(h.id, route, { end: (JSON.parse(found.end) as { exit: Exit }).exit }); return h }
      if (found.tag === "unconfirmed") { this.toClient(h.id, route, { end: unconfirmedExit("function", name, "it ran, and its end was too large for its function to keep") }); return h }
      this.fnWaiting.set(fk, [])
    }
    // (it waits its turn in the queue, as an actor's call of it does, then runs and answers)
    this.queue.push({ to: "", message: { _tag: "Began" }, call: () => {
      let exit: Exit
      try {
        const r = run(argument)
        exit = r.ok ? { _tag: "Success", value: r.result } : { _tag: "Failure", error: r.error }
      } catch (e) { this.defects.push(`${name}: a defect: ${String(e)}`); exit = { _tag: "Interrupt" } }
      // (through its Schemas, as a provider's wire carries it)
      if (exit._tag === "Success") exit = { _tag: "Success", value: fromJson(sc.result, toJson(sc.result, exit.value)) }
      else if (exit._tag === "Failure") exit = { _tag: "Failure", error: fromJson(sc.error, toJson(sc.error, exit.error)) }
      const attached = fk === undefined ? [] : this.fnWaiting.get(fk) ?? []
      if (fk !== undefined) {
        this.fnWaiting.delete(fk)
        const b = this.callTableBounds
        this.fnTables.set(name, record(this.fnTables.get(name) ?? emptyTable, b, fk, this.now, keptOf(b, JSON.stringify({ exit }))))
      }
      // (recorded before it is told, as on a provider)
      for (const id of [h.id, ...attached]) this.toClient(id, route, { end: exit })
    } })
    return h
  }
  /** The functions' tables of calls by key their callers gave (`call`), by function; and the calls of a key waiting to
   *  run, with the calls attached to each (decision 815). */
  private readonly fnTables = new Map<string, CallTable>()
  private readonly fnWaiting = new Map<string, Array<string>>()
  /** `invoke`, with the client's listener (a message client's) registered before anything is answered. */
  private invokeFor(id: ActorId<string>, m: Definition<Signature>, input: unknown, idempotencyKey?: string, events?: Parameters<InvocationPort["start"]>[0], keyed = false): Outgoing<Signature> {
    const h = { id: handleId() } as Outgoing<Signature>
    if (events) this.listeners.set(h.id, events)
    id = this.canon(id) as never
    if (!this.ensure(id)) {
      // an actor that could not start (its key, init or initial state refused: a defect): interrupted, as on a provider
      if (this.impls.has(id.actor) && (id.key.startsWith("arg:") || this.refused.has(showId(id)))) {
        const l = this.listeners.get(h.id)
        if (l) { this.listeners.delete(h.id); l.end({ _tag: "Interrupt" }) } else this.inbox.push(`${h.id} interrupted`)
        return h
      }
      throw new Error(`no actor ${showId(id)}`)
    }
    // the argument is encoded at the caller, as a provider's client encodes it: one its Schema refuses is the
    // caller's defect (thrown here), not a crash of the actor's turn
    input = fromJson(m.schemas.argument, toJson(m.schemas.argument, input))
    const kk = keyed && idempotencyKey !== undefined ? JSON.stringify([showId(id), m.name, idempotencyKey]) : undefined
    if (kk !== undefined && this.retried(kk, h.id)) return h
    const route: Route = { caller: { kind: "client" }, callerPath: [], callee: { kind: "actor", id: showId(id) }, calleePath: [m.name, h.id], open: true }
    this.routes.set(h.id, route)
    if (kk !== undefined) { this.kept.set(kk, { first: h.id, route, elements: [], attached: [], firstLeft: false }); this.keptOf.set(h.id, kk) }
    this.deliver(showId(id), { _tag: "Invoked", message: { _tag: m.name, argument: input }, handle: h, idempotencyKey: idempotencyKey ?? fresh() })
    return h
  }
  /**
   * Effect code calling an actor, in message form: each message
   * becomes an invocation, seen as a call (an Effect, or a Channel if the
   * method streams). `Actor.methodClient(D)(client)` gives the method form.
   */
  // (the id's actor type is D's, as `Actor.fromId` requires: an id of unknown type is not one)
  // (none for a definition typed as a union: a message would be checked against either member's)
  messageClient<D extends ActorDefinition<any, any, any>>(d: D, id: ActorId<D["name"]>): IsUnion<D> extends true ? never : MessageClient<MessageOf<D>> {
    this.sameDefinition("messageClient", d)
    return ((m: AnyMessage) => {
      // (again when used: an implementation registered after the client was made would otherwise answer through
      // its own definition, pass 119)
      this.sameDefinition("messageClient", d)
      const method = (d.methods as Record<string, Definition<Signature>>)[m._tag]!
      let h: { id: string } | undefined
      let applied: (() => void) | undefined
      const port: InvocationPort = {
        applies: true,
        size: (v) => sizeOf(toJson(method.schemas.receives, v)),
        start: (events, key, keyed) => {
          applied = events.applied
          h = this.invokeFor(id as never, method as never, m.argument, key, events, keyed === true)
          this.run()
        },
        // (its caller told the element was applied once the queue has delivered it, after it in order, `bounds.ts`)
        send: (v) => { if (h) { this.send(h as never, v as never); const told = applied; if (told !== undefined) this.queue.push({ to: "", message: { _tag: "Began" }, call: told }); this.run() } else applied?.() },
        interrupt: () => { if (h) { this.interrupt(h as never); this.run() } }
      }
      const streams = method.schemas.emits.ast._tag !== "Never" || method.schemas.receives.ast._tag !== "Never"   // (by the AST)
      return streams ? channelCall(port) : effectCall(port)
    }) as never
  }
  // (through the method's `receives`, as a provider's host decodes it; one that does not encode is dropped, a defect)
  send<Sg extends Signature>(h: Outgoing<Sg>, element: OneSig<Sg, Sg["receives"]>): void {
    const r = this.routes.get(h.id)
    let value: unknown = element
    if (r && r.callee.kind === "actor") {
      const actor = r.callee.id.slice(0, r.callee.id.indexOf("/"))
      const m = (this.impls.get(actor)?.definition.methods as Record<string, Definition<Signature>> | undefined)?.[String(r.calleePath[0])]
      if (m) { try { value = fromJson(m.schemas.receives, toJson(m.schemas.receives, element)) } catch (e) { return void this.defects.push(`${h.id}: an element that does not encode: ${String(e)}`) } }
    }
    this.sendFrom({ kind: "client" }, h, value, false)
  }
  interrupt(h: Outgoing<any> | Incoming<any>): void {
    // (a call attached to a kept one, decision 714: it hears nothing more; the kept call, its first caller gone too
    // and no call left attached, is interrupted, and kept so)
    const at = this.attachedTo.get(h.id)
    if (at !== undefined) {
      this.attachedTo.delete(h.id)
      const k = this.kept.get(at)!
      k.attached.splice(k.attached.indexOf(h.id), 1)
      this.toClient(h.id, k.route, { end: { _tag: "Interrupt" } })
      if (k.firstLeft && k.attached.length === 0 && k.end === undefined) { this.keptEnd(k, { _tag: "Interrupt" }); this.endFrom({ kind: "client" }, { id: k.first }, { _tag: "Interrupt" }) }
      return
    }
    // (a kept call whose first caller goes away while others are attached runs on for them; with none, it is
    // interrupted, and kept so: the same key later hears that, as on a provider)
    const kk = this.keptOf.get(h.id), k = kk === undefined ? undefined : this.kept.get(kk)
    if (k !== undefined && k.end === undefined && k.attached.length > 0) { k.firstLeft = true; this.listeners.delete(h.id); return }
    if (k !== undefined && k.end === undefined && this.routes.get(h.id)?.open === true) this.keptEnd(k, { _tag: "Interrupt" })
    this.endFrom({ kind: "client" }, h, { _tag: "Interrupt" })
  }
  /** A call with a key its caller gave, if one with its (actor, method, key) is kept (decision 714): answered by it,
   *  running nothing, with its elements and end, or attached to it while it runs. False: none is kept: it runs. */
  private retried(kk: string, id: string): boolean {
    const k = this.kept.get(kk)
    if (k === undefined) return false
    // (an end too large for the table: it ran, and is unconfirmed, decision 780)
    const actor = (JSON.parse(kk) as Array<string>)[0]!
    if (k.end !== undefined && lookup(this.tables.get(actor) ?? emptyTable, kk, Number.POSITIVE_INFINITY).tag === "unconfirmed") {
      this.toClient(id, k.route, { end: unconfirmedExit("actor", actor.split("/")[0]!, "it ran, and its end was too large for its actor to keep") })
      return true
    }
    for (const value of k.elements) this.toClient(id, k.route, { element: value })
    if (k.end !== undefined) this.toClient(id, k.route, { end: k.end })
    else { k.attached.push(id); this.attachedTo.set(id, kk) }
    return true
  }
  /** A kept call's end: into its actor's table (decision 780), the calls it evicts forgotten; told to every call
   *  attached to it. */
  private keptEnd(k: Kept, exit: Exit): void {
    k.end = exit
    const kk = this.keptOf.get(k.first)
    if (kk !== undefined) {
      const actor = (JSON.parse(kk) as Array<string>)[0]!
      const b = this.callTableBounds
      const t = record(this.tables.get(actor) ?? emptyTable, b, kk, this.now, keptOf(b, JSON.stringify({ elements: k.elements, exit })))
      this.tables.set(actor, t)
      const held = new Set(t.entries.map((e) => e.key))
      for (const [other, o] of this.kept) if (o.end !== undefined && (JSON.parse(other) as Array<string>)[0] === actor && !held.has(other)) { this.kept.delete(other); this.keptOf.delete(o.first) }
    }
    for (const a of k.attached.splice(0)) { this.attachedTo.delete(a); this.toClient(a, k.route, { end: exit }) }
  }
  /** An element or an end toward a client: to its listener, or as an inbox line. */
  private toClient(id: string, r: Route, what: { readonly element: unknown } | { readonly end: Exit }): void {
    const l = this.listeners.get(id)
    if ("element" in what) return l ? l.element(what.element) : void this.inbox.push(`${id} ${this.inboxJson(this.yieldsSchema(r), what.element)}`)
    const exit = what.end
    if (l) { this.listeners.delete(id); return l.end(exit) }
    const sc = this.outcomeSchemas(r)
    this.inbox.push(exit._tag === "Success" ? `${id} = ${this.inboxJson(sc?.result, exit.value)}` : exit._tag === "Failure" ? `${id} ! ${this.inboxJson(sc?.error, exit.error)}` : exit._tag === "Unavailable" ? `${id} unavailable: ${reasonText(exit.reason)}` : `${id} interrupted`)
  }
  // (timer by timer, in due order, the clock at each one's due time: a sleep a fired timer's handler starts
  // is due from then, and fires within the same advance if it falls in it)
  advance(t: number): void {
    const target = this.now + t
    for (;;) {
      let next: number | undefined
      for (const due of this.timers.values()) if (due <= target && (next === undefined || due < next)) next = due
      if (next === undefined) break
      this.now = Math.max(this.now, next)
      // every timer due then ends before anything they cause runs, in the order set, as a provider's due timers are
      // queued together (internal/local.ts `wait`)
      const due = [...this.timers].filter(([, at]) => at === next).map(([id]) => id)
      for (const id of due) { this.timers.delete(id); this.endFrom({ kind: "timer" }, { id }, { _tag: "Success", value: undefined }) }
      this.run()
    }
    this.now = target
    this.run()
  }
  private draining = false
  run(maxDeliveries = 10_000): void {
    if (this.draining) return // re-entered from a synchronous completion: the outer loop drains
    this.draining = true
    try {
      let delivered = 0
      while (this.queue.length > 0) {
        if (++delivered > maxDeliveries) throw new Error("runaway")
        const { to, message, guard, n, call } = this.queue.shift()!
        if (call) { call(); continue }
        // an outcome or element for a request the node no longer holds (replaced since) is not delivered to its replacement
        if (guard !== undefined && (message._tag === "Closed" || message._tag === "Element")) {
          const r = this.running.get(to)
          if (r && get(r.state, message.path)?.handle?.id !== guard) { this.heardOn.delete(guard); continue }
          // (each index once, and the end only once every element it counts is heard: decision 462; an element toward
          // its caller always carries its index, `sendFrom`)
          if (message._tag === "Element" && n === undefined) { this.defects.push(`${to}: an element toward its caller without its index in its stream (decision 462)`); continue }
          if (n !== undefined) {
            const h = this.heardOn.get(guard) ?? {}
            if (message._tag === "Element") {
              // (in order: one ahead of a gap waits for it)
              const got = arrive(h.heard, n, message)
              if (got === undefined) continue
              h.heard = got.state
              this.heardOn.set(guard, h)
              for (const m of got.ready) {
                const r2 = this.running.get(to)
                if (r2 && get(r2.state, m._tag === "Element" ? m.path : message.path)?.handle?.id !== guard) break
                this.process(to, m)
              }
              const held = this.heardOn.get(guard)?.held
              if (held && heardAll(h.heard, (this.heldCount.get(guard) ?? 0))) { this.heardOn.delete(guard); this.heldCount.delete(guard); this.process(held.to, held.message) }
              continue
            }
            if (h.held !== undefined) continue
            if (!heardAll(h.heard, n)) { h.held = { to, message }; this.heldCount.set(guard, n); this.heardOn.set(guard, h); continue }
          }
          if (message._tag === "Closed") this.heardOn.delete(guard)
        }
        if (message._tag === "Opened") { this.open(to, message); continue }
        this.process(to, message)
      }
    } finally { this.draining = false }
  }
  /** Requests waiting for their opening turn: begun there (see `process`). */
  private readonly opening = new Map<string, { readonly early: boolean; readonly begin: () => void }>()
  /** A request's opening turn, with its begin: before it (a call), after it (a creation, a sleep), or not at all. */
  private open(to: string, message: Extract<ActorIn, { _tag: "Opened" }>): void {
    const op = this.opening.get(message.handle.id)
    this.opening.delete(message.handle.id)
    const r = this.running.get(to)
    const there = (): boolean => r !== undefined && get(r.state, message.path) !== undefined
    if (op?.early && there()) op.begin()
    this.process(to, message)
    if (op && !op.early && r && get(r.state, [...message.path, message.slot, message.key])?.handle?.id === message.handle.id) op.begin()
  }
  /** A request opening a place another request still waits to open supersedes it: that one never opens, nor is sent. */
  private supersede(to: string, message: ActorIn): void {
    if (message._tag !== "Opened") return
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const q = this.queue[i]!
      if (q.to !== to || q.message._tag !== "Opened") continue
      const m = q.message
      if (m.slot !== message.slot || m.key !== message.key || m.path.length !== message.path.length || !m.path.every((x, n) => message.path[n] === x)) continue
      // (a `one`'s or a `Call.many` key's: its maker hears it, interrupted, in its place, decision 385)
      if (this.running.get(to)?.engine.isModes(m.path, m.slot)) this.queue.splice(i, 1)
      else this.queue.splice(i, 1, { to, message: { _tag: "Dropped", path: m.path, slot: m.slot, key: m.key } })
      this.opening.delete(m.handle.id)
      const route = this.routes.get(m.handle.id)
      if (route) route.open = false
    }
  }


  /** By request handle, the count its held end waits for. */
  private readonly heldCount = new Map<string, number>()
  private deliver(to: string, message: ActorIn, front = false, guard?: string, n?: number): void {
    const entry = { to, message, ...(guard !== undefined ? { guard } : {}), ...(n !== undefined ? { n } : {}) }
    if (front) this.queue.unshift(entry)
    else this.queue.push(entry)
  }
  private process(key: string, message: ActorIn): void {
    // (an input for an actor not running, one never started, is no turn)
    const r = this.running.get(key)
    if (r === undefined) return
    const me: Party = { kind: "actor", id: key }
    // a turn is atomic, as a provider's host makes it: its handlers, the encoding of its log, and of the
    // values it sends (elements, request arguments, through their Schemas) all succeed, or none of it
    // happens: a defect, the state as it was, and what the input belonged to ended interrupted
    let ops: ReadonlyArray<Op> | undefined, next: NodeState, line: string
    const outputs: Array<{ readonly o: ReturnType<Engine["outputs"]> extends Iterable<infer E> ? E : never; readonly value?: unknown }> = []
    // Invocations cross the wire as messages: through the actor's message codec. One whose argument this actor's
    // Schemas do not read (sent by a caller of another definition of its name, or other code) is refused, its call
    // ended `Unavailable`, as a provider's host refuses it (ticket 13)
    let wire: ActorIn = message
    if (message._tag === "Invoked") {
      try { wire = { ...message, message: r.engine.messages.decode(r.engine.messages.encode(message.message)) as AnyMessage } }
      catch (e) {
        const reason: UnavailableReason = { _tag: "ArgumentUndecodable", method: message.message._tag, detail: String(e) }
        this.defects.push(`${key}: ${reasonText(reason)}`)
        return this.endFrom(me, message.handle, unavailableExit("actor", key.slice(0, key.indexOf("/")), reason, false))
      }
    }
    try {
      ops = r.engine.decide(r.state, wire)
      if (ops === undefined) return
      next = r.engine.evolve(ops, r.state)
      line = JSON.stringify(ops.map((op: Op) => r.engine.encode(op)))
      // the new state must encode, as a provider's host snapshots it before committing
      r.engine.snapshot(next)
      for (const o of r.engine.outputs(r.state, ops)) {
        if (o._tag === "Send") outputs.push({ o, value: this.wired(key, o.to.id, o.value, o.toCaller) })
        else if (o._tag === "Request") {
          const target = r.engine.targetAt([...o.path, o.slot, o.key ?? "_"]) ?? r.engine.targetAt([...o.path, o.slot, o.key ?? ""])
          // (a triggered request through the Schema its client knew, as a provider's host encodes it; one that does
          // not encode is a defect, and only it is dropped)
          const schema = target?.schemas.argument ?? o.request.argumentSchema
          if (o.trigger && !target) {
            try { outputs.push({ o, value: schema ? fromJson(schema, toJson(schema, o.request.argument)) : JSON.parse(JSON.stringify(o.request.argument ?? null)) }) }
            catch (e) { outputs.push({ o: { _tag: "Defect", message: `a triggered ${o.request.name}'s argument does not encode: ${String(e)}` } }) }
          } else outputs.push({ o, value: schema ? fromJson(schema, toJson(schema, o.request.argument)) : o.request.argument })
        } else outputs.push({ o })
      }
    } catch (e) {
      this.crashed(key, r, message, e)
      return
    }
    const pre = r.state
    r.state = next
    r.log.push(line)
    // a request still waiting to open whose maker this turn removed never opens, nor is begun (as on a provider)
    const removed = ops.flatMap((op: Op) => op.k === "del" ? [op.path] : [])
    if (removed.length > 0) for (let i = this.queue.length - 1; i >= 0; i--) {
      const q = this.queue[i]!
      if (q.to !== key || q.message._tag !== "Opened") continue
      const m = q.message
      const placeOf = r.engine.isModes(m.path, m.slot) ? [...m.path, m.slot, m.key] : m.path
      if (!removed.some((p) => p.length <= placeOf.length && p.every((x, n) => placeOf[n] === x))) continue
      this.queue.splice(i, 1)
      this.opening.delete(m.handle.id)
      const route = this.routes.get(m.handle.id)
      if (route) route.open = false
    }
    // Requests made in this turn get keys derived from the invocation being handled
    // and their position in the log, so a replay derives the same keys.
    const turnKey = message._tag === "Invoked" ? message.idempotencyKey : undefined
    let nth = 0
    const keyFor = (path: Path) => derive(ikeyAt(r.state, path) ?? turnKey ?? `actor:${key}`, r.log.length, nth++)
    void pre
    const front: { to: string; message: ActorIn }[] = []
    const later: (() => void)[] = []
    // a request whose place a later request of this turn takes (`one` called again) never opens and is never
    // sent, as on a provider's host
    const superseded = new Set<number>()
    outputs.forEach(({ o }, i) => {
      if (o._tag !== "Request" || o.trigger || o.key === undefined) return
      if (outputs.slice(i + 1).some(({ o: p }) => p._tag === "Request" && !p.trigger && p.key === o.key && p.slot === o.slot && p.path.length === o.path.length && p.path.every((x, n) => o.path[n] === x))) superseded.add(i)
    })
    for (const [i, { o, value }] of outputs.entries()) {
      if (superseded.has(i)) {
        // (never sent; its maker hears it, interrupted, in its place: every request gets one response, decision 385)
        if (o._tag === "Request" && !r.engine.isModes(o.path, o.slot)) front.push({ to: key, message: { _tag: "Dropped", path: o.path, slot: o.slot, key: o.key! } })
        continue
      }
      switch (o._tag) {
        case "Send": this.sendFrom(me, o.to, value, o.toCaller); break
        case "End": this.endFrom(me, o.handle, o.exit, o.toCaller); break
        case "Defect": this.defects.push(`${key}: ${o.message}`); break
        case "Request": {
          const h = { id: handleId() }
          const keyIn = o.key ?? h.id
          // (with the Schema it was encoded by, so a creation decodes it through the registered definition's, pass 120)
          const target = r.engine.targetAt([...o.path, o.slot, o.key ?? "_"]) ?? r.engine.targetAt([...o.path, o.slot, o.key ?? ""])
          const schema = target?.schemas.argument ?? o.request.argumentSchema
          const request = schema ? { ...o.request, argument: value, argumentSchema: schema } : { ...o.request, argument: value }
          const callee = this.calleeOf(request, key, o.trigger === true)
          const reqKey = keyFor(o.path)
          if (o.trigger) { // fire and forget: no child awaits the outcome
            if (!callee) break
            this.routes.set(h.id, { caller: { kind: "void" }, callerPath: [], callee, calleePath: [request.name, h.id], open: true })
            later.push(() => this.begin(callee, h, request, reqKey))
            break
          }
          // a callee that is not there (a created id never created, an actor that cannot start): the request
          // opens and ends interrupted, as on a provider
          this.routes.set(h.id, { caller: me, callerPath: [...o.path, o.slot, keyIn], callee: callee ?? { kind: "function" }, calleePath: [request.name, h.id], open: true })
          front.push({ to: key, message: { _tag: "Opened", path: o.path, slot: o.slot, key: keyIn, handle: h, argument: o.request.argument } })
          // begun at its opening, as a provider's host begins it: a call just before its opening turn, a creation or a
          // sleep just after; not at all if its node is gone by then, or a later request took its place
          const core = request.owner === "" && (request.name.startsWith("create:") || request.name === "shem.sleep")
          const started = (): boolean => callee?.kind !== "actor" || this.calleeOf(request, key) !== undefined
          this.opening.set(h.id, { early: !core, begin: () => callee && started() ? this.begin(callee, h, request, reqKey) : this.endFrom(callee ?? { kind: "function" }, h, { _tag: "Interrupt" }, true) })
          break
        }
      }
    }
    // (breadth first, as a provider's host opens the requests of one processing: after this actor's openings still waiting, not
    // ahead of them, so what an opening turn, or a creation's answer, requests is begun after its others)
    for (const f of front) this.supersede(f.to, f.message)
    // (after the last of them, wherever it is: a callee started meanwhile may stand ahead, which a provider starts
    // apart, later)
    let at = 0
    this.queue.forEach((q, i) => { if (q.to === key && q.message._tag === "Opened") at = i + 1 })
    this.queue.splice(at, 0, ...front.map((f) => ({ to: f.to, message: f.message })))
    for (const f of later) f()
  }
  /** An element as it travels: through the Schema at its end of the route (a request's `receives`, a
   *  method's `emits`), encoded and decoded; throws if it does not encode. */
  private wired(key: string, handle: string, value: unknown, toCaller?: boolean): unknown {
    const route = this.routes.get(handle)
    const impl = this.impls.get(key.slice(0, key.indexOf("/")))
    if (!route || !impl) return value
    const fromCallee = toCaller ?? (route.callee.kind === "actor" && route.callee.id === key)
    const schema = fromCallee
      ? (impl.definition.methods as Record<string, Definition<Signature>>)[String(route.calleePath[0])]?.schemas.emits
      : this.running.get(key)?.engine.targetAt(route.callerPath)?.schemas.receives
    return schema ? fromJson(schema, toJson(schema, value)) : value
  }
  /** A turn that crashed, as a provider's host answers it (`ActorHost.crashed`). */
  private crashed(key: string, r: Running, input: ActorIn, e: unknown): void {
    const me: Party = { kind: "actor", id: key }
    this.defects.push(defectReport(`${key} ${turnMethodOf(input)}`, String(e)))
    if (input._tag === "Invoked") return this.endFrom(me, input.handle, { _tag: "Interrupt" })
    // a forced removal that crashed: the node goes all the same, with no turn, and what it held is ended (as a
    // provider's host does, adversarial pass 78)
    if (input._tag === "Remove") {
      const rp = input.path
      if (rp.length === 0 || !get(r.state, rp)) return
      const gone = (path: Path) => rp.length <= path.length && rp.every((x, n) => path[n] === x)
      r.state = r.engine.evolve([{ k: "del", path: rp }], r.state)
      r.log.push(JSON.stringify([r.engine.encode({ k: "del", path: rp })]))
      for (let i = this.queue.length - 1; i >= 0; i--) {
        const q = this.queue[i]!
        if (q.to !== key || q.message._tag !== "Opened" || !gone([...q.message.path, q.message.slot, q.message.key])) continue
        this.queue.splice(i, 1); this.opening.delete(q.message.handle.id)
        const route = this.routes.get(q.message.handle.id)
        if (route) route.open = false
      }
      for (const [id, rt] of this.routes) {
        if (!rt.open) continue
        if (rt.caller.kind === "actor" && rt.caller.id === key && gone(rt.callerPath)) this.endFrom(me, { id }, { _tag: "Interrupt" }, false)
        else if (rt.callee.kind === "actor" && rt.callee.id === key && gone(rt.calleePath)) this.endFrom(me, { id }, { _tag: "Interrupt" }, true)
      }
      return
    }
    // a start that crashed: the actor begins without it (and its replay too: the start is its first turn)
    if (input._tag === "Began") { r.state = { ...r.state, started: true }; if (r.log.length === 0) r.initial = { ...r.initial, started: true }; else r.startedByCrash = true; return }
    // ... so does one whose start ran in a linked child's opening turn (the actor starts once its linked children have)
    if (input._tag === "Opened" && input.path.length === 0 && !r.state.started) { r.state = { ...r.state, started: true }; r.startedByCrash = true }
    // a request whose opening turn crashed is ended at its callee (it was begun): after the node's removal, as a
    // provider's host tells it last
    const endOpened = () => { if (input._tag === "Opened") this.endFrom(me, input.handle, { _tag: "Interrupt" }, false) }
    const p = input.path
    const incoming = p.length >= 2 ? [...this.routes].find(([id, rt]) => rt.open && rt.callee.kind === "actor" && rt.callee.id === key && id === p[1] && rt.calleePath[0] === p[0]) : undefined
    const target: Path | undefined = incoming ? p.slice(0, 2) : p.length > 0 && (input._tag !== "Opened" || get(r.state, p)?.started === false) ? p : undefined
    if (!target) return endOpened()
    const under = (path: Path) => target.every((x, n) => path[n] === x)
    // the requests under it end (their callees told), then the node goes, then its invocation ends interrupted
    // (a request still waiting to open was never sent: it closes, its callee told nothing, as a provider's host
    // purges it before telling the callees of those it sent; the node's removal first, which ends its requests in
    // post-order, as the host's Remove turn does, then any left over)
    const waiting = new Set(this.queue.flatMap((q) => q.to === key && q.message._tag === "Opened" ? [q.message.handle.id] : []))
    this.process(key, { _tag: "Remove", path: target })
    for (const [id, rt] of this.routes) {
      if (!rt.open || rt.caller.kind !== "actor" || rt.caller.id !== key || !under(rt.callerPath)) continue
      if (waiting.has(id)) { rt.open = false; this.opening.delete(id); continue }
      this.endFrom(me, { id }, { _tag: "Interrupt" }, false)
    }
    endOpened()
    if (incoming && incoming[1].open) this.endFrom(me, { id: incoming[0] }, { _tag: "Interrupt" })
  }
  // (`start`: whether to start the callee actor now; a request still to open starts it at its opening, as a
  // provider's host does when the request reaches it, so one never sent starts nothing)
  private calleeOf(req: Request, from: string, start = true): Party | undefined {
    if (req.owner !== "") {
      const to = req.to ? this.canon(req.to) : undefined
      if (!to || (start && !this.ensure(to))) { this.defects.push(`${from}: no actor for ${req.owner}.${req.name}`); return undefined }
      return { kind: "actor", id: showId(to) }
    }
    // the core timer (`Timer.Sleep`), not a user function named like it
    if (req.name === "shem.sleep") return { kind: "timer" }
    if (req.name.startsWith("create:")) {
      if (this.impls.has(req.name.slice(7))) return { kind: "function" }
      this.defects.push(`${from}: no implementation registered for ${req.name.slice(7)}`); return undefined
    }
    if (!this.functions.has(req.name)) { this.defects.push(`${from}: no implementation for function ${req.name}`); return undefined }
    return { kind: "function" }
  }
  private begin(callee: Party, h: { id: string }, req: Request, idempotencyKey: string): void {
    if (callee.kind === "actor") return this.deliver(callee.id, { _tag: "Invoked", message: { _tag: req.name, argument: req.argument }, handle: h, idempotencyKey })
    if (callee.kind === "timer") {
      // as the host: a delay not above 0 is 0 (NaN too), and a sleep ending past the platforms' timers never ends
      const millis = (req.argument as { millis: number }).millis
      const at = this.now + (millis > 0 ? millis : 0)
      // (capped as the host caps it, from the wall clock's now: the test clock starts at 0)
      if (Date.now() + this.now + (millis > 0 ? millis : 0) < LAST_TIMER) this.timers.set(h.id, at)   // (from when it starts: the test clock may have advanced)
      return
    }
    if (req.name.startsWith("create:")) {
      // the creation completes with its id, as a provider's host completes it (the created actor's own refusal
      // to start is its defect; calls to it then end interrupted)
      const actor = req.name.slice(7)
      // (through the registered definition's constructor Schema, as a provider's host decodes it: the caller's may be
      // another definition of the name ("calls to other actors by id are not requirements"); one that does not decode starts
      // nothing, a defect, and its id's calls end interrupted, pass 120)
      const cs = this.impls.get(actor)?.definition.constructorSchema
      let input: unknown = req.argument, decoded = true
      if (cs && req.argumentSchema && req.argumentSchema !== cs) {
        try { input = fromJson(cs, toJson(req.argumentSchema, req.argument)) }
        catch (e) { decoded = false; this.defects.push(`${actor}: a constructor argument that does not decode: ${String(e)}`) }
      }
      const id = (decoded ? this.make(actor, input) : undefined) ?? this.refusedCreation(actor)
      // (at once, ahead of the other openings, as a provider's host answers it within the same processing)
      return this.endFrom({ kind: "function" }, h, { _tag: "Success", value: id }, undefined, true)
    }
    // the call waits its turn in the queue, as a provider's call wire does (one delivery, then it runs and answers)
    this.queue.push({ to: "", message: { _tag: "Began" }, call: () => {
      // a stand-in that throws is a defect: the call ends interrupted, as a function that defects does
      let r: ReturnType<SyncFunction<any>>
      try { r = this.functions.get(req.name)!(req.argument) } catch (e) { this.defects.push(`${req.name}: a defect: ${String(e)}`); return this.endFrom({ kind: "function" }, h, { _tag: "Interrupt" }) }
      this.endFrom({ kind: "function" }, h, r.ok ? { _tag: "Success", value: r.result } : { _tag: "Failure", error: r.error })
    } })
  }
  private same = (a: Party, b: Party) => a.kind === b.kind && (a.kind !== "actor" || (b.kind === "actor" && a.id === b.id))
  // (`toCaller`: the side, as the engine names it; on a call to one's own actor both ends are the same party)
  /** The result and error Schemas of a route's call: its callee's method, or the caller's child's target. */
  private outcomeSchemas(r: Route): { result: Schema.Top; error: Schema.Top } | undefined {
    return this.calleeMethod(r)?.schemas ?? this.callerTarget(r)?.schemas
  }
  /** The registered method a route's callee actor serves it with. */
  private calleeMethod(r: Route): Definition<Signature> | undefined {
    if (r.callee.kind !== "actor") return undefined
    const actor = r.callee.id.slice(0, r.callee.id.indexOf("/"))
    return (this.impls.get(actor)?.definition.methods as Record<string, Definition<Signature>> | undefined)?.[String(r.calleePath[0])]
  }
  /** The definition a route's caller actor's child awaits (its request's target). */
  private callerTarget(r: Route): Definition<Signature> | undefined {
    return r.caller.kind === "actor" ? this.running.get(r.caller.id)?.engine.targetAt(r.callerPath) : undefined
  }
  /** The elements Schema of a route's call (its callee's method's, or the caller's child's target's). */
  private yieldsSchema(r: Route): Schema.Top | undefined {
    if (r.callee.kind === "actor") {
      const actor = r.callee.id.slice(0, r.callee.id.indexOf("/"))
      const m = (this.impls.get(actor)?.definition.methods as Record<string, Definition<Signature>> | undefined)?.[String(r.calleePath[0])]
      if (m) return m.schemas.emits
    }
    const t = r.caller.kind === "actor" ? this.running.get(r.caller.id)?.engine.targetAt(r.callerPath) : undefined
    return t?.schemas.emits
  }
  /** A value as an inbox line writes it: its Schema's JSON (a bigint threw out of `run()` as `JSON.stringify` of the
   *  value, and a Map was written as {}; adversarial pass 99), or, with no Schema, its own JSON. */
  private inboxJson(s: Schema.Top | undefined, v: unknown): string {
    // (undefined, a void result, as before: `undefined`)
    try { return v === undefined ? "undefined" : JSON.stringify(s === undefined ? v : toJson(s, v)) } catch (e) { return `(a value that does not encode: ${String(e).split("\n")[0]})` }
  }
  /** The kept call (decision 714) whose first handle `id` is, if any. */
  private keptHere(id: string): Kept | undefined { const kk = this.keptOf.get(id); return kk === undefined ? undefined : this.kept.get(kk) }
  private sendFrom(from: Party, h: { id: string }, value0: unknown, toCallerSaid?: boolean): void {
    let value = value0
    const r = this.routes.get(h.id)
    if (r === undefined) return void this.defects.push(`send on unknown ${h.id}`)
    if (!r.open) return void this.dropped.push(`send on ended ${h.id}`)
    const toCaller = toCallerSaid ?? this.same(from, r.callee)
    const to = toCaller ? r.caller : r.callee
    if (to.kind === "client") {
      // (a kept call's element is kept, and told to the calls attached to it, decision 714)
      const k = toCaller ? this.keptHere(h.id) : undefined
      if (k !== undefined) { k.elements.push(value); for (const a of k.attached) this.toClient(a, r, { element: value }); if (k.firstLeft) return }
      return this.toClient(h.id, r, { element: value })
    }
    if (to.kind === "void" || to.kind === "function") return
    if (to.kind !== "actor") return
    // decoded at the receiving end through its own Schema, as a provider's host decodes it (`receive`): the caller's
    // child's `emits`, the callee's method's `receives`; they differ when the caller's child names another definition
    // of the callee's name ("calls to other actors by id are not requirements"), and one that does not decode is a defect,
    // dropped (pass 120: the other side's Schema let it through, and the receiver's turn crashed on it)
    if (r.caller.kind === "actor" && r.callee.kind === "actor") {
      const callee = this.calleeMethod(r)?.schemas, caller = this.callerTarget(r)?.schemas
      const [from, into] = toCaller ? [callee?.emits, caller?.emits] : [caller?.receives, callee?.receives]
      if (from && into && from !== into) {
        try { value = fromJson(into, toJson(from, value)) }
        catch (e) {
          // (ticket 13, as a provider's host: the request ends `Unavailable` for its caller, and its callee is let go)
          const reason: UnavailableReason = { _tag: "ElementUndecodable", from: toCaller ? "callee" : "caller", method: String(r.calleePath[0]), detail: String(e) }
          this.defects.push(`${to.id}: ${reasonText(reason)}`)
          r.open = false
          const actor = r.callee.id.slice(0, r.callee.id.indexOf("/"))
          this.deliver(r.caller.id, { _tag: "Closed", path: r.callerPath, exit: unavailableExit("actor", actor, reason, true) }, false, h.id)
          return this.deliver(r.callee.id, { _tag: "Closed", path: r.calleePath }, false, undefined)
        }
      }
    }
    // (an element toward its caller numbered in its stream, decision 462)
    const index = toCaller ? (r.emitted ?? 0) : undefined
    if (index !== undefined) r.emitted = index + 1
    this.deliver(to.id, { _tag: "Element", path: toCaller ? r.callerPath : r.calleePath, value }, false, toCaller ? h.id : undefined, index)
  }
  private endFrom(from: Party, h: { id: string }, exit0: Exit, toCallerSaid?: boolean, front = false): void {
    const r = this.routes.get(h.id)
    if (r === undefined || !r.open) return
    r.open = false
    const toCaller = toCallerSaid ?? this.same(from, r.callee)
    // an outcome reaching its caller travels through the Schemas at the caller's end (a result's undeclared
    // keys dropped, as a provider's wire drops them); one that does not encode is a defect: interrupted
    let exit = exit0
    if (toCaller && (exit._tag === "Success" || exit._tag === "Failure")) {
      const sc = this.outcomeSchemas(r)
      // (decoded through the caller's child's Schemas, as a provider's host decodes an end: they differ from the
      // callee's when the child names another definition of its name; one that does not decode ends the request
      // interrupted, a defect, pass 120)
      const into = r.caller.kind === "actor" ? this.callerTarget(r)?.schemas ?? sc : sc
      if (sc && into) {
        let json: unknown, encoded = false
        try { json = exit._tag === "Success" ? toJson(sc.result, exit.value) : toJson(sc.error, exit.error); encoded = true }
        catch (e) { this.defects.push(`${h.id}: an outcome that does not encode: ${String(e)}`); exit = { _tag: "Interrupt" } }
        // (one that does not decode at the caller's end ends its request `Unavailable`, as a provider's host, ticket 13)
        if (encoded) {
          try { exit = exit._tag === "Success" ? { _tag: "Success", value: fromJson(into.result, json) } : { _tag: "Failure", error: fromJson(into.error, json) } }
          catch (e) {
            this.defects.push(`${h.id}: an outcome that does not decode: ${String(e)}`)
            exit = r.callee.kind === "actor" ? unavailableExit("actor", r.callee.id.slice(0, r.callee.id.indexOf("/")), { _tag: "EndUndecodable", method: String(r.calleePath[0]), detail: String(e) }, true) : { _tag: "Interrupt" }
          }
        }
      }
    }
    const to = toCaller ? r.caller : r.callee
    if (to.kind === "timer") return void this.timers.delete(h.id)
    if (to.kind === "void" || to.kind === "function") return
    if (to.kind === "client") {
      // (a kept call's end is kept, and told to the calls attached to it, decision 714)
      const k = toCaller ? this.keptHere(h.id) : undefined
      if (k !== undefined && k.end === undefined) { this.keptEnd(k, exit); if (k.firstLeft) return }
      const l = this.listeners.get(h.id)
      if (l) { this.listeners.delete(h.id); return l.end(exit) }
      const sc = this.outcomeSchemas(r)
      return void this.inbox.push(exit._tag === "Success" ? `${h.id} = ${this.inboxJson(sc?.result, exit.value)}` : exit._tag === "Failure" ? `${h.id} ! ${this.inboxJson(sc?.error, exit.error)}` : exit._tag === "Unavailable" ? `${h.id} unavailable: ${reasonText(exit.reason)}` : `${h.id} interrupted`)
    }
    if (to.kind !== "actor") return
    // (an end toward its caller counts the elements before it, decision 462)
    this.deliver(to.id, { _tag: "Closed", path: toCaller ? r.callerPath : r.calleePath, ...(toCaller ? { exit } : {}) }, front, toCaller ? h.id : undefined, toCaller ? (r.emitted ?? 0) : undefined)
  }
}
