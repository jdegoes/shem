/**
 * The machine layer: implementing actors, methods and modes as state machines (decision 373).
 *
 * `Actor.implement(Def)({ ... })` gives an actor definition its behavior; `Method.implement(Def.methods.m)({ ... })`
 * a method that lasts many turns; `Mode.make({ ... })` a mode with behavior of its own. Each is one record:
 *
 *   - `state`: what the machine remembers (without one, it holds its argument);
 *   - `calls`: what it calls (`Call.one`, `Call.many`, `Call.linked`), typed references it requests later;
 *   - `modes`: the modes it can be in, exactly one at a time or none;
 *   - `on`: what happens to it, in dual pairs: `start` and `stop`, `request` and `response`, `emit` and `emitted`,
 *     `send` and `received`.
 *
 * A handler is a pure function of what its machine sees and the message. It returns the outputs, or `{ state, do }`
 * to change state as well, or `undefined` to ignore the message. Compiled to the foundation (node.ts): decide logs
 * a `HandlerRun` (which handler, which message); evolve re-runs the handler for its state; outputs re-runs it for its
 * outputs. Both see the state from before the turn. The HandlerRun's codec is derived from Schemas the machine
 * already has, so the log is serializable with nothing declared.
 */
import { unavailableOf, UnavailableFields } from "./unavailable.js"
import { Exit, Schema } from "effect"
import type { ActorDefinitionBase, ConstructorOf, Method } from "./actor.js"
import type { Definition, Incoming, PureSchema, Signature, SignatureOf, Token } from "./function.js"
import type { LiteralKeysOnly, CallsOf, CasesOf, Children, ChildrenKeys, EnterArgs, MustProvide, Norm, Requests, SureCases, Triggers, UsesKeys, NoInferU, AnyDef, Codec, Ctx, Def, In, KeyString, MemberKeys, MkSpec, UsesOf, Modes, One, Ops, Out, Slot, Slots, Spec, SpecOf, StartWithField, StopReason as StopReasonT, StoppingChildren, TypeOf, UnlinkedChildren } from "./node.js"
import { MODES, isInlineMode, make, modes as modesSlot, ops, parkOut, refusePrototypeKey, requestsFor, schemaCodec, servedSlot, triggersFor } from "./node.js"
import { checkJson } from "./json.js"
import type { MethodDefs, RequestsOf } from "./requirements.js"

/** The decision a handler-style node logs: the handler it ran, and the message. */
export interface HandlerRun { readonly on: string; readonly key?: string; readonly input: unknown }

type InOf<C extends Spec, S, T extends string> = Extract<In<C, S>, { readonly _tag: T }>
type By<I, F extends string, K> = Extract<I, { readonly [f in F]: K }>
// (a call's members, matched either way: an enum member's key holds its string's, decision 287)
type ByChild<I, K> = I extends { readonly child: infer Ch } ? ([K] extends [Ch] ? I : [Ch] extends [K] ? I : never) : never
/** A table's keys, with each numeric key's number too: a computed `[k]` or `[N.P]` name is checked as its number. */
// (only a number that prints back as its key: "01" infers `number`, an index signature that took any number)
type WithNumbers<K> = K | (K extends `${infer N extends number}` ? (`${N}` extends K ? N : never) : never)
/** What a handler returns: outputs; or a new state and outputs; or nothing (ignore the message). */
export type Reaction<V> = ReadonlyArray<Out> | { readonly state: V; readonly do?: ReadonlyArray<Out> } | undefined

// ---------------------------------------------------------------- the machine record

/** A machine that declares no `state` holds its argument: its handlers see `argument` and no `state`. */
export interface Holds { readonly holds: true }
type StateView<C extends Spec> = C extends Holds ? {} : { readonly state: C["state"] }
/** What a handler may answer with: a machine holding its argument changes no state, so it answers outputs. */
type ReactionOf<C extends Spec> = C extends Holds ? ReadonlyArray<Out> | undefined : Reaction<C["state"]>
/** The slots a machine's `calls` and `modes` make: the modes, if any, as one slot. */
// (every member's keys, and the cases mapped member by member: modes typed as a union of records keep each member's)
export type MachineSlots<S, M> = [AllKeys<M>] extends [never] ? S : S & { readonly "~modes": Modes<ModeDefs<M>> }
type AllKeys<M> = M extends unknown ? keyof M : never
type ModeDefs<M> = M extends unknown ? { readonly [c in keyof M]: Norm<M[c]> } : never
export type ModesSlot<S> = S extends { readonly "~modes": infer Sl } ? Sl : never
/** The current mode, as the context's `mode`: its name and handle, or undefined. */
type ModeOf<S> = [ModesSlot<S>] extends [never] ? undefined : Children<{ readonly m: ModesSlot<S> }>["m"]
// (none without modes: `keyof never` is every key, which would let any name through)
type CaseKeys<S> = [ModesSlot<S>] extends [never] ? never : KeyString<AllKeys<CasesOf<ModesSlot<S>>>>
/** The modes that can end (a mode written as a Schema only holds data, and never ends); read member by member, so
 *  modes typed as a union of records keep each member's. */
type EndingCases<S> = [ModesSlot<S>] extends [never] ? never : EndingOf<CasesOf<ModesSlot<S>>>
type EndingOf<Cs> = Cs extends unknown ? { [c in keyof Cs]-?: IsInlineMode<NonNullable<Cs[c]>> extends true ? never : KeyString<c> }[keyof Cs] : never
type CaseSpec<S, c> = SpecOf<CaseAt<CasesOf<ModesSlot<S>>, c>>
export type CaseAt<Cs, c> = Cs extends unknown ? (c extends keyof Cs ? Cs[c] : never) : never
// (an inline Schema mode is the one node type whose decision is never: `Mode.make` logs a `HandlerRun`)
type IsInlineMode<C> = SpecOf<C> extends infer Sp extends Spec ? (Sp["role"] extends "mode" ? ([Sp["decision"]] extends [never] ? true : false) : false) : false
/** `next`: for each mode that ends, the mode it moves to when it succeeds: a mode's name (entered with the result), or a
 *  record from the result's `_tag` to a mode's name (entered with the result's other fields, or nothing if none). Only
 *  modes whose argument takes what is passed are offered. */
export type NextField<S> = [ModesSlot<S>] extends [never] ? unknown
  : { readonly next?: { readonly [c in EndingCases<S>]?: NextRule<S, ResultOfCase<CaseAt<CasesOf<ModesSlot<S>>, c>>> } }
export type ResultOfCase<C> = SpecOf<C>["role"] extends "request" ? SpecOf<C>["sig"]["result"] : SpecOf<C>["result"]
type NextRule<S, R> = TargetsFor<S, R>
  | ([R] extends [{ readonly _tag: string }] ? { readonly [T in R["_tag"] & string]?: TargetsFor<S, FieldsOf<Extract<R, { readonly _tag: T }>>> } : never)
type FieldsOf<V> = [Exclude<keyof V, "_tag">] extends [never] ? void : { readonly [K in Exclude<keyof V, "_tag">]: V[K] }
/** The modes `enter` takes a value of `V` for, and those that take nothing. */
export type TargetsFor<S, V> = { [c in SureCases<CasesOf<ModesSlot<S>>> & string]: Takes<EnterArgs<CaseAt<CasesOf<ModesSlot<S>>, c>>, V> extends true ? c : never }[SureCases<CasesOf<ModesSlot<S>>> & string]
// (a mode that takes nothing takes any value: it is entered with nothing)
type Takes<A extends ReadonlyArray<unknown>, V> = [] extends A ? true : [V] extends A ? true : false
/** A call's outcome, as the foundation says it, made Effect's `Exit`. */
type ResultIn<I> = I extends { readonly ok: true; readonly result: infer R } ? R : never
type ErrorIn<I> = I extends { readonly ok: false; readonly error: infer E } ? E : never
export type ExitIn<I> = Exit.Exit<ResultIn<I>, ErrorIn<I>>
/** What a machine was created with: an actor's constructor argument, a method's, a call's or a mode's. */
type ArgumentOf<C extends Spec> = C["sig"]["argument"]
/** What every machine handler sees. */
export type MachineCtx<C extends Spec, S> = Omit<Ctx<C, CallsOf<S>>, "state" | "children" | "request"> & StateView<C> & {
  /** what I was created with */
  readonly argument: ArgumentOf<C>
  /** the handles of my open calls */
  // (at an actor's root, a linked call that ended is gone and the actor goes on without it, decision 258)
  readonly calls: C["role"] extends "actor" ? StoppingChildren<CallsOf<S>> : Children<CallsOf<S>>
  /** my current mode (its name, its state read-only unless it is a call, and its handle), if I have modes and am in one */
  readonly mode: ModeOf<S>
  /** `request.<call>(argument, to?, { key }?)`: start that call; its response arrives at `on.response.<call>` */
  readonly request: Requests<S>
  /** `trigger.<call>(argument, to?)`: send to that call, and hear nothing back */
  readonly trigger: Triggers<CallsOf<S>>
}
/** The operations: `enter(mode, argument)` in place of the foundation's `call` and `enter`. */
export type MachineOps<C extends Spec, S> = Omit<Ops<C, S>, "call" | "enter"> & {
  /** move to a mode, with its argument (leaving the mode I am in: interrupting it, if it is a call) */
  // (only a case surely there: one that may be absent, `...(c ? { b } : {})`, is no mode to enter)
  enter<Cn extends SureCases<CasesOf<ModesSlot<S>>> & string>(mode: Cn, ...args: EnterArgs<CasesOf<ModesSlot<S>>[Cn]>): Out
}
export type Handler<C extends Spec, S, X> = (ctx: MachineCtx<C, S> & X & MachineOps<C, S>) => ReactionOf<C>
/** `on.start`: I was created. With a state declared it gives my first one (required, unless the state may be null). */
export type StartHandler<C extends Spec, S> = (ctx: MachineCtx<C, S> & MachineOps<C, S>) =>
  C extends Holds ? ReadonlyArray<Out> | undefined : null extends C["state"] ? Reaction<C["state"]> : { readonly state: C["state"]; readonly do?: ReadonlyArray<Out> }
/** `on.stop`: my last turn. Its linked calls may be gone. */
// (a stopping turn may send and end invocations, not start calls: no `request`, `enter` or `interrupt`, as the engine
// refuses them there, decision 258; and only a method's machine emits, to its caller, decision 259)
export type StopHandler<C extends Spec, S> = (ctx: Omit<MachineCtx<C, S>, "calls" | "request" | "trigger"> & { readonly calls: StoppingChildren<CallsOf<S>>; readonly reason: StopReasonT }
  & Omit<MachineOps<C, S>, "enter" | "interrupt" | (C["role"] extends "invocation" ? never : "emit")>) => ReactionOf<C>
// (nor `trigger`: a trigger in a stopping turn is a defect, as a request is)
/** The calls whose end a `response` handler hears: the unlinked ones (a linked call's end stops me). */
type ResponseCalls<S> = UnlinkedChildren<CallsOf<S>>
/** A key no call has: the `response` and `emitted` tables always hold it, typed never, so that each is checked for
 *  keys that name no call (an empty mapped type, `{}`, is not, decision 216). */
type NoChild = "~no such call"
/** The handlers every machine may have. */
export interface Handlers<C extends Spec, S> {
  /** I was created: from my argument, my first state (if I declare one) and my first outputs */
  readonly start?: StartHandler<C, S>
  /** an element arrived on my own invocation */
  readonly received?: Handler<C, S, { readonly element: InOf<C, S, "Received">["value"] }>
  /** a call (or my mode) emitted an element */
  // (keyed by each member's calls: a handler for a call absent at runtime never runs)
  readonly emitted?: { readonly [K in WithNumbers<NoInfer<MemberKeys<CallsOf<S>>>> | CaseKeys<S> | NoChild]?: K extends NoChild ? never
    : Handler<C, S, { readonly key: string; readonly element: KeyString<K> extends MemberKeys<CallsOf<S>> ? ByChild<InOf<C, S, "Yielded">, KeyString<K>>["value"] : CaseSpec<S, K>["emit"] }> }
  /** a call (or my mode) ended: its response, an `Exit` (a success, a failure, or an interruption) */
  readonly response?: { readonly [K in WithNumbers<ResponseCalls<S>> | EndingCases<S> | NoChild]?: K extends NoChild ? never
    : Handler<C, S, { readonly key: string; readonly response: KeyString<K> extends ResponseCalls<S> ? ExitIn<ByChild<InOf<C, S, "Done">, KeyString<K>>> : Exit.Exit<CaseSpec<S, K>["result"], CaseSpec<S, K>["error"]> }> }
  /** I am being removed: my last turn */
  readonly stop?: StopHandler<C, S>
}
/** With a state whose values exclude null, `on.start` gives the first state, so it is required. */
type StartRequired<C extends Spec, S, ST> = [ST] extends [undefined] ? unknown : null extends V0<ST> ? unknown : { readonly on: { readonly start: StartHandler<C, S> } }
/** `provides`: exactly what my calls use and I lack; required iff anything. */
type MachineProvides<C extends Spec, A, U> = { readonly [K in ([keyof MustProvide<A, U>] extends [never] ? never : "provides")]: (ctx: MachineCtx<C, A>) => MustProvide<A, U> }
/** A mode and a call may not share a name: both key `on.response` and `on.emitted`. */
/** The refusal at every machine's `calls`. */
type CallsKeys<S> = LiteralKeysOnly<S, "calls: the call", "give each call its own key, or use Call.many for any number">
type ModeKeys<S, M> = LiteralKeysOnly<M, "modes: the mode", "give each mode its own key"> & ModeCallKeys<S, M>
type ModeCallKeys<S, M> = [Extract<MemberKeys<S>, KeyString<AllKeys<M>>>] extends [never] ? unknown : { readonly [K in `modes: ${Extract<MemberKeys<S>, KeyString<AllKeys<M>>>} is also a call's name`]: "give the mode another name" }
/** A machine's modes: each a Schema (a mode that holds data), a function's or method's definition (a mode that is a
 *  call: entering starts it, leaving interrupts it), or `Mode.make({ … })` (a mode with behavior of its own). */
export type ModeCases = Readonly<Record<string, Definition<any> | PureSchema | (AnyDef & { readonly role: "mode" | "request" })>>

type Cx<R extends Spec["role"], Sg extends Signature, V, X, Er, Em, U, Sv = {}, Tn = {}, Me = unknown> = MkSpec<R, Sg, V, unknown, X, Er, Em, U, unknown, Sv, Tn, Me>
type V0<ST> = TypeOf<ST, null>
/** The machine's own state type: its state's, or, holding its argument, its argument's. */
type Own<ST, Arg> = [ST] extends [undefined] ? Arg : V0<ST>
/** The spec a machine's handlers are typed by: marked when it holds its argument. */
type HoldsIf<ST> = [ST] extends [undefined] ? Holds : unknown
/** The parts every machine record has; handlers come in `on`. */
// (decision 313's refusal first, so that a key that is not a string literal is reported as such)
export type NodeConfig<C extends Spec, ST, S extends Slots, U, M> = CallsKeys<S> & UsesKeys<U> & ModeKeys<S, M> & {
  readonly state?: ST
  readonly calls?: S
  readonly modes?: M
  readonly uses?: { readonly [K in keyof U]: Schema.Schema<U[K]> | Token<U[K]> }
  readonly on?: Handlers<C, MachineSlots<S, M>>
} & NextField<MachineSlots<S, NoInfer<M>>> & StartRequired<C, MachineSlots<S, M>, ST> & StartWithField<S, ArgumentOf<C>> & MachineProvides<C, MachineSlots<S, M>, U>
/** (the foundation, `shem/core`) `init` builds the first state from the argument; it is required with a state Schema
 *  whose values exclude null. */
export type InitField<ST, Arg> = [ST] extends [undefined] ? { readonly init?: never }   // no state Schema, nothing to initialize
  : null extends V0<ST> ? { readonly init?: (argument: Arg) => V0<ST> } : { readonly init: (argument: Arg) => V0<ST> }

// ---------------------------------------------------------------- one-turn methods

// (unconditional, so a helper generic in the value type passes its value; `[x: never]` takes none, and
// `[x: void]` may be left out)
type Optional<T> = [result: T]
type FailArgs<E> = [error: E]
/** `emit` where nothing is emitted cannot be called (its one argument is never). */
type EmitArgs<T> = [element: T]
/** In a one-turn method, `emit`, `succeed` and `fail` act on that method's invocation, and `park` keeps it open. */
export type TurnOps<C extends Spec, S, Sg extends Signature> = Omit<MachineOps<C, S>, "emit" | "succeed" | "fail"> & {
  emit(...element: EmitArgs<Sg["emits"]>): Out
  succeed(...result: Optional<Sg["result"]>): Out
  fail(...error: FailArgs<Sg["error"]>): Out
  /**
   * Keeps this invocation open past the turn, parked: it goes on exactly as if the method were implemented by
   * `Method.implement(method)({})`, a machine that handles nothing. Its handle is in `serving[method]`; a later turn
   * ends it (`succeedFor`, `failFor`), or streams to it (`emitFor`); an end the actor did not make (its caller
   * interrupting it) is heard by `on.ended[method]`. Parking and ending one invocation in one turn is a defect
   * (decision 348).
   */
  park(): Out
}
/** A one-turn method: its `argument` is the method's, and `caller` its invocation's handle. */
export type TurnHandler<C extends Spec, S, Sg extends Signature> =
  (ctx: Omit<MachineCtx<C, S>, "caller" | "argument"> & { readonly argument: Sg["argument"]; readonly caller: Incoming<Sg> } & TurnOps<C, S, Sg>) => ReactionOf<C>
/** A method's machine, from `Method.implement`. */
// (by the parts that say what it is, not its handlers' contexts, adversarial pass 108)
export type InvocationDef<Sg extends Signature> = {
  readonly role: "invocation"; readonly _spec?: { readonly sig: Sg }; readonly children: Slots; readonly decisions: Codec
  readonly decide: (ctx: never) => unknown
}
export type MethodImpl<C extends Spec, S, Sg extends Signature> = TurnHandler<C, S, Sg> | InvocationDef<Sg>

type MethodSigs<D> = D extends ActorDefinitionBase<any, any, any> ? { readonly [K in keyof D["methods"]]: SignatureOf<D["methods"][K]> } : never
/** An actor's own handlers: the shared ones, plus the end of its method invocations. */
// (not `received` or `stop`: the actor itself has no invocation of its own to receive on, and is never removed)
export interface ActorHandlers<C extends Spec, S> extends Omit<Handlers<C, S>, "received" | "stop"> {
  // (refused, not only left out: a table held in a variable may have them, decision 261)
  readonly received?: never
  readonly stop?: never
  /** an invocation of one of my methods ended, in a way I did not make: its outcome, an `Exit` */
  // (with the sentinel key too: an actor with no methods has an empty table, which is not checked for excess keys)
  readonly ended?: { readonly [K in (keyof C["serving"] & string) | NoChild]?: K extends NoChild ? never : Handler<C, S, { readonly key: string; readonly outcome: ExitIn<By<InOf<C, S, "Ended">, "method", K>> }> }
}
/** An actor's root: what it was created with is its constructor's argument. */
type RootSig<D> = { readonly name: ""; readonly owner: ""; readonly argument: ConstructorOf<D>; readonly result: never; readonly error: never; readonly emits: never; readonly receives: never }
type RootSpec<D, ST> = Cx<"actor", RootSig<D>, Own<ST, ConstructorOf<D>>, never, never, never, {}, MethodSigs<D>, MethodSigs<D>, D> & HoldsIf<ST>
type NoSig = { readonly name: ""; readonly owner: ""; readonly argument: unknown; readonly result: never; readonly error: never; readonly emits: never; readonly receives: never }

/** How an actor definition is implemented. */
// (decision 313's refusal first, as in `NodeConfig`)
export type ImplementConfig<D extends ActorDefinitionBase<any, any, any>, ST, S extends Slots, M> = CallsKeys<S> & ModeKeys<S, M> & {
  readonly state?: ST
  readonly calls?: S
  readonly modes?: M
  readonly methods: { readonly [K in keyof D["methods"]]: MethodImpl<RootSpec<D, ST>, MachineSlots<S, M>, SignatureOf<D["methods"][K]>> }
  readonly on?: ActorHandlers<RootSpec<D, ST>, MachineSlots<S, M>>
} & NextField<MachineSlots<S, NoInfer<M>>> & StartRequired<RootSpec<D, ST>, MachineSlots<S, M>, ST> & StartWithField<S, ConstructorOf<D>>
/** Calls named like methods (none while the calls are not known). */
// (each member's calls, of calls typed as a union of records; compared as the strings the keys name)
type SharedNames<S, MI> = string extends keyof S ? never : [MI] extends [never] ? never : 0 extends 1 & MI ? never : Extract<MemberKeys<S>, KeyString<keyof MI>>
type SharedKey<S, MI> = [SharedNames<S, MI>] extends [never] ? never : "a call shares its name with a method"
/** The methods' machines, as slots: what they use the actor provides too. */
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
export type ActorImpl<D extends ActorDefinitionBase<any, any, any>, ST, S extends Slots, MI = unknown> = Def<MkSpec<"actor", NoSig, Own<ST, ConstructorOf<D>>, HandlerRun, never, never, never, {}, {}, MethodSigs<D>, MethodSigs<D>>, S> & Implemented & {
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
  interrupted: Schema.optionalKey(Schema.Literal(true)),
  unavailable: Schema.optionalKey(UnavailableFields)
})

/** The Schema of the message a handler receives, from Schemas the node has (logged: the foundation's shape). */
const messageSchema = (node: AnyDef, on: string, key?: string): Schema.Top => {
  const tag = (t: string) => Schema.Literal(t)
  const t = node.target
  switch (on) {
    case "start": return Schema.Struct({ _tag: tag("Start") })
    case "received": return Schema.Struct({ _tag: tag("Received"), value: node.role === "request" ? t!.schemas.emits : node.role === "invocation" ? t!.schemas.receives : Schema.Never })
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

/** The foundation's outcome, `{ ok, result } | { ok: false, error } | { ok: false, interrupted }`, as an `Exit`. */
// (an invocation the code now running could not serve, ticket 13: a defect, its value `Unavailable`)
export const exitOf = (o: { readonly ok: boolean; readonly result?: unknown; readonly error?: unknown; readonly interrupted?: true; readonly unavailable?: UnavailableFields }): Exit.Exit<unknown, unknown> =>
  o.ok ? Exit.succeed(o.result) : o.unavailable !== undefined ? Exit.die(unavailableOf(o.unavailable)) : o.interrupted ? Exit.interrupt() : Exit.fail(o.error)

type H = (ctx: unknown) => Reaction<unknown>
/** The handler tables, as written, by the foundation's message names. */
const TABLE: Readonly<Record<string, string>> = { start: "start", received: "received", yielded: "emitted", done: "response", ended: "ended", stopping: "stop" }
/** Each machine key's name in messages (`Method.implement`, `Call.handled`, `Mode.make`). */
const whereOf = (role: Spec["role"], name?: unknown): string =>
  role === "actor" ? `Actor.implement(${String(name)})` : role === "invocation" ? "Method.implement" : role === "request" ? "Call.handled" : "Mode.make"
/** The keys a machine record takes, by role: another (a misspelling, a foundation key) is refused. */
const KEYS: Readonly<Record<string, ReadonlyArray<string>>> = {
  actor: ["state", "calls", "modes", "next", "methods", "on", "startWith", "provides"],
  invocation: ["state", "calls", "modes", "next", "on", "uses", "provides", "startWith"],
  request: ["state", "calls", "modes", "next", "on", "uses", "provides", "startWith", "emit"],
  mode: ["state", "calls", "modes", "next", "on", "uses", "provides", "startWith", "argument", "result", "emit"]
}
const ON_KEYS: Readonly<Record<string, ReadonlyArray<string>>> = {
  actor: ["start", "emitted", "response", "ended"],
  invocation: ["start", "received", "emitted", "response", "stop"],
  request: ["start", "received", "emitted", "response", "stop"],
  mode: ["start", "emitted", "response", "stop"]
}
/** Modes made without an argument (`Mode.make` with none): entered with nothing. */
const argumentless = new WeakSet<AnyDef>()
/** Whether a mode is entered with nothing: one made without an argument, or one whose argument takes undefined (a
 *  Schema mode of `Schema.Void`, a call of a function that takes nothing). */
const takesNothing = (d: AnyDef): boolean => {
  if (argumentless.has(d)) return true
  const sc = d.role === "request" ? d.target?.schemas.argument : isInlineMode(d) ? d.schemas.state : undefined
  try { return sc !== undefined && Schema.is(sc as never)(undefined) } catch { return false }
}
/** `next`'s rule for a mode: a mode's name (enter it with the result), or a record from the result's `_tag` to a mode's
 *  name (enter it with the result's other fields; none, with nothing). A failure, or a tag the record does not name,
 *  moves nowhere. */
const nextStep = (rule: unknown, exit: Exit.Exit<unknown, unknown>): { readonly mode: string; readonly argument: unknown } | undefined => {
  if (rule === undefined || !Exit.isSuccess(exit)) return undefined
  const v = exit.value
  if (typeof rule === "string") return { mode: rule, argument: v }
  const tag = v !== null && typeof v === "object" ? (v as { _tag?: unknown })._tag : undefined
  if (typeof tag !== "string" || !Object.hasOwn(rule as object, tag)) return undefined
  const { _tag: _, ...fields } = v as Record<string, unknown>
  return { mode: (rule as Record<string, string>)[tag]!, argument: Object.keys(fields).length === 0 ? undefined : fields }
}
/** `next` names modes that end, and modes to enter: another key or target is a mistake the types report, refused here too. */
const checkNext = (where: string, next: Record<string, unknown> | undefined, modes: ModeCases | undefined, slot: Modes<Record<string, AnyDef>> | undefined): void => {
  if (next === undefined) return
  refusePrototypeKey(`${where}: next`, next)
  if (next === null || typeof next !== "object" || Array.isArray(next)) throw new Error(`${where}: next is not a record from a mode to the mode it moves to`)
  if (modes === undefined || slot === undefined) throw new Error(`${where}: next names modes, but this machine has none`)
  const isMode = (m: unknown): m is string => typeof m === "string" && Object.hasOwn(modes, m)
  for (const [k, rule] of Object.entries(next)) {
    if (!isMode(k)) throw new Error(`${where}: next.${k} is not a mode (${Object.keys(modes).join(", ")})`)
    if (isInlineMode(slot.cases[k]!)) throw new Error(`${where}: next.${k} would never apply (the mode ${k} is a Schema, which only holds data and never ends)`)
    if (typeof rule === "string") { if (!isMode(rule)) throw new Error(`${where}: next.${k} moves to ${rule}, which is not a mode`); continue }
    if (rule === null || typeof rule !== "object" || Array.isArray(rule)) throw new Error(`${where}: next.${k} is neither a mode's name nor a record from a result's _tag to a mode's name`)
    refusePrototypeKey(`${where}: next.${k}`, rule)
    for (const [tag, m] of Object.entries(rule)) if (!isMode(m)) throw new Error(`${where}: next.${k}.${tag} moves to ${String(m)}, which is not a mode`)
  }
}
/**
 * Compile a machine record to decide / evolve / outputs.
 * `argument`: the Schema of what the machine is created with (it holds it, or remembers it beside its state).
 */
const compile = (role: Spec["role"], cfg: Record<string, any>, argument: Schema.Top | undefined, extra: Record<string, unknown> = {}): AnyDef => {
  const where = whereOf(role, extra["name"])
  for (const k of Object.keys(cfg)) if (!KEYS[role]!.includes(k)) throw new Error(`${where}: ${k} is not a part of ${role === "actor" ? "an actor's implementation" : "a machine"} (${KEYS[role]!.join(", ")})`)
  const { on: table = {}, methods: _m, calls, modes, next, state, provides, ...rest } = cfg as { on?: Record<string, unknown>; methods?: unknown; calls?: Slots; modes?: ModeCases; next?: Record<string, unknown>; state?: Schema.Top; provides?: (ctx: unknown) => unknown } & Record<string, unknown>
  refusePrototypeKey(`${where}: on`, table)
  for (const k of Object.keys(table)) if (!ON_KEYS[role]!.includes(k)) throw new Error(`${where}: on.${k} is no handler of ${role === "actor" ? "an actor" : role === "invocation" ? "a method's machine" : role === "request" ? "a handled call" : "a mode"} (${ON_KEYS[role]!.join(", ")})`)
  // (a state is written as its Schema's JSON, as a part is: one `define` would refuse is refused here, decision 257)
  if (Schema.isSchema(state)) checkJson(`${where}: the state`, state)
  refusePrototypeKey(`${where}: calls`, calls)
  refusePrototypeKey(`${where}: modes`, modes)
  const children: Record<string, Slot> = { ...(calls ?? {}), ...((extra["children"] ?? {}) as Slots) }
  if (modes !== undefined) {
    for (const k of Object.keys(modes)) if (Object.hasOwn(children, k)) throw new Error(`${where}: the mode ${k} shares its name with a call (both key on.response and on.emitted): give the mode another name`)
    children[MODES] = modesSlot(modes as never) as Slot
  }
  // without a state, a machine holds its argument; with one, it remembers its argument beside it, and its state is null
  // until its `on.start` gives the first (decision 373)
  const holds = state === undefined
  const own = holds ? { state: argument ?? Schema.Null, init: argument === undefined ? () => null : (a: unknown) => a } : { state: Schema.NullOr(state), remembers: argument ?? Schema.Null }
  const turnHandlers = (extra["turnHandlers"] ?? {}) as Record<string, H>
  // (own entries only: a call or method named like an Object member, `constructor` say, is no handler, decision 264)
  const own_ = (o: unknown, k: string): unknown => (o !== undefined && o !== null && Object.hasOwn(o as object, k) ? (o as Record<string, unknown>)[k] : undefined)
  const pick = (on: string, key: string | undefined, input: Record<string, unknown>): H | undefined => {
    if (on === "methods") return turnHandlers[key!]
    const entry = own_(table, TABLE[on] ?? on)
    if (key === undefined) return entry as H | undefined
    // a mode's end and elements arrive under the mode's own name
    return own_(entry, key === MODES ? (input["key"] as string) : key) as H | undefined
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
  const { turnHandlers: _t, children: _c, ...extraRest } = extra
  const node = make(role, { ...rest, ...extraRest, ...own, children, startsFromArgument: true })
  // a handler for what its node's signature never carries would never run: refused when built (the types take a
  // helper's generic signature, which cannot decide it, decision 262)
  const never = (s: Schema.Top | undefined) => s === undefined || s.ast._tag === "Never"
  if (table["received"] !== undefined && (role === "request" || role === "invocation"))
    if (never(role === "request" ? node.target?.schemas.emits : node.target?.schemas.receives))
      throw new Error(`${where}: on.received would never run (${role === "request" ? "its callee emits nothing" : "its method receives nothing"})`)
  // (a mode written as a Schema only holds data and never ends: a response handler for it would never run)
  for (const k of Object.keys((table["response"] ?? {}) as object)) {
    const c = modes !== undefined && Object.hasOwn(modes, k) ? (children[MODES] as Modes<Record<string, AnyDef>>).cases[k] : undefined
    if (c !== undefined && isInlineMode(c)) throw new Error(`${where}: on.response.${k} would never run (the mode ${k} is a Schema, which only holds data and never ends)`)
  }
  checkNext(where, next, modes, children[MODES] as Modes<Record<string, AnyDef>> | undefined)
  const codec = (on: string, key?: string): Codec => schemaCodec(messageSchema(node, on, key))
  const decisions: Codec = {
    encode: (x) => { const s = x as HandlerRun; return { ...s, input: codec(s.on, s.key).encode(s.input) } },
    decode: (x) => { const s = x as HandlerRun; return { ...s, input: codec(s.on, s.key).decode(s.input) } }
  }
  // the operations: `enter` names a mode of my modes
  const machineOps = { ...ops, enter: (mode: string, ...a: unknown[]) => (ops.enter as (c: string, m: string, ...r: unknown[]) => Out)(MODES, mode, ...a) } as Record<string, unknown>
  delete machineOps["call"]
  const request = requestsFor(children), trigger = triggersFor(children)
  /** What a machine handler sees, from the foundation's context. */
  const view = (ctx: Record<string, unknown>): Record<string, unknown> => {
    const { children: kids, input: _i, decision: _d, request: _r, state: st, ...base } = ctx as Record<string, unknown> & { children?: Record<string, unknown> }
    const { [MODES]: mode, ...callHandles } = (kids ?? {}) as Record<string, unknown>
    // (a machine with no argument holds null, which encodes; its handlers see `undefined`, as its type says)
    return { ...base, ...(holds ? {} : { state: st }), ...(argument === undefined ? { argument: undefined } : {}),
      calls: callHandles, mode, request, trigger, ...machineOps }
  }
  // In a one-turn method, emit / succeed / fail act on the method's invocation.
  const turnOps = (caller: { id: string }) => ({
    emit: (v: unknown) => (ops.emitFor as (h: unknown, v: unknown) => Out)(caller, v),
    succeed: (...v: unknown[]) => (ops.succeedFor as (h: unknown, ...v: unknown[]) => Out)(caller, ...v),
    fail: (e: unknown) => (ops.failFor as (h: unknown, e: unknown) => Out)(caller, e),
    park: parkOut
  })
  /** The field a handler's message gives it, by name. */
  const fields = (on: string, input: Record<string, unknown>): Record<string, unknown> => {
    switch (on) {
      case "received": return { element: input["value"] }
      case "yielded": return { element: input["value"], key: input["key"] }
      case "done": return { response: exitOf(input as never), key: input["key"] }
      case "ended": return { outcome: exitOf(input as never), key: input["key"] }
      case "stopping": return { reason: input["reason"] }
      default: return {}
    }
  }
  // `next`: a mode that ended with a result moves to the mode its table names, unless its response handler entered one
  const transition = (handlerRun: HandlerRun): Out | undefined => {
    if (next === undefined || handlerRun.on !== "done" || handlerRun.key !== MODES) return undefined
    const input = handlerRun.input as Record<string, unknown>
    const step = nextStep(own_(next, input["key"] as string), exitOf(input as never))
    if (step === undefined) return undefined
    // (a mode that takes nothing is entered with nothing, whatever the result was)
    const nothing = step.argument === undefined || takesNothing((children[MODES] as Modes<Record<string, AnyDef>>).cases[step.mode]!)
    return (machineOps.enter as (m: string, ...a: unknown[]) => Out)(step.mode, ...(nothing ? [] : [step.argument]))
  }
  const run = (ctx: Record<string, unknown>, handlerRun: HandlerRun): Reaction<unknown> => {
    const r = runHandler(ctx, handlerRun), t = transition(handlerRun)
    if (t === undefined) return r
    if (r === undefined || r === null) return [t]
    const outs = Array.isArray(r) ? r : ((r as { do?: ReadonlyArray<Out> }).do ?? [])
    if (outs.some((o) => (o as { _tag?: string; child?: string })._tag === "Enter" && (o as { child?: string }).child === MODES)) return r
    return (Array.isArray(r) ? [...r, t] : { ...(r as object), do: [...outs, t] }) as unknown as Reaction<unknown>
  }
  const runHandler = (ctx: Record<string, unknown>, handlerRun: HandlerRun): Reaction<unknown> => {
    const input = handlerRun.input as Record<string, unknown>
    const h = pick(handlerRun.on, handlerRun.key, input)
    if (!h) return undefined
    if (handlerRun.on === "methods") {
      const m = input as { argument: unknown; caller: { id: string } }
      return h({ ...view(ctx), ...turnOps(m.caller), argument: m.argument, caller: m.caller })
    }
    return h({ ...view(ctx), ...fields(handlerRun.on, input) })
  }
  // a reaction object has `state` and `do` only: another key (a misspelled `do`) would drop its outputs silently, and
  // the types cannot say so, so that turn is a defect, as a handler that throws (decision 263); and a machine holding
  // its argument has no state to set
  const reacted = (r: Reaction<unknown>, handlerRun: HandlerRun): Reaction<unknown> => {
    if (r !== undefined && r !== null && typeof r === "object" && !Array.isArray(r)) {
      const name = `${TABLE[handlerRun.on] ?? handlerRun.on}${handlerRun.key === undefined ? "" : `.${handlerRun.key === MODES ? String((handlerRun.input as Record<string, unknown>)["key"]) : handlerRun.key}`}`
      const bad = Object.keys(r).filter((k) => k !== "state" && k !== "do")
      if (bad.length > 0) throw new Error(`${where}: the ${name} handler answered ${bad.map((k) => `"${k}"`).join(", ")}; a reaction is outputs, or { state, do }`)
      if (holds && "state" in r) throw new Error(`${where}: the ${name} handler answered a state, but this machine declares none (it holds its argument): declare a state, or answer outputs`)
    }
    return r
  }
  const runChecked = (ctx: Record<string, unknown>, handlerRun: HandlerRun): Reaction<unknown> => reacted(run(ctx, handlerRun), handlerRun)
  // a turn's reaction, worked out once (ticket 522): the engine asks for it to decide, to evolve the state (while
  // deciding, then applying the turn's log) and for the outputs (while deciding, then reading the log), each time from
  // the same node state by the same decision object, so the handler ran five times a turn. Handlers are pure (decision
  // 373), so one run serves them all: kept by the decision, for the state it was run on. A decision read back from a
  // log (a replay) is a new object, and runs the handler again; one asked on another state runs it again too.
  const reactions = new WeakMap<HandlerRun, { readonly state: unknown; readonly reaction: Reaction<unknown> }>()
  const reactionOf = (ctx: Record<string, unknown>, handlerRun: HandlerRun): Reaction<unknown> => {
    const kept = reactions.get(handlerRun)
    if (kept !== undefined && kept.state === ctx["state"]) return kept.reaction
    const reaction = runChecked(ctx, handlerRun)
    reactions.set(handlerRun, { state: ctx["state"], reaction })
    return reaction
  }
  // an actor's first state is its `on.start`'s, worked out when the actor is created (as its creation is refused if
  // that throws or does not encode, decision 212): it has no ancestors, no open calls and serves nothing yet; its
  // Start turn runs `on.start` again for its outputs (handlers are pure, decision 373)
  const start = own_(table, "start")
  const init = role === "actor" && !holds && typeof start === "function" ? (argument: unknown): unknown => {
    const r = reacted((start as H)({
      ...view({ state: null, argument, caller: undefined, callee: undefined, children: {}, provided: {}, self: undefined,
        serving: Object.fromEntries(((extra["served"] ?? []) as string[]).map((m) => [m, {}])) })
    }), { on: "start", input: { _tag: "Start" } })
    return r !== undefined && r !== null && !Array.isArray(r) && "state" in (r as object) ? (r as { state: unknown }).state : null
  } : undefined
  return declaringNext(next, {
    ...node,
    ...(init ? { init } : {}),
    decisions,
    ...(provides === undefined ? {} : { provides: (ctx: Record<string, unknown>) => provides(view(ctx)) }),
    decide: (ctx: Record<string, unknown> & { input: { _tag: string } & Record<string, unknown> }): HandlerRun | undefined => {
      const [on, key] = route(ctx.input)
      const handlerRun: HandlerRun = { on, ...(key === undefined ? {} : { key }), input: ctx.input }
      // a one-turn method always takes its turn, so the invocation ends (void ends by itself)
      if (on === "methods") return turnHandlers[key!] ? handlerRun : undefined
      return reactionOf(ctx, handlerRun) === undefined ? undefined : handlerRun
    },
    evolve: (st: unknown, handlerRun: HandlerRun, ctx: Record<string, unknown>) => {
      const r = reactionOf(ctx, handlerRun)
      return r !== undefined && !Array.isArray(r) && "state" in (r as object) ? (r as { state: unknown }).state : st
    },
    outputs: (ctx: Record<string, unknown> & { decision: HandlerRun }) => {
      const r = reactionOf(ctx, ctx.decision)
      return r === undefined ? [] : Array.isArray(r) ? r : ((r as { do?: ReadonlyArray<Out> }).do ?? [])
    }
  } as unknown as AnyDef)
}
/** Each machine's `next` table, as written (checked by `checkNext`): what the route serving a type's modes reads
 *  (ticket 511, `nextOf`). By the compiled node, and by the implementation `Actor.implement` makes of it (a copy). */
const nextTables = new WeakMap<object, Readonly<Record<string, unknown>>>()
const declaringNext = (next: Record<string, unknown> | undefined, d: AnyDef): AnyDef => {
  if (next !== undefined) nextTables.set(d, next)
  return d
}
/** A machine's `next` table as written, if it has one: a mode's name, or a record from a result's `_tag` to a mode's
 *  name, by the mode that ends. */
export const nextOf = (d: object): Readonly<Record<string, unknown>> | undefined => nextTables.get(d)

// ---------------------------------------------------------------- constructors

/**
 * Implement an actor definition.
 *
 *     const clock = Actor.implement(Clock)({
 *       methods: {
 *         wait: Method.implement(Clock.methods.wait)({}), // parked until the clock ends it
 *         tick: ({ serving, succeedFor }) =>               // one turn: ends every waiting invocation
 *           Object.values(serving.wait).map((h) => succeedFor(h, "tock"))
 *       }
 *     })
 */
/** A reaction's keys besides `state` and `do`: none for outputs. (A handler's return type is inferred, and a function
 *  type's assignability checks no excess keys, so `{ state, does: [...] }` compiled: these read the inferred type.) */
type ExcessOf<R> = R extends ReadonlyArray<unknown> | undefined | null | void ? never : R extends object ? Exclude<keyof R, "state" | "do"> : never
type ReactionExcess<F> = F extends (...a: never) => infer R ? ExcessOf<R> : never
/** The handlers whose reaction has another key, each with it (none while the methods are not known). */
type ReactionNames<H> = 0 extends 1 & H ? never : { [K in keyof H]: [ReactionExcess<H[K]>] extends [never] ? never : `${K & string}: ${ReactionExcess<H[K]> & string}` }[keyof H]
type ReactionKey<H> = [ReactionNames<H>] extends [never] ? never : "a reaction is outputs, or { state, do }: a method's reaction has another key"
/** A handler whose reaction has another key: its type then asks for a reaction that cannot be written, and the error
 *  names the key, on the handler's own line. */
export interface NotAReaction<K> { readonly "a reaction is outputs, or { state, do }; this one has another key": K }
type Guarded<F> = [ReactionExcess<F>] extends [never] ? unknown : (...a: never) => NotAReaction<ReactionExcess<F>>
/** A machine's `on`, as written (`ON`, inferred, so each handler's reaction is read as written), against the handlers
 *  it may have (`H`): a key `H` does not have is `never` (as the excess-key check `ON` would otherwise disable), and a
 *  handler whose reaction has another key is refused (decision 393). */
// (a handler `H` refuses, typed `never`, is left to `H`: reading its inferred type there would be circular)
type OnGuard<ON, H> = { readonly [K in keyof ON as K extends keyof H ? K : never]: K extends keyof H
  ? [NonNullable<H[K]>] extends [never] ? unknown
  : NonNullable<ON[K]> extends (...a: never) => unknown ? Guarded<ON[K]>
    : { readonly [J in keyof ON[K]]: J extends keyof NonNullable<H[K]> ? Guarded<ON[K][J]> : never }
  : never }
  // (a key `H` does not have: optional, so it is refused on its own line, not by reducing the whole `on` to `never`)
  & { readonly [K in keyof ON as K extends keyof H ? never : K]?: never }
// (Partial: a handler `H` refuses, typed `never`, stays optional, refused on its line; `ON` is inferred there alone)
type OnChecked<ON, H> = { readonly on?: Partial<ON> & OnGuard<ON, H> }
export const implement = <D extends ActorDefinitionBase<any, any, any>>(definition: D) => <ST extends PureSchema | undefined = undefined, S extends Slots = {}, M extends ModeCases = {}, MI = unknown, ON = unknown>(
  // a key that names no method of the definition (a misspelling) is an error
  // (a key compared as the string it names at run time: `1:` implements the method defined as `1:`; decision 284)
  cfg: ImplementConfig<D, ST, S, M> & { readonly methods: MI & { readonly [K in keyof MI as `${K & (string | number)}` extends keyof D["methods"] ? never : K]: `"${K & (string | number)}" is not a method of ${D["name"]}` } }
    // `provides`: what the calls and the methods' machines use
    & MachineProvides<RootSpec<D, ST>, MachineSlots<S, M> & MethodSlots<MI>, {}>
    // a call may not share its name with a method (both are the actor's slots)
    & { readonly [K in SharedKey<S, MI>]: SharedNames<S, MI> }
    // a one-turn method's reaction has no key but `state` and `do` (a misspelled `do` was dropped: adversarial pass 80)
    & { readonly [K in ReactionKey<MI>]: ReactionNames<MI> }
    & OnChecked<ON, ActorHandlers<RootSpec<D, ST>, MachineSlots<S, M>>>
  // (`NoInfer`: the state and calls come from the config, never from an `Actor.Implementation` annotation)
): ActorImpl<D, NoInfer<ST>, NoInferU<MachineSlots<S, M>>, MI> => {
  const methods = cfg.methods as Record<string, unknown>
  refusePrototypeKey(`Actor.implement(${definition.name}): methods`, methods)
  // (before the spread, which drops a prototype set by a key written `__proto__`)
  refusePrototypeKey(`Actor.implement(${definition.name}): calls`, (cfg as { calls?: unknown }).calls)
  const calls = { ...((cfg as { calls?: Slots }).calls ?? {}) }
  const served: string[] = [], turns: Record<string, Definition<Signature>> = {}, turnHandlers: Record<string, H> = {}
  const methodSlots: Record<string, Slot> = {}
  for (const [k, impl] of Object.entries(methods)) {
    // (every method is a slot of the actor: its machines, or a one-turn method's parked invocations)
    if (!Object.hasOwn(definition.methods, k)) throw new Error(`Actor.implement(${definition.name}): ${k} is not a method of ${definition.name}`)
    if (Object.hasOwn(calls, k)) throw new Error(`Actor.implement(${definition.name}): the call ${k} shares its name with a method`)
    if (k === MODES) throw new Error(`Actor.implement(${definition.name}): ${k} is a name Shem keeps`)
    const m = (definition.methods as Record<string, Definition<Signature>>)[k]!
    if (typeof impl === "function") {
      turns[k] = m; turnHandlers[k] = impl as H
      // a one-turn method's invocation parked (`park()`) goes on as one a machine that handles nothing holds
      methodSlots[k] = servedSlot(method(m as never)({} as never) as AnyDef)
    } else {
      const d = impl as AnyDef
      if (d === null || typeof d !== "object" || d.role !== "invocation") throw new Error(`Actor.implement(${definition.name}): the method ${k} is implemented neither by a handler (one turn) nor by Method.implement(${definition.name}.methods.${k})({ … }) (many turns)`)
      methodSlots[k] = servedSlot(d)
    }
    served.push(k)
  }
  // `ended` hears an invocation of a method end (a method's machine's, or a parked one's): not one of another name
  for (const k of Object.keys((cfg as { on?: { ended?: object } }).on?.ended ?? {}))
    if (!served.includes(k)) throw new Error(`Actor.implement(${definition.name}): on.ended.${k} would never run (${k} is not a method)`)
  // the actor itself is never removed and has no invocation of its own: stop and received would never run
  for (const k of ["stop", "received"] as const)
    if ((cfg as { on?: Record<string, unknown> }).on?.[k] !== undefined) throw new Error(`Actor.implement(${definition.name}): on.${k} would never run (the actor itself ${k === "stop" ? "is never removed" : "has no invocation of its own"})`)
  const { methods: _m, ...rest } = cfg as Record<string, unknown>
  const node = compile("actor", rest, (definition as { constructorSchema?: Schema.Top }).constructorSchema, { name: definition.name, children: methodSlots, served, turns, turnHandlers })
  const impl = declaringNext(nextOf(node) as Record<string, unknown> | undefined, { ...node, definition } as never) as AnyDef & { definition: D }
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

/** A method's implementation that lasts many turns: one machine per invocation, for as long as it lasts. */
export const method = <Sg extends Signature>(m: Method<Sg>) => <ST extends PureSchema | undefined = undefined, S extends Slots = {}, M extends ModeCases = {}, U = {}, ON = unknown>(
  cfg: NodeConfig<Cx<"invocation", Sg, Own<ST, Sg["argument"]>, Sg["result"], Sg["error"], Sg["emits"], U> & HoldsIf<ST>, ST, S, U, M>
    & OnChecked<ON, Handlers<Cx<"invocation", Sg, Own<ST, Sg["argument"]>, Sg["result"], Sg["error"], Sg["emits"], U> & HoldsIf<ST>, MachineSlots<S, M>>>
): Def<MkSpec<"invocation", Sg, Own<ST, Sg["argument"]>, HandlerRun, Sg["result"], Sg["error"], Sg["emits"], UsesOf<U, MachineSlots<S, M>>, never>, NoInferU<MachineSlots<S, M>>> =>
  compile("invocation", cfg as never, (m as unknown as Definition<Signature>).schemas.argument, { target: m }) as never

/** A call with handlers of its own (for one request of `d`, a function or an actor's method). It ends with its
 *  callee unless it ends first. */
// (and a choice of definitions, `c ? F : G`: an invariant `Definition<Sg>` infers `Sg` from its first member alone, so
// a second signature reads the definition's own type, decision 291)
export const handled: {
  <Sg extends Signature, ST extends PureSchema | undefined = undefined, S extends Slots = {}, M extends ModeCases = {}, ES extends PureSchema | undefined = undefined, U = {}, ON = unknown>(
    d: Definition<Sg>,
    cfg: { readonly emit?: ES } & NodeConfig<Cx<"request", Sg, Own<ST, Sg["argument"]>, Sg["result"], Sg["error"], TypeOf<ES>, U> & HoldsIf<ST>, ST, S, U, M>
      & OnChecked<ON, Handlers<Cx<"request", Sg, Own<ST, Sg["argument"]>, Sg["result"], Sg["error"], TypeOf<ES>, U> & HoldsIf<ST>, MachineSlots<S, M>>>
  ): RequestDef<Sg, Own<ST, Sg["argument"]>, TypeOf<ES>, UsesOf<U, MachineSlots<S, M>>, NoInferU<MachineSlots<S, M>>>
  <D extends Definition<any>, ST extends PureSchema | undefined = undefined, S extends Slots = {}, M extends ModeCases = {}, ES extends PureSchema | undefined = undefined, U = {}, ON = unknown>(
    d: D,
    cfg: { readonly emit?: ES } & NodeConfig<Cx<"request", SignatureOfU<D>, Own<ST, SignatureOfU<D>["argument"]>, SignatureOfU<D>["result"], SignatureOfU<D>["error"], TypeOf<ES>, U> & HoldsIf<ST>, ST, S, U, M>
      & OnChecked<ON, Handlers<Cx<"request", SignatureOfU<D>, Own<ST, SignatureOfU<D>["argument"]>, SignatureOfU<D>["result"], SignatureOfU<D>["error"], TypeOf<ES>, U> & HoldsIf<ST>, MachineSlots<S, M>>>
  ): RequestDef<SignatureOfU<D>, Own<ST, SignatureOfU<D>["argument"]>, TypeOf<ES>, UsesOf<U, MachineSlots<S, M>>, NoInferU<MachineSlots<S, M>>>
} = (d: Definition<any>, cfg: object) => compile("request", cfg as never, (d as Definition<Signature>).schemas.argument, { target: d }) as never
type SignatureOfU<D> = D extends Definition<infer Sg> ? Sg : never
// (one node type, its signature as given, so a helper generic over a signature decides its `uses`; a definition
// typed as a union is read across its members where it is called: `request`, `trigger` and `startWith`)
type RequestDef<Sg extends Signature, V, E, U, S extends Slots> = Def<MkSpec<"request", Sg, V, HandlerRun, Sg["result"], Sg["error"], E, U, never>, S>

type ModeSig<IS> = { readonly name: ""; readonly owner: ""; readonly argument: TypeOf<IS, undefined>; readonly result: never; readonly error: never; readonly emits: never; readonly receives: never }
/** A mode with behavior of its own (in `modes`; a mode that only holds data is written as its Schema). */
export const mode = <IS extends PureSchema | undefined = undefined, ST extends PureSchema | undefined = undefined, S extends Slots = {}, M extends ModeCases = {}, XS extends PureSchema | undefined = undefined, ES extends PureSchema | undefined = undefined, U = {}, ON = unknown>(
  // a mode without a `result` ends with none (void)
  // (no `received`: a mode is entered without a handle, so no element ever reaches it, decision 261)
  cfg: { readonly argument?: IS; readonly result?: XS; readonly emit?: ES } & NodeConfig<Cx<"mode", ModeSig<IS>, Own<ST, TypeOf<IS, undefined>>, TypeOf<XS, void>, never, TypeOf<ES>, U> & HoldsIf<ST>, ST, S, U, M> & { readonly on?: { readonly received?: never } }
    & OnChecked<ON, Handlers<Cx<"mode", ModeSig<IS>, Own<ST, TypeOf<IS, undefined>>, TypeOf<XS, void>, never, TypeOf<ES>, U> & HoldsIf<ST>, MachineSlots<S, M>>>
): Def<MkSpec<"mode", ModeSig<IS>, Own<ST, TypeOf<IS, undefined>>, HandlerRun, TypeOf<XS, void>, never, TypeOf<ES>, UsesOf<U, MachineSlots<S, M>>, never>, NoInferU<MachineSlots<S, M>>> => {
  if ((cfg as { on?: Record<string, unknown> }).on?.["received"] !== undefined) throw new Error("Mode.make: on.received would never run (a mode is entered without a handle: no element reaches it)")
  const d = compile("mode", cfg as never, (cfg as { argument?: Schema.Top }).argument)
  if ((cfg as { argument?: Schema.Top }).argument === undefined) argumentless.add(d)
  return d as never
}
