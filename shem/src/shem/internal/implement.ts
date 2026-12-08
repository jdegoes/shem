/**
 * Implementing actors: one handler per message.
 *
 * `Actor.implement(Def)({ ... })` gives an actor definition
 * its behavior. Each of its methods is either
 *
 *   - a **one-turn method**: a handler that runs in a single turn and ends
 *     the invocation there (a void method ends by itself), or
 *   - an **invocation child actor**, `Child.callee(Def.methods.m, { ... })`,
 *     which handles each invocation for as long as it lasts (streaming,
 *     waiting on requests of its own, and so on).
 *
 * A handler is a pure function of what its actor sees and the message. It
 * returns the outputs, or `{ state, do }` to change state as well, or
 * `undefined` to ignore the message. Compiled to the foundation (node.ts):
 * decide logs a `HandlerRun` (which handler, which message); evolve re-runs the
 * handler for its state; outputs re-runs it for its outputs. Both see the
 * state from before the turn. The HandlerRun's codec is derived from Schemas the
 * actor already has, so the log is serializable with nothing declared.
 */
import { Schema } from "effect"
import type { ActorDefinitionBase, ConstructorOf, Method } from "./actor.js"
import type { Definition, Incoming, PureSchema, Signature, SignatureOf, Token } from "./function.js"
import type { ChildrenKeys, UsesKeys, NoInferU, AnyDef, Codec, Ctx, Def, In, KeyString, MemberKeys, MkSpec, UsesOf, Modes, One, Ops, Out, ProvidesField, Slot, Slots, Spec, SpecOf, StartWithField, StoppingChildren, TypeOf, UnlinkedChildren } from "./node.js"
import { isInlineMode, make, ops, parkOut, refusePrototypeKey, schemaCodec, servedSlot } from "./node.js"
import { checkJson } from "./json.js"
import type { MethodDefs, RequestsOf } from "./requirements.js"

/** The decision a handler-style node logs: the handler it ran, and the message. */
export interface HandlerRun { readonly on: string; readonly key?: string; readonly input: unknown }

type InOf<C extends Spec, S, T extends string> = Extract<In<C, S>, { readonly _tag: T }>
type By<I, F extends string, K> = Extract<I, { readonly [f in F]: K }>
// (a child's members, matched either way: an enum member's key holds its string's, decision 287)
type ByChild<I, K> = I extends { readonly child: infer Ch } ? ([K] extends [Ch] ? I : [Ch] extends [K] ? I : never) : never
/** A table's keys, with each numeric key's number too: a computed `[k]` or `[N.P]` name is checked as its number. */
// (only a number that prints back as its key: "01" infers `number`, an index signature that took any number)
type WithNumbers<K> = K | (K extends `${infer N extends number}` ? (`${N}` extends K ? N : never) : never)
/** What a handler returns: outputs; or a new state and outputs; or nothing (ignore the message). */
export type Reaction<V> = ReadonlyArray<Out> | { readonly state: V; readonly do?: ReadonlyArray<Out> } | undefined
/** A `stopping` handler: its context's linked children may be gone (`StoppingChildren`). */
// (a stopping turn may send and end invocations, not start requests: no `call`, `enter`, `interrupt` or `request`, as
// the engine refuses them there, decision 258; and only an invocation's yields an element, to its caller: a request's
// or a mode's parent hears its end, not its elements, decision 259)
export type StoppingHandler<C extends Spec, S> = (ctx: Omit<Ctx<C, S>, "children" | "request"> & { readonly children: StoppingChildren<S> } & { readonly input: InOf<C, S, "Stopping"> } & Omit<Ops<C, S>, "call" | "enter" | "interrupt" | (C["role"] extends "invocation" ? never : "emit")>) => Reaction<C["state"]>
export type Handler<C extends Spec, S, I> = (ctx: Ctx<C, S> & { readonly input: I } & Ops<C, S>) => Reaction<C["state"]>

/** The children whose end a `done` handler hears: the unlinked ones, but a modes slot whose every case is a Schema
 *  (a mode that only holds data, which never ends: refused when built too, decision 263). */
type DoneChildren<S> = S extends unknown ? Exclude<UnlinkedChildren<S>, InlineModesSlots<S>> : never
type InlineModesSlots<S> = { [K in keyof S]-?: NonNullable<S[K]> extends Modes<infer Cs> ? (false extends AllInline<Cs> ? never : KeyString<K>) : never }[keyof S]
// (member by member: cases typed as a union of records have no shared key, which read as every case inline)
type AllInline<Cs> = Cs extends unknown ? ([{ [c in keyof Cs]-?: IsInlineMode<NonNullable<Cs[c]>> extends true ? never : c }[keyof Cs]] extends [never] ? true : false) : never
// (an inline Schema mode is the one node type whose decision is never: `Child.mode` logs a `HandlerRun`)
type IsInlineMode<C> = SpecOf<C> extends infer Sp extends Spec ? (Sp["role"] extends "mode" ? ([Sp["decision"]] extends [never] ? true : false) : false) : false
/** Handlers shared by every node. */
export interface Handlers<C extends Spec, S> {
  /** I started, with my linked children */
  readonly start?: Handler<C, S, InOf<C, S, "Start">>
  /** an element arrived on my own invocation */
  readonly received?: Handler<C, S, InOf<C, S, "Received">>
  /** a child yielded an element (a request's element, or a child's emit) */
  // (a sentinel key, typed never, keeps each table checked for keys that name no child: an empty mapped type, `{}`,
  // is not, so `done.price` with no children compiled)
  // (keyed by each member's children, as `done` is: a handler for a slot absent at runtime never runs)
  readonly yielded?: { readonly [K in WithNumbers<NoInfer<MemberKeys<S>>> | NoChild]?: K extends NoChild ? never : Handler<C, S, ByChild<InOf<C, S, "Yielded">, KeyString<K>>> }
  /** an unlinked child ended: `ok` with its result, or not ok with an error or an interruption */
  readonly done?: { readonly [K in WithNumbers<DoneChildren<S>> | NoChild]?: K extends NoChild ? never : Handler<C, S, ByChild<InOf<C, S, "Done">, KeyString<K>>> }
  /** I am being removed: my last turn */
  // (its linked children's handles may be gone: the linked child whose end stops me was removed first)
  readonly stopping?: StoppingHandler<C, S>
}

type Cx<R extends Spec["role"], Sg extends Signature, V, X, Er, Em, U, Sv = {}, Tn = {}, Me = unknown> = MkSpec<R, Sg, V, unknown, X, Er, Em, U, unknown, Sv, Tn, Me>
type V0<ST> = TypeOf<ST, null>
/** The parts every node config has; handlers come in `on`. */
// (`startWith` reads the node's state as its handlers do: an invocation without a `state` holds its argument)
// (decision 313's refusal first, so that a key that is not a string literal is reported as such)
export type NodeConfig<C extends Spec, Sg extends Signature, ST, S extends Slots, U, A extends Slots = S> = ChildrenKeys<S> & UsesKeys<U> & {
  readonly children?: S
  readonly state?: ST
  readonly uses?: { readonly [K in keyof U]: Token<U[K]> }
  readonly on?: Handlers<C, S>
} & InitField<ST, Sg["argument"]> & StartWithField<S, C["state"]> & ProvidesField<C, A, U>
/** `init` builds the first state from the argument; it is required with a
 *  state Schema whose values exclude null (else the state would start as
 *  null, not as its type says). */
export type InitField<ST, Arg> = [ST] extends [undefined] ? { readonly init?: never }   // no state Schema, nothing to initialize
  : null extends V0<ST> ? { readonly init?: (argument: Arg) => V0<ST> } : { readonly init: (argument: Arg) => V0<ST> }

// ---------------------------------------------------------------- one-turn methods

// (unconditional, so a helper generic in the value type passes its value; `[x: never]` takes none, and
// `[x: void]` may be left out)
type Optional<T> = [result: T]
type FailArgs<E> = [error: E]
/** `emit` where nothing is yielded cannot be called (its one argument is never). */
type EmitArgs<T> = [element: T]
/** In a one-turn method, `emit`, `succeed` and `fail` act on that method's invocation, and `park` keeps it open. */
export type TurnOps<C extends Spec, S, Sg extends Signature> = Omit<Ops<C, S>, "emit" | "succeed" | "fail"> & {
  emit(...element: EmitArgs<Sg["yields"]>): Out
  succeed(...result: Optional<Sg["result"]>): Out
  fail(...error: FailArgs<Sg["error"]>): Out
  /**
   * Keeps this invocation open past the turn, parked: it goes on exactly as if the method were implemented by
   * `Child.callee(method, {})`, an invocation that handles nothing. Its handle is in `serving[method]`; a later
   * turn ends it (`succeedFor`, `failFor`), or streams to it (`emitFor`); an end the actor did not make (its caller
   * interrupting it) is heard by `on.ended[method]`, as for an invocation child's. Parking and ending one
   * invocation in one turn is a defect (decision 348).
   */
  park(): Out
}
export type TurnHandler<C extends Spec, S, Sg extends Signature> =
  (ctx: Omit<Ctx<C, S>, "caller"> & { readonly argument: Sg["argument"]; readonly caller: Incoming<Sg> } & TurnOps<C, S, Sg>) => Reaction<C["state"]>
/** An invocation child actor that handles a method's invocations. */
// (by the parts that say what it is, not its handlers' contexts: as `AnyDef & { … }`, its `decide` and `outputs` were
// compared with the general node's, `Ops<any, any>`, whose `call` an invocation whose children are a `Record<string, …>`
// does not match either way, so such an invocation was refused as a method's, adversarial pass 108)
export type InvocationDef<Sg extends Signature> = {
  readonly role: "invocation"; readonly _spec?: { readonly sig: Sg }; readonly children: Slots; readonly decisions: Codec
  readonly decide: (ctx: never) => unknown
}
export type MethodImpl<C extends Spec, S, Sg extends Signature> = TurnHandler<C, S, Sg> | InvocationDef<Sg>

type MethodSigs<D> = D extends ActorDefinitionBase<any, any, any> ? { readonly [K in keyof D["methods"]]: SignatureOf<D["methods"][K]> } : never
/** An actor's own handlers: the shared ones, plus the end of its method invocations. */
// (not `received` or `stopping`: the actor itself has no invocation of its own to receive on, and is never removed,
// so neither would run)
export interface ActorHandlers<C extends Spec, S> extends Omit<Handlers<C, S>, "received" | "stopping"> {
  // (refused, not only left out: a table held in a variable, or typed as `Handlers`, may have them, decision 261)
  readonly received?: never
  readonly stopping?: never
  /** an invocation of one of my methods, handled by an invocation child actor, ended */
  // (with the sentinel key too: an actor with no methods has an empty table, which is not checked for excess keys)
  readonly ended?: { readonly [K in (keyof C["serving"] & string) | NoChild]?: K extends NoChild ? never : Handler<C, S, By<InOf<C, S, "Ended">, "method", K>> }
}
type RootSpec<D, ST> = Cx<"actor", NoSig, V0<ST>, never, never, never, {}, MethodSigs<D>, MethodSigs<D>, D>
type NoSig = { readonly name: ""; readonly owner: ""; readonly argument: unknown; readonly result: never; readonly error: never; readonly yields: never; readonly receives: never }

/** How an actor definition is implemented. */
// (decision 313's refusal first, as in `NodeConfig`)
export type ImplementConfig<D extends ActorDefinitionBase<any, any, any>, ST, S extends Slots> = ChildrenKeys<S> & {
  readonly state?: ST
  readonly children?: S
  readonly methods: { readonly [K in keyof D["methods"]]: MethodImpl<RootSpec<D, ST>, S, SignatureOf<D["methods"][K]>> }
  readonly on?: ActorHandlers<RootSpec<D, ST>, S>
} & InitField<ST, ConstructorOf<D>> & StartWithField<S, V0<ST>>
/** Children named like methods handled by invocation children (none while the children are not known). */
// (each member's children, of children typed as a union of records: a child one member holds counts)
// (compared as the strings the keys name, `1` and "1" alike: both are the actor's slot "1" at run time)
type SharedNames<S, MI> = string extends keyof S ? never : [MI] extends [never] ? never : 0 extends 1 & MI ? never : Extract<MemberKeys<S>, KeyString<keyof MI>>
type SharedKey<S, MI> = [SharedNames<S, MI>] extends [never] ? never : "a child shares its name with a method"
/** The methods handled by invocation children. */
type InvocationKeys<MI> = { [K in keyof MI]: [Extract<MI[K], Def<any, any>>] extends [never] ? never : K }[keyof MI]
/** The invocation children given in `methods`, as slots: what they use the actor provides too. */
// (each method's invocation children, a union's members included)
// (none for a one-turn method: its `Extract` is never, which a non-distributive test would read as a Def)
type MethodSlots<MI> = { readonly [K in keyof MI as [Extract<MI[K], Def<any, any>>] extends [never] ? never : Extract<MI[K], Def<any, any>> extends Def<infer Sp, any> ? (0 extends 1 & Sp["uses"] ? never : `method:${K & (string | number)}`) : never]: One<Extract<MI[K], Def<any, any>>, false> }

type EachInvariant<R> = R extends unknown ? (requirements: R) => R : never
type RequirementsMarker<R> = [R] extends [never] ? { readonly none: true } : { readonly some: EachInvariant<R> }
/** Any implemented actor, for what takes implementations (hosting, Http.handler): structural, so one
 *  whose definition is generic (a helper's `Harness.named(name)`) fits too, where `ActorImpl<any, …>`
 *  would compare its handlers' contexts against the general case. */
export type AnyActorImpl = { readonly role: "actor"; readonly definition: ActorDefinitionBase<any, any, any>; readonly "~shem/implements": (definition: never) => unknown } & Implemented
/**
 * (declared only, never a value) What only `Actor.implement` gives an implementation: a class's private member.
 * TypeScript drops a class's members from a spread's type, as the spread drops the non-enumerable symbol the run
 * time checks (`isImplementation`), so a copy (`{ ...impl }`, also one relabelled, `{ ...impl, definition: D2 }`)
 * is no implementation in the types either. (`Object.assign({}, impl)` is typed as an intersection, which keeps
 * it: refused when the Layer is built, the guide's limit.)
 */
export declare class Implemented { #implemented: true }
/** Any implementation of `D`, as a bound or a parameter (`<I extends Actor.AnyImplementation<typeof D>>`): it
 *  says nothing of the methods' requests, so it takes every implementation of D, and a helper that keeps its
 *  argument's own type `I` keeps them (an `Actor.Implementation<D, ST, S>` annotation means "requests nothing"). */
export type AnyImplementation<D extends ActorDefinitionBase<any, any, any>> = AnyActorImpl & { readonly definition: D; readonly "~shem/implements": (definition: D) => D }
/** An implemented actor: what a runtime runs, and how actors of it are created. */
export type ActorImpl<D extends ActorDefinitionBase<any, any, any>, ST, S extends Slots, MI = unknown> = Def<MkSpec<"actor", NoSig, V0<ST>, HandlerRun, never, never, never, {}, {}, MethodSigs<D>, MethodSigs<D>>, S> & Implemented & {
  readonly definition: D
  /** The methods' implementations, as types: what the actor may request is computed from them. */
  readonly _methods?: MI
  /** (declared only) what the methods' invocation children request, held invariantly: an
   *  `Actor.Implementation<D, ST, S>` annotation, which leaves `MI` unknown (requesting nothing), does not fit
   *  an implementation whose methods request things, so its requests cannot be dropped by annotating it; one
   *  whose methods request nothing (one-turn methods, or invocation children that call nothing) fits */
  // (each request held invariantly, the set covariantly: an annotation may name more requests than the
  // implementation makes, not fewer; and a helper's generic `MI` is no "requests nothing")
  readonly "~shem/methodRequirements"?: RequirementsMarker<RequestsOf<MethodDefs<MI>>>
  /** the definition `Actor.implement` implemented (declared only): an object naming a definition
   *  is not an implementation, nor is one implementation relabelled with another's definition */
  readonly "~shem/implements": (definition: D) => D
}

// ---------------------------------------------------------------- compile

const StopReason = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("ended") }),
  Schema.Struct({ kind: Schema.Literal("parent") }),
  Schema.Struct({ kind: Schema.Literal("child"), child: Schema.String })
])
const anyOf = (xs: Schema.Top[]): Schema.Top => (xs.length === 1 ? xs[0]! : Schema.Union(xs as never))
const defsOf = (sl: Slot): AnyDef[] => (sl.kind === "modes" ? Object.values(sl.cases) : [sl.def])
const outcome = (result: Schema.Top, error: Schema.Top) => ({
  ok: Schema.Boolean,
  result: Schema.optionalKey(result),
  error: Schema.optionalKey(error),
  interrupted: Schema.optionalKey(Schema.Literal(true))
})

/** The Schema of the message a handler receives, from Schemas the node has. */
const messageSchema = (node: AnyDef, on: string, key?: string): Schema.Top => {
  const tag = (t: string) => Schema.Literal(t)
  const t = node.target
  switch (on) {
    case "start": return Schema.Struct({ _tag: tag("Start") })
    case "received": return Schema.Struct({ _tag: tag("Received"), value: node.role === "request" ? t!.schemas.yields : node.role === "invocation" ? t!.schemas.receives : Schema.Never })
    case "yielded": return Schema.Struct({ _tag: tag("Yielded"), child: tag(key!), key: Schema.String, value: anyOf(defsOf(node.children[key!]!).map((c) => c.schemas.emit)) })
    case "done": {
      const ds = defsOf(node.children[key!]!)
      return Schema.Struct({ _tag: tag("Done"), child: tag(key!), key: Schema.String, ...outcome(anyOf(ds.map((c) => c.schemas.result)), anyOf(ds.map((c) => c.schemas.error))) })
    }
    case "ended": {
      const m = (node.children[key!] as Slot & { def: AnyDef }).def.target!
      return Schema.Struct({ _tag: tag("Ended"), method: tag(key!), key: Schema.String, ...outcome(m.schemas.result, m.schemas.error) })
    }
    case "methods": return Schema.Struct({ _tag: tag("Invoked"), method: tag(key!), key: Schema.String, argument: node.turns[key!]!.schemas.argument, caller: Schema.Struct({ id: Schema.String }) })
    default: return Schema.Struct({ _tag: tag("Stopping"), reason: StopReason })
  }
}

type H = (ctx: unknown) => Reaction<unknown>
/** Compile a handler table to decide / evolve / outputs. */
/** A key no child has: the `done` and `yielded` tables always hold it, typed never (see `Handlers`). */
type NoChild = "~no such child"
const compile = (role: Spec["role"], cfg: Record<string, any>, extra: Record<string, unknown> = {}): AnyDef => {
  const { on: table = {}, methods: _m, ...rest } = cfg as { on?: Record<string, unknown>; methods?: unknown }
  // (a state is written as its Schema's JSON, as a part is: one `define` would refuse is refused here, decision 257)
  if (Schema.isSchema(cfg["state"])) checkJson(`${role === "actor" ? "Actor.implement" : `Child.${role === "invocation" ? "callee" : role === "request" ? "caller" : role}`}: the state`, cfg["state"] as Schema.Top)
  // (a `done` or `yielded` handler for no child is refused by the types only: at runtime, an optional or union
  // slot absent, or linked, this time is no mistake (decision 216))
  const turnHandlers = (extra["turnHandlers"] ?? {}) as Record<string, H>
  const pick = (on: string, key?: string): H | undefined => {
    if (on === "methods") return turnHandlers[key!]
    // (own entries only: a child or method named like an Object member, `constructor` say, is no handler, decision 264)
    const entry = Object.hasOwn(table, on) ? (table as Record<string, unknown>)[on] : undefined
    if (key === undefined) return entry as H | undefined
    return (entry !== undefined && entry !== null && Object.hasOwn(entry as object, key) ? (entry as Record<string, H>)[key] : undefined) as H | undefined
  }
  const route = (m: { readonly _tag: string } & Record<string, unknown>): [string, string | undefined] => {
    switch (m._tag) {
      case "Yielded": return ["yielded", m["child"] as string]
      case "Done": return ["done", m["child"] as string]
      case "Ended": return ["ended", m["method"] as string]
      case "Invoked": return ["methods", m["method"] as string]
      default: return [m._tag.charAt(0).toLowerCase() + m._tag.slice(1), undefined]
    }
  }
  const { turnHandlers: _t, ...extraRest } = extra
  const node = make(role, { ...rest, ...extraRest })
  // a handler for what its node's signature never carries would never run: refused when built (the types take a
  // helper's generic signature, which cannot decide it, decision 262)
  const where = role === "actor" ? `Actor.implement(${String(extra["name"])})` : `Child.${role}`
  const never = (s: Schema.Top | undefined) => s === undefined || s.ast._tag === "Never"
  if ((table as Record<string, unknown>)["received"] !== undefined && (role === "request" || role === "invocation"))
    if (never(role === "request" ? node.target?.schemas.yields : node.target?.schemas.receives))
      throw new Error(`${where}: on.received would never run (${role === "request" ? "its callee yields nothing" : "its method receives nothing"})`)
  // (not `yielded` for a child that emits nothing: a slot typed as a union, `c ? Child.one(Ticks) : Child.one(Once)`,
  // is one member on each build, and the handler is meant for the member that emits; as decision 216 dropped the
  // refusal of `done` and `yielded` for a slot absent or linked on one build, such a handler is let be, and never runs)
  // a modes slot whose every case is a Schema (a mode that only holds data) never ends: a removal reports no end
  for (const k of Object.keys(((table as Record<string, unknown>)["done"] ?? {}) as object)) {
    const slot = Object.hasOwn(node.children, k) ? node.children[k] : undefined
    if (slot !== undefined && slot.kind === "modes" && defsOf(slot).length > 0 && defsOf(slot).every(isInlineMode)) throw new Error(`${where}: on.done.${k} would never run (every mode of ${k} is a Schema, which only holds data and never ends)`)
  }
  const codec = (on: string, key?: string): Codec => schemaCodec(messageSchema(node, on, key))
  const decisions: Codec = {
    encode: (x) => { const s = x as HandlerRun; return { ...s, input: codec(s.on, s.key).encode(s.input) } },
    decode: (x) => { const s = x as HandlerRun; return { ...s, input: codec(s.on, s.key).decode(s.input) } }
  }
  // In a one-turn method, emit / succeed / fail act on the method's invocation.
  const turnOps = (caller: { id: string }) => ({
    emit: (v: unknown) => (ops.emitFor as (h: unknown, v: unknown) => Out)(caller, v),
    succeed: (...v: unknown[]) => (ops.succeedFor as (h: unknown, ...v: unknown[]) => Out)(caller, ...v),
    fail: (e: unknown) => (ops.failFor as (h: unknown, e: unknown) => Out)(caller, e),
    park: parkOut
  })
  const run = (ctx: Record<string, unknown>, handlerRun: HandlerRun): Reaction<unknown> => {
    const h = pick(handlerRun.on, handlerRun.key)
    if (!h) return undefined
    if (handlerRun.on === "methods") {
      const m = handlerRun.input as { argument: unknown; caller: { id: string } }
      return h({ ...ctx, ...ops, ...turnOps(m.caller), input: m, argument: m.argument, caller: m.caller })
    }
    return h({ ...ctx, ...ops, input: handlerRun.input })
  }
  // a reaction object has `state` and `do` only: another key (a misspelled `do`) would drop its outputs silently, and
  // the types cannot say so (handlers are typed through inferred parameters, where TypeScript checks no excess keys),
  // so that turn is a defect, as a handler that throws (decision 263)
  const reacted = (r: Reaction<unknown>, handlerRun: HandlerRun): Reaction<unknown> => {
    if (r !== undefined && r !== null && typeof r === "object" && !Array.isArray(r)) {
      const extra = Object.keys(r).filter((k) => k !== "state" && k !== "do")
      if (extra.length > 0) throw new Error(`${where}: the ${handlerRun.on}${handlerRun.key === undefined ? "" : `.${handlerRun.key}`} handler answered ${extra.map((k) => `"${k}"`).join(", ")}; a reaction is outputs, or { state, do }`)
    }
    return r
  }
  const runChecked = (ctx: Record<string, unknown>, handlerRun: HandlerRun): Reaction<unknown> => reacted(run(ctx, handlerRun), handlerRun)
  return {
    ...node,
    decisions,
    decide: (ctx: Record<string, unknown> & { input: { _tag: string } & Record<string, unknown> }): HandlerRun | undefined => {
      const [on, key] = route(ctx.input)
      const handlerRun: HandlerRun = { on, ...(key === undefined ? {} : { key }), input: ctx.input }
      // a one-turn method always takes its turn, so the invocation ends (void ends by itself)
      if (on === "methods") return turnHandlers[key!] ? handlerRun : undefined
      return runChecked(ctx, handlerRun) === undefined ? undefined : handlerRun
    },
    evolve: (state: unknown, handlerRun: HandlerRun, ctx: Record<string, unknown>) => {
      const r = runChecked(ctx, handlerRun)
      return r !== undefined && !Array.isArray(r) && "state" in (r as object) ? (r as { state: unknown }).state : state
    },
    outputs: (ctx: Record<string, unknown> & { decision: HandlerRun }) => {
      const r = runChecked(ctx, ctx.decision)
      return r === undefined ? [] : Array.isArray(r) ? r : ((r as { do?: ReadonlyArray<Out> }).do ?? [])
    }
  } as unknown as AnyDef
}

// ---------------------------------------------------------------- constructors

/**
 * Implement an actor definition.
 *
 *     const clock = Actor.implement(Clock)({
 *       methods: {
 *         wait: Child.callee(Clock.methods.wait, {}), // parked until the clock ends it
 *         tick: ({ serving, succeedFor }) =>             // one turn: ends every waiting invocation
 *           Object.values(serving.wait).map((h) => succeedFor(h, "tock"))
 *       }
 *     })
 */
export const implement = <D extends ActorDefinitionBase<any, any, any>>(definition: D) => <ST extends PureSchema | undefined = undefined, S extends Slots = {}, MI = unknown>(
  // a key that names no method of the definition (a misspelling) is an error
  // (a key compared as the string it names at run time: `1:` implements the method defined as `1:`; decision 284)
  cfg: ImplementConfig<D, ST, S> & { readonly methods: MI & { readonly [K in keyof MI as `${K & (string | number)}` extends keyof D["methods"] ? never : K]: `"${K & (string | number)}" is not a method of ${D["name"]}` } }
    // `provides`: what the children and the methods' invocation children use
    & ProvidesField<RootSpec<D, ST>, S & MethodSlots<MI>, {}>
    // a child may not share its name with a method an invocation child handles (both are the actor's slots)
    & { readonly [K in SharedKey<S, MI>]: SharedNames<S, MI> }
  // (`NoInfer`: the state and children come from the config, never from an `Actor.Implementation` annotation)
): ActorImpl<D, NoInfer<ST>, NoInferU<S>, MI> => {
  const methods = cfg.methods as Record<string, unknown>
  // (before the spread, which drops a prototype set by a key written `__proto__`)
  refusePrototypeKey(`Actor.implement(${definition.name}): children`, cfg.children)
  const children: Record<string, Slot> = { ...(cfg.children as Slots | undefined) }
  const served: string[] = [], turns: Record<string, Definition<Signature>> = {}, turnHandlers: Record<string, H> = {}
  for (const [k, impl] of Object.entries(methods)) {
    // (every method is a slot of the actor: its invocation children, or a one-turn method's parked invocations)
    // (a key that names no method is refused by the types; at run time too, as every method is a slot)
    if (!Object.hasOwn(definition.methods, k)) throw new Error(`Actor.implement(${definition.name}): ${k} is not a method of ${definition.name}`)
    if (Object.hasOwn(children, k)) throw new Error(`Actor.implement(${definition.name}): the child ${k} shares its name with a method`)
    const m = (definition.methods as Record<string, Definition<Signature>>)[k]!
    if (typeof impl === "function") {
      turns[k] = m; turnHandlers[k] = impl as H
      // a one-turn method's invocation parked (`park()`) goes on as one an invocation child that handles nothing holds
      children[k] = servedSlot(callee(m as never, {} as never) as AnyDef)
    } else children[k] = servedSlot(impl as AnyDef)
    served.push(k)
  }
  // `ended` hears an invocation of a method end (an invocation child's, or a parked one's): not one of another name
  for (const k of Object.keys((cfg as { on?: { ended?: object } }).on?.ended ?? {}))
    if (!served.includes(k)) throw new Error(`Actor.implement(${definition.name}): on.ended.${k} would never run (${k} is not a method)`)
  // the actor itself is never removed and has no invocation of its own: stopping and received would never run
  for (const k of ["stopping", "received"] as const)
    if ((cfg as { on?: Record<string, unknown> }).on?.[k] !== undefined) throw new Error(`Actor.implement(${definition.name}): on.${k} would never run (the actor itself ${k === "stopping" ? "is never removed" : "has no invocation of its own"})`)
  const { children: _c, ...rest } = cfg as Record<string, unknown>
  const node = compile("actor", rest, { name: definition.name, children, served, turns, turnHandlers })
  const impl = { ...node, definition }
  // the definition it implements, where every copy of Shem finds it (not enumerable: a spread drops it)
  Object.defineProperty(impl, IMPLEMENTS, { value: definition, enumerable: false })
  return impl as never
}
/** What `Actor.implement` made carries the definition it implements under this key: an object naming a
 *  definition, or an implementation relabelled (spread) with another, does not. */
const IMPLEMENTS = Symbol.for("shem/implements")
/** Whether `impl` is an implementation `Actor.implement` made, of the definition it names. */
export const isImplementation = (impl: unknown): boolean =>
  // (a definition has neither: undefined equal to undefined took it for an implementation, pass 109)
  typeof impl === "object" && impl !== null && (impl as { definition?: unknown }).definition !== undefined && (impl as Record<symbol, unknown>)[IMPLEMENTS] === (impl as { definition?: unknown }).definition

/** A child actor that handles each invocation of `m`, for as long as it lasts. */
export const callee = <Sg extends Signature, ST extends PureSchema | undefined = undefined, S extends Slots = {}, U = {}>(
  m: Method<Sg>, cfg: NodeConfig<Cx<"invocation", Sg, InvocationState<ST, Sg>, Sg["result"], Sg["error"], Sg["yields"], U>, Sg, ST, S, U>
): Def<MkSpec<"invocation", Sg, InvocationState<ST, Sg>, HandlerRun, Sg["result"], Sg["error"], Sg["yields"], UsesOf<U, S>, never>, NoInferU<S>> =>
  // without a state of its own, an invocation holds its argument
  compile("invocation", cfg.state === undefined && cfg.init === undefined ? { ...cfg, state: (m as unknown as Definition<Signature>).schemas.argument, init: (a: unknown) => a } : cfg, { target: m }) as never
/** An invocation's state: its own, or else its argument. */
type InvocationState<ST, Sg extends Signature> = [ST] extends [undefined] ? Sg["argument"] : V0<ST>

/** A child actor for one request of `d` (a function or an actor's method),
 *  with behavior of its own; written inline as `child(d)` when it only
 *  passes elements up. It ends with its callee unless it ends first. */
// (and a choice of definitions, `c ? F : G`: an invariant `Definition<Sg>` infers `Sg` from its first member alone, so
// a second signature reads the definition's own type, decision 291)
export const caller: {
  <Sg extends Signature, ST extends PureSchema | undefined = undefined, S extends Slots = {}, ES extends PureSchema | undefined = undefined, U = {}>(
    d: Definition<Sg>,
    cfg: { readonly emit?: ES } & NodeConfig<Cx<"request", Sg, V0<ST>, Sg["result"], Sg["error"], TypeOf<ES>, U>, Sg, ST, S, U>
  ): RequestDef<Sg, V0<ST>, TypeOf<ES>, UsesOf<U, S>, NoInferU<S>>
  <D extends Definition<any>, ST extends PureSchema | undefined = undefined, S extends Slots = {}, ES extends PureSchema | undefined = undefined, U = {}>(
    d: D,
    cfg: { readonly emit?: ES } & NodeConfig<Cx<"request", SignatureOfU<D>, V0<ST>, SignatureOfU<D>["result"], SignatureOfU<D>["error"], TypeOf<ES>, U>, SignatureOfU<D>, ST, S, U>
  ): RequestDef<SignatureOfU<D>, V0<ST>, TypeOf<ES>, UsesOf<U, S>, NoInferU<S>>
} = (d: Definition<any>, cfg: object) => compile("request", cfg as never, { target: d }) as never
type SignatureOfU<D> = D extends Definition<infer Sg> ? Sg : never
// (one node type, its signature as given, so a helper generic over a signature decides its `uses`; a definition
// typed as a union is read across its members where it is called: `call`, `request` and `startWith`)
type RequestDef<Sg extends Signature, V, E, U, S extends Slots> = Def<MkSpec<"request", Sg, V, HandlerRun, Sg["result"], Sg["error"], E, U, never>, S>

type ModeSig<IS> = { readonly name: ""; readonly owner: ""; readonly argument: TypeOf<IS, undefined>; readonly result: never; readonly error: never; readonly yields: never; readonly receives: never }
/** A mode with behavior of its own; written inline in `modes` as a Schema
 *  when it only holds data. */
export const mode = <IS extends PureSchema | undefined = undefined, ST extends PureSchema | undefined = undefined, S extends Slots = {}, XS extends PureSchema | undefined = undefined, ES extends PureSchema | undefined = undefined, U = {}>(
  // a mode without a `result` ends with none (void)
  // (no `received`: a mode is entered without a handle, so no element ever reaches it, decision 261)
  cfg: { readonly argument?: IS; readonly result?: XS; readonly emit?: ES } & NodeConfig<Cx<"mode", ModeSig<IS>, V0<ST>, TypeOf<XS, void>, never, TypeOf<ES>, U>, ModeSig<IS>, ST, S, U> & { readonly on?: { readonly received?: never } }
): Def<MkSpec<"mode", ModeSig<IS>, V0<ST>, HandlerRun, TypeOf<XS, void>, never, TypeOf<ES>, UsesOf<U, S>, never>, NoInferU<S>> => {
  if ((cfg as { on?: Record<string, unknown> }).on?.["received"] !== undefined) throw new Error("Child.mode: on.received would never run (a mode is entered without a handle: no element reaches it)")
  return compile("mode", cfg) as never
}
