/**
 * Interception (decisions 333, 340 and 347). An interceptor applies to what it is given: an implementation gives an
 * implementation (physical: installed with it, seen by every caller), a client gives a client (virtual: seen by those
 * who call through it, deploying nothing).
 *
 *     Fn.intercept(Price, around)(price)          // physical: an implementation's Layer
 *     Fn.intercept(Price, around)(Fn.client(Price))   // virtual: a client
 *     Fn.intercept(quote, around)                 // virtual: a client, a composite included
 *     Actor.intercept(Desk, { quote: around })(Actor.client(Desk)())   // virtual, method by method
 *     Actor.interceptAll(Desk, around)(client)                         // virtual, every message
 *
 * `around(argument, next, call)` runs in place of each call: it may run `next` (the call as made), `call(argument)`
 * (with an argument it chose), change what either answers, or answer without them. Laws: the identity interceptor
 * (`(_, next) => next`) changes nothing; two interceptors compose into one; `intercept` agrees with `interceptAll`
 * on its methods and leaves the rest alone. An intercepted call that answers one value has `trigger` and `schedule`,
 * which fork it in this process, as a composite's do; an intercepted actor call has no `submit` (a receipt names an
 * invocation of the actor, and the interceptor is not one).
 *
 * Physical interception of an actor (installed with its implementation, catching messages sent from inside turns) is
 * not offered: an actor's implementation is a pure turn machine, so an effectful interceptor there needs the engine
 * to log its answer (decision 347).
 */
import { Effect, Layer, Schema } from "effect"
import type { Channel } from "effect"
import * as Ch from "effect/Channel"
import type { ActorDefinitionBase, ActorId } from "./actor.js"
import type { Fn, Signature, SignatureOf } from "./function.js"
import type { ArgsAll, ArgsOf, ArgumentsOfSigs } from "./actor.js"
import type { Call, MessageOf, NotUnion, SignatureOfMessage, Streams } from "./forms.js"
import type { AnyClient, Client, ClientNeeds, FnClient, Implementation as _I, ProvidedFn } from "./launch.js"
import { intercept as interceptImplementation, oneValueClient } from "./launch.js"

type Around<Sg extends Signature, R, R2> = (argument: Sg["argument"], next: Call<Sg, R>, call: (...argument: ArgsOf<Sg["argument"]>) => Call<Sg, R>) => Call<Sg, R | R2>
const never = (s: Schema.Top) => s.ast._tag === "Never"
const isClient = (c: unknown): c is AnyClient => typeof c === "function" && typeof (c as { schemas?: unknown }).schemas === "object"
const isLayer = (l: unknown): boolean => Layer.isLayer(l)
type Call1 = (argument?: unknown) => Effect.Effect<unknown, unknown, any> | Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown, any>
const streamsOf = (schemas: { readonly yields: Schema.Top; readonly receives: Schema.Top }) => !never(schemas.yields) || !never(schemas.receives)

/** A call, intercepted: `around` given the call as made, lazily, and the call itself. */
const wrap = (what: string, call: Call1, around: (argument: unknown, next: unknown, call: Call1) => unknown, schemas: Record<string, Schema.Top> & { readonly yields: Schema.Top; readonly receives: Schema.Top }, description?: string): unknown => {
  const streams = streamsOf(schemas)
  const lazily = (argument?: unknown) => streams
    ? Ch.unwrap(Effect.sync(() => call(argument) as Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown, any>))
    : Effect.suspend(() => call(argument) as Effect.Effect<unknown, unknown, any>)
  const intercepted = (argument?: unknown) => around(argument, lazily(argument), lazily) as never
  return streams ? Object.assign(intercepted, { schemas, description }) : oneValueClient(what, intercepted as never, schemas as never, description)
}

/** A function's client, intercepted (virtual): the client's type kept, its calls needing what `around`'s do too. */
type Intercepted<C, R2> = FnClient<SigOfClient<C>, NeedsOf<C> | R2>
type SigOfClient<C> = C extends { readonly "~signature"?: infer Sg extends Signature } ? Sg : never
type NeedsOf<C> = C extends { readonly "~needs"?: () => infer R } ? R : never

/**
 * Intercept a function. Given its definition, `Fn.intercept(F, around)` applies to an implementation of `F` (its
 * Layer: physical) or a client of `F` (virtual). Given a client, a composite included, `Fn.intercept(client, around)`
 * is that client intercepted.
 */
// (one signature, not overloads by the target's kind: an overloaded call given inline as another's target was resolved
// before its own types were known, so `Fn.intercept(Fn.intercept(c, f), g)` did not infer, as for `Fn.zip`)
type SigOfTarget<T> = T extends Fn<infer Sg> ? (T extends { readonly kind: "function" } ? Sg : SigOfClient<T>) : SigOfClient<T>
type InterceptedTarget<T, R2> = T extends Fn<infer Sg> & { readonly kind: "function" } ? {
  <A, E, R>(implementation: Layer.Layer<A | ProvidedFn<Sg>, E, R>): Layer.Layer<A | ProvidedFn<Sg>, E, R | R2>
  <C extends AnyClient & { readonly "~signature"?: Sg }>(client: C): Intercepted<C, R2>
} : Intercepted<T, R2>
export const fnIntercept: <T extends AnyClient | Fn<any>, R2 = never>(target: T, around: Around<SigOfTarget<T>, T extends AnyClient ? NeedsOf<T> : never, R2>) => InterceptedTarget<T, R2> = ((target: unknown, around: (argument: unknown, next: unknown, call: Call1) => unknown) => {
  if (isClient(target)) return wrap("an intercepted client", target as unknown as Call1, around, target.schemas as never, target.description)
  const f = target as Fn<Signature>
  if ((f as { kind?: string })?.kind !== "function") throw new Error("Fn.intercept: give a function's definition, or a client")
  const physical = interceptImplementation(f, around as never)
  return (t: unknown) => {
    if (isLayer(t)) return physical(t as never)
    if (isClient(t)) {
      if (t.schemas.argument !== f.schemas.argument && t.schemas.result !== f.schemas.result && t.schemas.error !== f.schemas.error)
        throw new Error(`Fn.intercept(${String(f.name)}): the client is not one of ${String(f.name)}`)
      return wrap(`${String(f.name)}, intercepted`, t as unknown as Call1, around, t.schemas as never, t.description)
    }
    throw new Error(`Fn.intercept(${String(f.name)}): give an implementation (a Layer) or a client`)
  }
}) as never

// ---- Actors (virtual: on a client)

type MethodSig<D extends ActorDefinitionBase<any, any, any>, K> = SignatureOf<D["methods"][K & keyof D["methods"]]>
declare const ID: unique symbol
type MethodCallV<Sg extends Signature, R> = ((...argument: ArgsAll<Sg["argument"], ArgumentsOfSigs<Sg>>) => Call<Sg, R>) & (Streams<Sg> extends true ? {} : {
  readonly trigger: (...argument: ArgsAll<Sg["argument"], ArgumentsOfSigs<Sg>>) => Effect.Effect<void, never, R>
  readonly schedule: (at: Date, ...argument: ArgsAll<Sg["argument"], ArgumentsOfSigs<Sg>>) => Effect.Effect<void, never, R>
})
/** An actor's client, intercepted (virtual): each method a call, with `trigger` and `schedule` where it answers one
 *  value, and no `submit`; `Actor.idOf` gives the actor it calls. */
export type InterceptedClient<D extends ActorDefinitionBase<any, any, any>, R = ClientNeeds<D>> =
  { readonly [K in keyof D["methods"] & string]: MethodCallV<MethodSig<D, K>, R> } & { readonly [ID]: ActorId<D["name"], D> }
type ActorClientLike<D extends ActorDefinitionBase<any, any, any>> = Client<D> | InterceptedClient<D, any>
type RecordArounds<D extends ActorDefinitionBase<any, any, any>, R2> = { readonly [K in keyof D["methods"] & string]?: Around<MethodSig<D, K>, any, R2> }
/** An interceptor of every message: parametric in the message, so each answers at its own type. */
export type AroundAll<D extends ActorDefinitionBase<any, any, any>, R2> = <M extends MessageOf<D>>(message: M, next: Call<SignatureOfMessage<M>, any>) => Call<SignatureOfMessage<M>, any | R2>

const ID_KEY = Symbol.for("shem/actor-id")
const interceptActor = (where: string, d: ActorDefinitionBase<any, any, any>, aroundOf: (tag: string) => ((argument: unknown, next: unknown, call: Call1) => unknown) | undefined) =>
  (client: unknown): unknown => {
    if (Layer.isLayer(client) || (client as { role?: string } | null)?.role === "actor")
      throw new Error(`${where}: an actor's implementation cannot be intercepted (physical actor interception is not offered, decision 347); intercept a client`)
    if (typeof client !== "object" || client === null || !(ID_KEY in client)) throw new Error(`${where}: give an actor's client (Actor.client, Actor.attach or Actor.create)`)
    const out: Record<string | symbol, unknown> = { [ID_KEY]: (client as Record<symbol, unknown>)[ID_KEY] }
    for (const [tag, m] of Object.entries(d.methods as unknown as Record<string, { schemas: Record<string, Schema.Top> & { yields: Schema.Top; receives: Schema.Top }; description?: string }>)) {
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
 * intercepted): `Actor.intercept(Desk, { quote: around })(client)` is the client with `quote` intercepted (virtual).
 */
export const actorIntercept = <D extends ActorDefinitionBase<any, any, any>, R2 = never>(d: D, arounds: RecordArounds<D, R2>): NotUnion<D, (client: ActorClientLike<D>) => InterceptedClient<D, ClientNeeds<D> | R2>> => {
  if ((d as { kind?: string })?.kind !== "actor") throw new Error(`Actor.intercept: give an actor's definition`)
  for (const k of Object.keys(arounds ?? {})) {
    if (!Object.hasOwn(d.methods, k)) throw new Error(`Actor.intercept: ${d.name} has no method ${k}`)
    if (typeof (arounds as Record<string, unknown>)[k] !== "function") throw new Error(`Actor.intercept: the interceptor of ${k} is not a function`)
  }
  return interceptActor("Actor.intercept", d, (tag) => Object.hasOwn(arounds, tag) ? (arounds as unknown as Record<string, never>)[tag] : undefined) as never
}
/**
 * Intercept every message of an actor (the sum form): `around(message, next)` is parametric in the message, so it
 * suits logging, metrics, retries, authorization by tag. `Actor.interceptAll(Desk, around)(client)` (virtual).
 */
export const actorInterceptAll = <D extends ActorDefinitionBase<any, any, any>, R2 = never>(d: D, around: AroundAll<D, R2>): NotUnion<D, (client: ActorClientLike<D>) => InterceptedClient<D, ClientNeeds<D> | R2>> => {
  if ((d as { kind?: string })?.kind !== "actor") throw new Error(`Actor.interceptAll: give an actor's definition`)
  if (typeof around !== "function") throw new Error(`Actor.interceptAll: the interceptor is not a function`)
  return interceptActor("Actor.interceptAll", d, (tag) => (argument, next) => (around as (m: unknown, n: unknown) => unknown)({ _tag: tag, argument }, next)) as never
}
