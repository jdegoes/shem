/**
 * Interception (decisions 333, 340 and 347). An interceptor applies to what it is given: an implementation gives an
 * implementation (server-side: installed with it, seen by every caller), a client gives a client (client-side: seen by those
 * who call through it, deploying nothing).
 *
 *     Fn.intercept(Price, around)(price)          // server-side: an implementation's Layer
 *     Fn.intercept(Price, around)(Fn.client(Price))   // client-side: a client
 *     Fn.intercept(quote, around)                 // client-side: a client, a composite included
 *     Actor.intercept(Desk, { quote: around })(Actor.client(Desk)())   // client-side, method by method
 *     Actor.interceptAll(Desk, around)(client)                         // client-side, every message
 *
 * `around(argument, next, call)` runs in place of each call: it may run `next` (the call as made), `call(argument)`
 * (with an argument it chose), change what either answers, or answer without them. Laws: the identity interceptor
 * (`(_, next) => next`) changes nothing; two interceptors compose into one; `intercept` agrees with `interceptAll`
 * on its methods and leaves the rest alone. An intercepted call that answers one value has `trigger` and `triggerAt`,
 * which fork it in this process, as a composite's do; an intercepted actor call has no `submit` (a receipt names an
 * invocation of the actor, and the interceptor is not one).
 *
 * An actor's methods intercepted on its implementation (server-side: installed with it, catching messages sent from
 * inside turns too) run between two functions, `before` and `after` (`Actor.before`, `Actor.after`): see
 * intercept-server.ts (decision 349). `{ before, after }` intercepts a client too; an `around` intercepts a client
 * only, since a method's turn changes the actor's state and cannot be run again as `next` may be.
 */
import { Cause, Effect, Layer, Schema } from "effect"
import type { Channel } from "effect"
import * as Ch from "effect/Channel"
import type { ActorDefinitionBase, ActorId } from "./actor.js"
import type { Fn, Sig, Signature, SignatureOf } from "./function.js"
import type { ArgsAll, ArgsOf, ArgumentsOfSigs } from "./actor.js"
import type { Call, MessageOf, NotUnion, SignatureOfMessage, Streams } from "./forms.js"
import type { AnyClient, Client, ClientRequirements, FnClient, Implementation as _I, ProvidedFn } from "./launch.js"
import { intercept as interceptImplementation, oneValueClient } from "./launch.js"
import type { TimerRef } from "./timers.js"
import { fnClient } from "./launch.js"
import type { FnAvailableOf } from "./launch.js"
import { after as afterDef, afterAll as afterAllDef, before as beforeDef, beforeAll as beforeAllDef, interceptImplementation as interceptActorImplementation, oneValueMethods } from "./intercept-server.js"
import type { AnyActorImpl } from "./implement.js"

type Around<Sg extends Signature, R, R2> = (argument: Sg["argument"], next: Call<Sg, R>, call: (...argument: ArgsOf<Sg["argument"]>) => Call<Sg, R>) => Call<Sg, R | R2>
const never = (s: Schema.Top) => s.ast._tag === "Never"
const isClient = (c: unknown): c is AnyClient => typeof c === "function" && typeof (c as { schemas?: unknown }).schemas === "object"
const isLayer = (l: unknown): boolean => Layer.isLayer(l)
type Call1 = (argument?: unknown) => Effect.Effect<unknown, unknown, any> | Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown, any>
const streamsOf = (schemas: { readonly emits: Schema.Top; readonly receives: Schema.Top }) => !never(schemas.emits) || !never(schemas.receives)

/** A call, intercepted: `around` given the call as made, lazily, and the call itself. */
const wrap = (what: string, call: Call1, around: (argument: unknown, next: unknown, call: Call1) => unknown, schemas: Record<string, Schema.Top> & { readonly emits: Schema.Top; readonly receives: Schema.Top }, description?: string): unknown => {
  const streams = streamsOf(schemas)
  const lazily = (argument?: unknown) => streams
    ? Ch.unwrap(Effect.sync(() => call(argument) as Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown, any>))
    : Effect.suspend(() => call(argument) as Effect.Effect<unknown, unknown, any>)
  const intercepted = (argument?: unknown) => around(argument, lazily(argument), lazily) as never
  return streams ? Object.assign(intercepted, { schemas, description }) : oneValueClient(what, intercepted as never, schemas as never, description)
}

/** A function's client, intercepted (client-side): the client's type kept, its calls needing what `around`'s do too. */
type Intercepted<C, R2> = FnClient<SigOfClient<C>, RequirementsOf<C> | R2>
type SigOfClient<C> = C extends { readonly "~signature"?: infer Sg extends Signature } ? Sg : never
type RequirementsOf<C> = C extends { readonly "~requirements"?: () => infer R } ? R : never

/**
 * Intercept a function. Given its definition, `Fn.intercept(F, around)` applies to an implementation of `F` (its
 * Layer: server-side) or a client of `F` (client-side). Given a client, a composite included, `Fn.intercept(client, around)`
 * is that client intercepted.
 */
// (one signature, not overloads by the target's kind: an overloaded call given inline as another's target was resolved
// before its own types were known, so `Fn.intercept(Fn.intercept(c, f), g)` did not infer, as for `Fn.zip`)
type SigOfTarget<T> = T extends Fn<infer Sg> ? (T extends { readonly kind: "function" } ? Sg : SigOfClient<T>) : SigOfClient<T>
type InterceptedTarget<T, R2> = T extends Fn<infer Sg> & { readonly kind: "function" } ? {
  <A, E, R>(implementation: Layer.Layer<A | ProvidedFn<Sg>, E, R>): Layer.Layer<A | ProvidedFn<Sg>, E, R | R2>
  <C extends AnyClient & { readonly "~signature"?: Sg }>(client: C): Intercepted<C, R2>
} : Intercepted<T, R2>
export const fnIntercept: <T extends AnyClient | Fn<any>, R2 = never>(target: T, around: Around<SigOfTarget<T>, T extends AnyClient ? RequirementsOf<T> : never, R2>) => InterceptedTarget<T, R2> = ((target: unknown, around: (argument: unknown, next: unknown, call: Call1) => unknown) => {
  if (isClient(target)) return wrap("an intercepted client", target as unknown as Call1, around, target.schemas as never, target.description)
  const f = target as Fn<Signature>
  if ((f as { kind?: string })?.kind !== "function") throw new Error("Fn.intercept: give a function's definition, or a client")
  const serverSide = interceptImplementation(f, around as never)
  return (t: unknown) => {
    if (isLayer(t)) return serverSide(t as never)
    if (isClient(t)) {
      if (t.schemas.argument !== f.schemas.argument && t.schemas.result !== f.schemas.result && t.schemas.error !== f.schemas.error)
        throw new Error(`Fn.intercept(${String(f.name)}): the client is not one of ${String(f.name)}`)
      return wrap(`${String(f.name)}, intercepted`, t as unknown as Call1, around, t.schemas as never, t.description)
    }
    throw new Error(`Fn.intercept(${String(f.name)}): give an implementation (a Layer) or a client`)
  }
}) as never

// ---- Actors (client-side: on a client)

type MethodSig<D extends ActorDefinitionBase<any, any, any>, K> = SignatureOf<D["methods"][K & keyof D["methods"]]>
declare const ID: unique symbol
type MethodCallV<Sg extends Signature, R> = ((...argument: ArgsAll<Sg["argument"], ArgumentsOfSigs<Sg>>) => Call<Sg, R>) & (Streams<Sg> extends true ? {} : {
  readonly trigger: (...argument: ArgsAll<Sg["argument"], ArgumentsOfSigs<Sg>>) => Effect.Effect<void, never, R>
  readonly triggerAt: (at: Date, ...argument: ArgsAll<Sg["argument"], ArgumentsOfSigs<Sg>>) => Effect.Effect<TimerRef, never, R>
})
/** An actor's client, intercepted (client-side): each method a call, with `trigger` and `triggerAt` where it answers one
 *  value, and no `submit`; `Actor.idOf` gives the actor it calls. */
export type InterceptedClient<D extends ActorDefinitionBase<any, any, any>, R = ClientRequirements<D>> =
  { readonly [K in keyof D["methods"] & string]: MethodCallV<MethodSig<D, K>, R> } & { readonly [ID]: ActorId<D["name"], D> }
type ActorClientLike<D extends ActorDefinitionBase<any, any, any>> = Client<D> | InterceptedClient<D, any>
/** A method's `before`: a function from its argument to its argument, failing as it fails (`Actor.before`). */
export type BeforeSig<D extends ActorDefinitionBase<any, any, any>, K, N extends string = string> = Sig<N, "", MethodSig<D, K>["argument"], MethodSig<D, K>["argument"], MethodSig<D, K>["error"], never, never>
/** What a method's `after` is given: the argument it ran with, and its outcome. */
export type AfterArgument<Sg extends Signature> =
  | { readonly argument: Sg["argument"]; readonly ok: true; readonly result: Sg["result"] }
  | { readonly argument: Sg["argument"]; readonly ok: false; readonly error: Sg["error"] }
/** A method's `after`: a function from its argument and outcome to its answer (`Actor.after`). */
export type AfterSig<D extends ActorDefinitionBase<any, any, any>, K, N extends string = string> = Sig<N, "", AfterArgument<MethodSig<D, K>>, MethodSig<D, K>["result"], MethodSig<D, K>["error"], never, never>
/** A method intercepted by functions, on an implementation (server-side) or a client (client-side). */
export interface BeforeAfter<D extends ActorDefinitionBase<any, any, any>, K> {
  readonly before?: Fn<BeforeSig<D, K, any>>
  readonly after?: Streams<MethodSig<D, K>> extends true ? never : Fn<AfterSig<D, K, any>>
}
type MethodSpec<D extends ActorDefinitionBase<any, any, any>, K, R2> = Around<MethodSig<D, K>, ClientRequirements<D>, R2> | BeforeAfter<D, K>
type RecordArounds<D extends ActorDefinitionBase<any, any, any>, R2> = { readonly [K in keyof D["methods"] & string]?: MethodSpec<D, K, R2> }
/** The functions a record of `{ before, after }` calls, as an implementation's requirements. */
type SpecRequirements<A> = { [K in keyof A]: A[K] extends { readonly before?: infer B; readonly after?: infer F } ? FnRequirement<B> | FnRequirement<F> : never }[keyof A]
type FnRequirement<F> = F extends Fn<infer Sg> ? FnAvailableOf<Sg> : never
/** What a record's `around`s need beyond the calls they wrap. */
type AroundRequirements<A> = { [K in keyof A]: A[K] extends (...a: never) => infer C ? (C extends Effect.Effect<any, any, infer R> ? R : C extends Channel.Channel<any, any, any, any, any, any, infer R> ? R : never) : never }[keyof A]
/** Whether every method's interception is `{ before, after }`: then an implementation may be intercepted too. */
type AllBeforeAfter<A> = { [K in keyof A]: A[K] extends (...a: never) => unknown ? false : true }[keyof A] extends true ? true : [keyof A] extends [never] ? true : false
/** An interceptor of every message: parametric in the message, so each answers at its own type. */
export type AroundAll<D extends ActorDefinitionBase<any, any, any>, R2> = <M extends MessageOf<D>>(message: M, next: Call<SignatureOfMessage<M>, any>) => Call<SignatureOfMessage<M>, any | R2>

const ID_KEY = Symbol.for("shem/actor-id")
const interceptActor = (where: string, d: ActorDefinitionBase<any, any, any>, aroundOf: (tag: string) => ((argument: unknown, next: unknown, call: Call1) => unknown) | undefined,
  serverSide?: () => Readonly<Record<string, { readonly before?: never; readonly after?: never }>>) =>
  (client: unknown): unknown => {
    if ((client as { role?: string } | null)?.role === "actor") {
      if (serverSide === undefined) throw new Error(`${where}: an around intercepts a client; an implementation is intercepted by { before, after } functions (a method's turn changes the actor's state, so it cannot be run again as next may be, decision 349)`)
      return interceptActorImplementation(where, d, serverSide(), client)
    }
    if (Layer.isLayer(client)) throw new Error(`${where}: give an actor's client, or its implementation (not a Layer)`)
    if (typeof client !== "object" || client === null || !(ID_KEY in client)) throw new Error(`${where}: give an actor's client (Actor.client, Actor.fromId or Actor.create)`)
    const out: Record<string | symbol, unknown> = { [ID_KEY]: (client as Record<symbol, unknown>)[ID_KEY] }
    for (const [tag, m] of Object.entries(d.methods as unknown as Record<string, { schemas: Record<string, Schema.Top> & { emits: Schema.Top; receives: Schema.Top }; description?: string }>)) {
      const call = (client as Record<string, Call1>)[tag]
      if (call === undefined) throw new Error(`${where}: the client has no method ${tag}; is it ${d.name}'s?`)
      const around = aroundOf(tag)
      out[tag] = around === undefined
        ? (streamsOf(m.schemas) ? call : oneValueClient(`${d.name}.${tag}`, call as never, m.schemas as never, m.description))
        : wrap(`${d.name}.${tag}, intercepted`, call, around, m.schemas, m.description)
    }
    return out
  }

/**
 * Intercept an actor's methods, each by its own interceptor (the record form; a method left out is not
 * intercepted): `Actor.intercept(Desk, { quote: around })(client)` is the client with `quote` intercepted (client-side).
 */
export const actorIntercept = <D extends ActorDefinitionBase<any, any, any>, A extends RecordArounds<D, any>>(d: D, arounds: A): NotUnion<D, AllBeforeAfter<A> extends true ? {
  <I extends AnyActorImpl & { readonly definition: D }>(implementation: I): I & { readonly "~shem/calls"?: SpecRequirements<A> }
  (client: ActorClientLike<D>): InterceptedClient<D, ClientRequirements<D> | SpecRequirements<A>>
} : (client: ActorClientLike<D>) => InterceptedClient<D, ClientRequirements<D> | SpecRequirements<A> | Exclude<AroundRequirements<A>, ClientRequirements<D>>>> => {
  if ((d as { kind?: string })?.kind !== "actor") throw new Error(`Actor.intercept: give an actor's definition`)
  const specs = (arounds ?? {}) as Record<string, unknown>
  for (const k of Object.keys(specs)) {
    if (!Object.hasOwn(d.methods, k)) throw new Error(`Actor.intercept: ${d.name} has no method ${k}`)
    const v = specs[k]
    if (typeof v === "function") continue
    if (typeof v !== "object" || v === null) throw new Error(`Actor.intercept: the interceptor of ${k} is neither a function nor { before, after }`)
    for (const key of Object.keys(v)) if (key !== "before" && key !== "after") throw new Error(`Actor.intercept: the interceptor of ${k} has ${key}; give before, after`)
    for (const kind of ["before", "after"] as const) {
      const f = (v as Record<string, unknown>)[kind]
      if (f !== undefined && (typeof f !== "object" || f === null || (f as { kind?: string }).kind !== "function")) throw new Error(`Actor.intercept: ${k}.${kind} is not a function's definition (Actor.${kind}(${d.name}, "${k}", name))`)
    }
  }
  const allSpecs = Object.values(specs).every((v) => typeof v !== "function")
  return interceptActor("Actor.intercept", d, (tag) => {
    if (!Object.hasOwn(specs, tag)) return undefined
    const v = specs[tag]
    return typeof v === "function" ? v as never : beforeAfterAround(v as { before?: Fn<any>; after?: Fn<any> })
  }, allSpecs ? () => specs as never : undefined) as never
}
/** `{ before, after }` on a client (client-side): before, the call with what it answers, then after on its outcome. */
const beforeAfterAround = (spec: { before?: Fn<any>; after?: Fn<any> }) => (argument: unknown, _next: unknown, call: Call1): unknown => {
  const before = spec.before === undefined ? undefined : fnClient(spec.before as never) as unknown as (a: unknown) => Effect.Effect<unknown, unknown, any>
  const after = spec.after === undefined ? undefined : fnClient(spec.after as never) as unknown as (a: unknown) => Effect.Effect<unknown, unknown, any>
  const run = (a: unknown) => after === undefined ? call(a) : Effect.flatMap(Effect.exit(call(a) as Effect.Effect<unknown, unknown, any>), (exit) =>
    exit._tag === "Success" ? after({ argument: a, ok: true, result: exit.value })
      : Cause.findErrorOption(exit.cause)._tag === "Some" ? after({ argument: a, ok: false, error: (Cause.findErrorOption(exit.cause) as { value: unknown }).value })
      : Effect.failCause(exit.cause))
  if (before === undefined) return run(argument)
  const first = Effect.flatMap(before(argument), run as (a: unknown) => Effect.Effect<unknown, unknown, any>)
  return streamsOfCall(call) ? Ch.unwrap(Effect.map(before(argument), (a) => call(a) as never)) : first
}
const streamsOfCall = (call: Call1) => (call as { "~streams"?: boolean })["~streams"] === true
/** A method's `before` (decision 349): a function named `name` from its argument to its argument, failing as the
 *  method fails. Its success is the argument the method runs with; its failure answers the call. */
export const actorBefore = <D extends ActorDefinitionBase<any, any, any>, K extends keyof D["methods"] & string, const N extends string>(d: D, method: K, name: N): Fn<BeforeSig<D, K, N>> => beforeDef(d, method, name) as never
/** A method's `after` (decision 349): a function named `name` from the argument the method ran with and its outcome
 *  to its answer, which answers the call in the method's place. */
export const actorAfter = <D extends ActorDefinitionBase<any, any, any>, K extends keyof D["methods"] & string, const N extends string>(d: D, method: K, name: N): Streams<MethodSig<D, K>> extends true ? never : Fn<AfterSig<D, K, N>> => afterDef(d, method, name) as never
/**
 * Intercept every message of an actor (the sum form): `around(message, next)` is parametric in the message, so it
 * suits logging, metrics, retries, authorization by tag. `Actor.interceptAll(Desk, around)(client)` (client-side).
 */
export const actorInterceptAll: {
  <D extends ActorDefinitionBase<any, any, any>, R2 = never>(d: D, around: AroundAll<D, R2>): NotUnion<D, (client: ActorClientLike<D>) => InterceptedClient<D, ClientRequirements<D> | R2>>
  <D extends ActorDefinitionBase<any, any, any>, B extends Fn<BeforeAllSig<D, any>> | undefined = undefined, F extends Fn<AfterAllSig<D, any>> | undefined = undefined>(d: D, spec: { readonly before?: B; readonly after?: F }): NotUnion<D, {
    <I extends AnyActorImpl & { readonly definition: D }>(implementation: I): I & { readonly "~shem/calls"?: FnRequirement<B> | FnRequirement<F> }
    (client: ActorClientLike<D>): InterceptedClient<D, ClientRequirements<D> | FnRequirement<B> | FnRequirement<F>>
  }>
} = (d: ActorDefinitionBase<any, any, any>, around: unknown): never => {
  if ((d as { kind?: string })?.kind !== "actor") throw new Error(`Actor.interceptAll: give an actor's definition`)
  if (typeof around === "function") return interceptActor("Actor.interceptAll", d, (tag) => (argument, next) => (around as (m: unknown, n: unknown) => unknown)({ _tag: tag, argument }, next)) as never
  if (typeof around !== "object" || around === null) throw new Error(`Actor.interceptAll: the interceptor is neither a function nor { before, after }`)
  for (const key of Object.keys(around)) if (key !== "before" && key !== "after") throw new Error(`Actor.interceptAll: the interceptor has ${key}; give before, after`)
  const spec = around as { readonly before?: Fn<any>; readonly after?: Fn<any> }
  for (const kind of ["before", "after"] as const) {
    const f = spec[kind]
    if (f !== undefined && (typeof f !== "object" || f === null || (f as { kind?: string }).kind !== "function")) throw new Error(`Actor.interceptAll: ${kind} is not a function's definition (Actor.${kind}All(${d.name}, name))`)
  }
  const ones = new Set(oneValueMethods(d))
  const specs = Object.fromEntries(Object.keys(d.methods).map((m) => [m, { ...(spec.before ? { before: spec.before } : {}), ...(spec.after && ones.has(m) ? { after: spec.after } : {}), sum: true as const }]))
  return interceptActor("Actor.interceptAll", d, (tag) => sumAround(tag, spec, ones.has(tag)), () => specs as never) as never
}
/** `{ before, after }` of every message, on a client (client-side): as on an implementation, through the message. */
const sumAround = (tag: string, spec: { before?: Fn<any>; after?: Fn<any> }, oneValue: boolean) => (argument: unknown, _next: unknown, call: Call1): unknown => {
  const before = spec.before === undefined ? undefined : fnClient(spec.before as never) as unknown as (a: unknown) => Effect.Effect<{ _tag: string; argument: unknown }, unknown, any>
  const after = spec.after === undefined || !oneValue ? undefined : fnClient(spec.after as never) as unknown as (a: unknown) => Effect.Effect<unknown, unknown, any>
  const argOf = before === undefined ? Effect.succeed(argument)
    : Effect.flatMap(before({ _tag: tag, argument }), (m) => m._tag === tag ? Effect.succeed(m.argument) : Effect.interrupt)
  const run = (a: unknown) => after === undefined ? call(a) : Effect.flatMap(Effect.exit(call(a) as Effect.Effect<unknown, unknown, any>), (exit) =>
    exit._tag === "Success" ? after({ message: { _tag: tag, argument: a }, ok: true, result: exit.value })
      : Cause.findErrorOption(exit.cause)._tag === "Some" ? after({ message: { _tag: tag, argument: a }, ok: false, error: (Cause.findErrorOption(exit.cause) as { value: unknown }).value })
      : Effect.failCause(exit.cause))
  return oneValue ? Effect.flatMap(argOf, run as (a: unknown) => Effect.Effect<unknown, unknown, any>) : Ch.unwrap(Effect.map(argOf, (a) => call(a) as never))
}
type Methods<D extends ActorDefinitionBase<any, any, any>> = keyof D["methods"] & string
type OneValueMethods<D extends ActorDefinitionBase<any, any, any>> = { [K in Methods<D>]: Streams<MethodSig<D, K>> extends true ? never : K }[Methods<D>]
type MessageOfK<D extends ActorDefinitionBase<any, any, any>, K> = K extends string ? { readonly _tag: K; readonly argument: MethodSig<D, K>["argument"] } : never
/** Every message's `before` (the sum form): from a message to a message of the same method (`Actor.beforeAll`). */
export type BeforeAllSig<D extends ActorDefinitionBase<any, any, any>, N extends string = string> = Sig<N, "", MessageOfK<D, Methods<D>>, MessageOfK<D, Methods<D>>, MethodSig<D, Methods<D>>["error"], never, never>
/** What every one-value message's `after` is given: the message and its outcome. */
export type AfterAllArgument<D extends ActorDefinitionBase<any, any, any>> = { [K in OneValueMethods<D>]:
  | { readonly message: MessageOfK<D, K>; readonly ok: true; readonly result: MethodSig<D, K>["result"] }
  | { readonly message: MessageOfK<D, K>; readonly ok: false; readonly error: MethodSig<D, K>["error"] } }[OneValueMethods<D>]
/** Every one-value message's `after` (the sum form): to the method's answer (`Actor.afterAll`). */
export type AfterAllSig<D extends ActorDefinitionBase<any, any, any>, N extends string = string> = Sig<N, "", AfterAllArgument<D>, MethodSig<D, OneValueMethods<D>>["result"], MethodSig<D, OneValueMethods<D>>["error"], never, never>
/** Every message's `before` (decision 349): a function named `name` from a message to a message of the same method,
 *  failing as any method fails; a message of another method interrupts the call. */
export const actorBeforeAll = <D extends ActorDefinitionBase<any, any, any>, const N extends string>(d: D, name: N): Fn<BeforeAllSig<D, N>> => beforeAllDef(d, name) as never
/** Every one-value message's `after` (decision 349): a function named `name` from a message and its outcome to the
 *  method's answer. */
export const actorAfterAll = <D extends ActorDefinitionBase<any, any, any>, const N extends string>(d: D, name: N): Fn<AfterAllSig<D, N>> => afterAllDef(d, name) as never
