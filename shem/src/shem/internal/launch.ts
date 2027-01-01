import type { ClashesAny } from "./tools.js"
/**
 * Launching actors from Effect code, and what is available to them.
 *
 * Typed availability is evidence in `R`, one service per definition:
 *
 * - `Fn.Available<F>`: function `F` can be called. Provided by a local
 *   implementation (`Fn.implement(F)(run)`) or by the provider, for a
 *   function implemented elsewhere (`ShemProvider.remote({ functions: [F] })`).
 * - `Actor.Available<D>`: actors of `D` can be launched and created.
 *   Provided by hosting a local implementation (`ShemProvider.host(impl)`)
 *   or by the provider, for an actor implemented elsewhere
 *   (`ShemProvider.remote({ actors: [D] })`).
 *
 * Either way only the definition is needed to call or create, type-safely.
 * The registry is the untyped side: what the provider
 * offers at runtime, discovered and called dynamically (`ShemProvider.registry`,
 * registry.ts).
 */
import type { TableBounds } from "./call-table.js"
import { DEFAULT_TABLE_BOUNDS } from "./call-table.js"
import { Cause, Context, Data, Duration, Effect, Exit, Fiber, Layer, Logger, Option, PubSub, Queue, References, Schema, Stream } from "effect"
import { DEFAULT_LEASE, sizeOf } from "./bounds.js"
import type { Channel } from "effect"
import * as Ch from "effect/Channel"
import * as Pull from "effect/Pull"
import type { ActorDefinitionBase, ActorId, ArgsAll, ArgsOf, ArgumentsOfSigs, ConstructorArgs, ConstructorOf, CreateSig } from "./actor.js"
import { createDefinition, idForArgument, canonicalId, respelled } from "./actor.js"
import type { Definition, Exit as WireExit, Fn, IsMethod, ReservedName, Schemas, Signature, SignatureOf } from "./function.js"
import { refuseUnknownKeys, unsafeToRepeat } from "./function.js"
import { refuseNonObject, refuseValue, shown } from "./options.js"
import type { AttachedCall, Call, InputOf, MessageClient, MessageOf, NotUnion, SignatureOfMessage, Streams, UnionDefinition } from "./forms.js"
import type { ActorImpl, AnyActorImpl } from "./implement.js"
import { isImplementation } from "./implement.js"
import type { AllRequests, CreationRequirements, FunctionRequirements } from "./requirements.js"
/** What a running function reports: its elements and its end. */
export interface FunctionEvents { readonly element: (v: unknown) => void; readonly end: (exit: WireExit) => void }
/** A running function: elements sent to it, and interruption. */
export interface FunctionPort { readonly send: (v: unknown) => void; readonly interrupt: () => void }
import { LocalSystem, MAX_RECEIPT_RETENTION, RECEIPT_RETENTION } from "./local.js"
import type { SystemStore } from "./local.js"
import { mapExit } from "./host.js"
import type { Wire } from "./host.js"
import { asOverTheWire, callInput, callJson, executeCall, viaJson } from "./execute.js"
import { runAhead } from "./bounds.js"
import type { InvocationPort } from "./forms.js"
import { channelCall, effectCall } from "./forms.js"
import type { Registry } from "./registry.js"
import { makeRegistry } from "./registry.js"
import { IdempotencyKey, fresh } from "../Idempotency.js"
import { callKey, implementationKeyed, routerKeyed } from "./keyed.js"
import { KeyGiven, OwnRun } from "./given.js"
import * as Policy from "../Policy.js"
import { Sleep } from "../Timer.js"

// ---------------------------------------------------------------- functions

declare const FN: unique symbol
/** Evidence that function `N` can be called here (locally or through the provider). */
export interface FnAvailable<N extends string, Sg = unknown> {
  readonly [FN]: N
  /** the function's whole signature, invariantly: evidence for one
   *  definition is not evidence for another of the same name */
  readonly [FN_SIG]: (signature: Sg) => Sg
}
declare const FN_SIG: unique symbol
/** How one invocation of a function runs: an Effect, or a Channel if it streams. */
export interface FunctionService {
  readonly definition: Definition<Signature>
  readonly call: (argument: unknown) => Effect.Effect<unknown, unknown> | Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>
  /** (an implementation's, `Fn.implement`'s) the implementation itself, a defect not yet ended: `executeCall` runs it
   *  and reports a defect to its provider; `call` is it ended as a call over the wire ends (`asOverTheWire`) */
  readonly run?: (argument: unknown) => Effect.Effect<unknown, unknown> | Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>
}
export const fnKey = (name: string) => Context.Service<FnAvailable<string>, FunctionService>(`shem/fn/${name}`)
// (an `any` signature stands for one known only at runtime: `Signature`; `unknown extends` decides on a
// helper's generic signature, where `0 extends 1 & Sg` would not)
export type FnAvailableOf<Sg0> = (unknown extends Sg0 ? Signature : Sg0) extends infer Sg ? Sg extends { readonly name: infer N extends string } ? FnAvailable<N, Sg> : never : never
type FnAvailableOfDef<F> = F extends Definition<infer Sg> ? FnAvailableOf<Sg> : never
/** The evidence an implementation of `Sg` provides (`Fn.AvailableOf<Sg>`): one function, not one per member of
 *  a union signature (a function typed `Fn<A | B>` implements the one function its runtime name names, so its
 *  evidence, `Fn.Available<"a" | "b", A | B>`, discharges neither); `any` stands for `Signature`. */
export type ProvidedFn<Sg> = unknown extends Sg ? FnAvailable<string, Signature> : FnAvailable<Sg extends { readonly name: infer N extends string } ? N : never, Sg>
/** The evidence each listed definition provides, element by element (a definition typed as a union, of
 *  which the Layer resolves the one it is given, provides none). */
/** The elements a list surely holds: a tuple's fixed leading elements; none of an array (it may be empty)
 *  or of a union of lists (it may be the other). Only those are provided. */
export type Sure<L extends ReadonlyArray<unknown>> = IsUnionOf<L> extends true ? [] : Leading<L>
// (from the front, then from the back: `[...bs, a]` surely holds a)
type Leading<L> = L extends readonly [infer H, ...infer R] ? [H, ...Leading<R>] : L extends readonly [...infer R, infer T] ? [...Leading<R>, T] : []
// (each mapped over a type parameter, `L`, so the mapping is homomorphic: over a tuple, a tuple)
type ProvidedFns<Fs extends ReadonlyArray<unknown>> = ProvidedFnsIn<Sure<Fs>>
type ProvidedFnsIn<L> = { [K in keyof L]: L[K] extends Definition<infer Sg> ? ProvidedFn<Sg> : never }[number & keyof L]
/** The evidence a Layer providing actor definition `D` gives (`Actor.AvailableOf<D>`): none for a
 *  definition typed as a union, which at runtime is one of its members. */
export type ProvidedActor<D> = IsUnionOf<D> extends true ? never : ActorAvailableOf<D>
type ProvidedActors<As extends ReadonlyArray<unknown>> = ProvidedActorsIn<Sure<As>>
type ProvidedActorsIn<L> = { [K in keyof L]: ProvidedActor<L[K]> }[number & keyof L]
type ProvidedImpls<Is extends ReadonlyArray<unknown>> = ProvidedImplsIn<Sure<Is>>
type ProvidedImplsIn<L> = { [K in keyof L]: ProvidedActor<RawDefinitionOfImpl<L[K]>> }[number & keyof L]

/** A function's implementation, which may use services `Env`. */
// (from Streams<Sg> directly, not through Call's distribution: a generic helper's signature resolves)
export type Implementation<Sg extends Signature, Env> = (argument: Sg["argument"]) => [Streams<Sg>] extends [true]
  ? Channel.Channel<Sg["emits"], Sg["error"], Sg["result"], InputOf<Sg>, unknown, unknown, Env>
  : Effect.Effect<Sg["result"], Sg["error"], Env>

/** A policy applies to functions that answer one value: retrying a stream
 *  would repeat elements its caller has seen (bound a stream with a timer). */
type PolicyFor<Sg extends Signature> = Streams<Sg> extends true ? never : Policy.Options<Sg["error"]>
/**
 * Implement a function locally, as a Layer providing `Fn.Available<F>`.
 * Services the implementation uses become the Layer's requirements.
 */
// (Shem's own definitions, `Timer.Sleep` and `Actor.create(D)`, are answered by every host itself: implementing
// one gives nothing callable, and is refused when run, as `Fn.define` refuses their names)
// (an overload, as `Fn.define`'s: a helper generic over a signature, whose name is any string, takes the other)
// (not for `Fn<any>`, which takes the general one)
export function implement<Sg extends Signature & { readonly name: `shem.${string}` | `create:${string}` }>(f: Fn<Sg> & (0 extends 1 & Sg ? never : unknown)): ReservedName<Sg["name"]>
export function implement<Sg extends Signature>(f: Fn<Sg>): <Env = never>(run: Implementation<Sg, Env>, policy?: PolicyFor<Sg>) => Layer.Layer<ProvidedFn<Sg>, never, Env>
export function implement<Sg extends Signature>(f: Fn<Sg>): unknown {
  if ((f as { kind?: string }).kind !== "function") throw new Error(`Fn.implement: ${String(f.name)} is not a function's definition (an actor's method is implemented by its actor)`)
  if (/^(shem\.|create:)/.test(String(f.name))) throw new Error(`Fn.implement: ${String(f.name)} is Shem's own (every host answers it itself), so an implementation would never run`)
  return (<Env = never>(run: Implementation<Sg, Env>, policy?: PolicyFor<Sg>): Layer.Layer<ProvidedFn<Sg>, never, Env> => {
    // (a policy for a streaming function, which a helper generic over its signature passes unchecked, is refused here)
    if (policy !== undefined && (f.schemas.emits.ast._tag !== "Never" || f.schemas.receives.ast._tag !== "Never")) throw new Error(`Fn.implement: ${String(f.name)} streams; a policy applies to functions that answer one value`)
    // (a policy's keys and timeout checked when the implementation is built, not at each call, adversarial pass 102)
    if (policy !== undefined) Policy.check(`Fn.implement(${String(f.name)})`, policy)
    // (the services the Layer was built with, less the idempotency key: a call's key is the call's own, provided
    // around it by its caller; one present when the Layer was built, `Effect.provide(price)` inside a keyed region,
    // overrode every call's, so an implementation read that key instead of its invocation's, and `Policy.retry`'s
    // attempts all read it, adversarial pass 128)
    return Layer.effect(fnKey(f.name), Effect.map(Effect.map(Effect.context<Env>(), Context.omit(IdempotencyKey, KeyGiven)), (ctx) => {
      const implementation = (argument: unknown): Effect.Effect<unknown, unknown> | Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown> => {
        const c = (run as (a: unknown) => unknown)(argument)
        if (!Effect.isEffect(c)) return Ch.catchCause(Ch.provideContext(c as Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown, Env>, ctx), (cause: Cause.Cause<unknown>) => Ch.failCause(passedOnIn(cause))) as never
        // a span named after the function, as `Effect.fn` names its spans
        const e = Effect.withSpan(Effect.provideContext(c as Effect.Effect<unknown, unknown, Env>, ctx), String(f.name))
        return Effect.catchCause(policy ? Policy.apply(e, policy) : e, (cause) => Effect.failCause(passedOnIn(cause))) as never
      }
      // (called in its caller's process, it ends as a call over the wire ends: a defect logged here and the call
      // interrupted, decision 636; `executeCall` runs `run` and reports a defect to its provider itself)
      // (one that throws when called is a crash too, as `executeCall` takes it)
      const direct = (argument: unknown): Effect.Effect<unknown, unknown> | Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown> => {
          let raw: Effect.Effect<unknown, unknown> | Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>
          // (a throw is a crash in the call's own shape: a channel's for one that streams or receives, which its caller
          // runs as one, so it too ends interrupted, not as an Effect where a channel was expected)
          const sc = (f as Definition<Signature>).schemas
          const channelled = sc.emits.ast._tag !== "Never" || sc.receives.ast._tag !== "Never"
          try { raw = implementation(argument) } catch (e) { raw = channelled ? Ch.fromEffect(Effect.die(e)) : Effect.die(e) }
          // (reported where the host reports its defects: its provider's sink, else logged with the logging the
          // implementation was built with (under `shem`, stderr), never the caller's, which may be Effect's default
          // on stdout: an `Http.handler` request runs with none, and `shem mcp`'s stdout is the protocol's)
          const p = Context.getOption(ctx as Context.Context<never>, ShemProvider)
          const sink = Option.isSome(p) ? p.value.defect : undefined
          const report = (said: string) => sink !== undefined ? Effect.sync(() => sink(said)) : Effect.provideContext(Effect.logError(said), ctx as Context.Context<never>)
          // (a result, error or element its Schema refuses to encode is a crash of the call, decision 636, here as
          // `executeCall` and `Http.handler` have it, decision 391: reported in `defectReport`'s wording, the call
          // interrupted; before ticket 118's F1 the caller's own client died with it, a defect)
          const refused = (what: string, e: unknown) => Effect.andThen(report(defectReport(String(f.name), `${what} does not encode: ${String(e)}`)), Effect.interrupt)
          const encodes = (s: Schema.Top, v: unknown, what: string) => Effect.suspend(() => { try { toJson(s, v) } catch (e) { return refused(what, e) } return Effect.succeed(v) })
          const errorEncodes = (cause: Cause.Cause<unknown>) => {
            const e = Cause.findErrorOption(cause)
            return e._tag === "Some" ? Effect.flatMap(encodes(sc.error, e.value, "its error"), () => Effect.failCause(cause)) : Effect.failCause(cause)
          }
          const checked = Effect.isEffect(raw)
            ? Effect.catchCause(Effect.flatMap(raw, (v) => encodes(sc.result, v, "its result")), errorEncodes)
            : (raw as Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>).pipe(
                Ch.mapEffect((v: unknown) => encodes(sc.emits, v, "an element")),
                Ch.catchCause((cause: Cause.Cause<unknown>) => Ch.fromEffect(errorEncodes(cause) as Effect.Effect<never, unknown>)),
                Ch.mapDoneEffect((v: unknown) => encodes(sc.result, v, "its result")))
          return asOverTheWire(String(f.name), checked, report) as never
      }
      const svc: FunctionService = {
        definition: f as Definition<Signature>,
        // (a call made with a key its caller gave: one per key in its provider's table, where the provider keeps one,
        // decision 815; any other runs here; run through the table, it is `direct`, so its crash is reported in the one
        // wording, `defectReport`'s, as a run here is, decision 391, and by `direct` alone: the provider's
        // `executeCall`, which says a crash so too since ticket 173, hears it ended interrupted)
        call: (argument: unknown) => throughTable(ctx as Context.Context<never>, { ...svc, run: direct }, argument, direct),
        run: implementation
      }
      return offered(ctx, svc)
    })) as never
  }) as never
}
/** A call of an implementation (`svc`, its `run` the implementation): made with a key its caller gave, through the
 *  provider's table of calls by key (`callOnce`, decision 815), where the provider it was built over keeps one; else
 *  `direct`, run here. */
const throughTable = (ctx: Context.Context<never>, svc: FunctionService, argument: unknown,
  direct: (argument: unknown) => Effect.Effect<unknown, unknown> | Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>): Effect.Effect<unknown, unknown> | Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown> => {
  const p = Context.getOption(ctx, ShemProvider)
  const once = Option.isSome(p) ? p.value.callOnce : undefined
  // (run here, it runs under its key as its own only: its calls pass the key on, and each runs, decision 714)
  const here = () => { const c = direct(argument); return Effect.isEffect(c) ? Effect.provideService(c, KeyGiven, undefined) : Ch.provideService(c, KeyGiven, undefined) }
  // (through the table, the run is the provider's and shared: many callers attach to it, it outlives its first, and it
  // may rerun with none, so it runs with its host's services, never a caller's: `keptRun`, ticket 297; its own key is
  // its invocation's)
  // (made inside its own run, while it runs, with its own function and key: it would attach to that run and wait on
  // itself, so it ends `CallCycle` at once, ticket 283; the run's own is not its callee's, so it is omitted too)
  const pick = Effect.map(Effect.all([callKey, Effect.service(OwnRun)]), ([{ key, keyed }, own]) =>
    !keyed || once === undefined ? here()
    : own !== undefined && own.live.on && own.name === svc.definition.name && own.key === key ? selfAttached(svc, own)
    : once(keptRun(svc, p.pipe(Option.match({ onNone: () => [], onSome: (q) => q.hostFunctions?.() ?? [] })), p.pipe(Option.match({ onNone: () => [], onSome: (q) => q.hostActors?.() ?? [] }))), argument))
  // (a stream's channel built in the scope its caller runs it in: under `Ch.unwrap`, a run waiting for room was never
  // interrupted once its caller went away, held-bound's HB-12, measured 2026-12-26)
  return streams(svc.definition)
    ? Ch.fromTransform((upstream, scope) => Effect.flatMap(pick as Effect.Effect<Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>>, (c) => Ch.toTransform(c)(upstream as never, scope))) as never
    : Effect.flatten(pick as Effect.Effect<Effect.Effect<unknown, unknown>>)
}

/** A call one per key made inside its own run (`own`), while it runs, with that run's function and key (ticket 283):
 *  it would attach to the run it is part of and wait on itself for ever, so it ends at once, `Unavailable`
 *  (`CallCycle`, its chain the run and back, `ran: true`: the run is under way), and the run goes on. */
const selfAttached = (svc: FunctionService, own: OwnRun) => {
  const party = `function ${own.name} (key ${JSON.stringify(own.key)})`
  const ended = Effect.andThen(Effect.logWarning(`shem: a call made inside its own run, with its key, ended CallCycle: ${party} -> ${party}`),
    Effect.die(new Unavailable({ kind: "function", name: own.name, reason: { _tag: "CallCycle", chain: [party, party] }, ran: true })))
  return streams(svc.definition) ? Ch.fromEffect(ended) : ended
}
/**
 * A run one per key (a kept run: through its provider's table, ticket 297) of `svc`, with its host's services: its
 * implementation's build context (in `svc.run`), and a client of every function in `hosted` (what its host hosts,
 * `Provider.hostFunctions`), its own included, and the evidence of every actor in `actors` (what its host hosts,
 * `Provider.hostActors`: `Actor.Available`, so it calls them as a caller there does). Never a caller's: the run is shared (callers attach to it, it
 * outlives its first, and after a crash it reruns with none), so a caller's services would be whichever caller came
 * first. Every provider's table runs its kept runs through it, a function registered or not.
 */
export const keptRun = (svc: FunctionService, hosted: Iterable<FunctionService>, actors: Iterable<ActorDefinitionBase<any, any, any>> = []): FunctionService => {
  const byName = new Map<string, FunctionService>()
  for (const h of hosted) if (!byName.has(String(h.definition.name))) byName.set(String(h.definition.name), h)
  let services = Context.empty() as Context.Context<never>
  for (const [name, h] of byName) services = Context.add(services, fnKey(name), h) as Context.Context<never>
  for (const d of actors) services = Context.add(services, actorKey(d.name), { definition: d }) as Context.Context<never>
  return withServices(svc, services)
}
/** `svc` whose runs have the services of `services` beside their own (theirs first). */
const withServices = (svc: FunctionService, services: Context.Context<never>): FunctionService => svc.run === undefined ? svc : ({
  ...svc,
  run: (argument: unknown) => {
    const c = svc.run!(argument)
    return Effect.isEffect(c) ? Effect.provideContext(c, services) : Ch.provideContext(c as Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown, never>, services)
  }
})
/** An implementation's end, an `Unavailable` it died with passed on (decision 596): what was unavailable is a call it
 *  made, and it ran, so its caller hears `via: "callee"`, `ran: true`, kind, name and reason the innermost's. */
const passedOnIn = (cause: Cause.Cause<unknown>): Cause.Cause<unknown> => {
  if (!cause.reasons.some((r) => Cause.isDieReason(r) && r.defect instanceof Unavailable && (r.defect.via === undefined || r.defect.ran !== true))) return cause
  return Cause.fromReasons(cause.reasons.map((r) => Cause.isDieReason(r) && r.defect instanceof Unavailable ? Cause.makeDieReason(new Unavailable(passedOn(r.defect))) : r))
}
/** A function implementation built where a provider is: told to the provider (`implemented`), so a call of it kept
 *  in the provider's store (`triggerFunction`) runs after a restart once the implementation is built again (ticket 1). */
const offered = (ctx: Context.Context<never>, svc: FunctionService): FunctionService => {
  const p = Context.getOption(ctx, ShemProvider)
  if (Option.isSome(p)) p.value.implemented?.(svc)
  return svc
}

// ---------------------------------------------------------------- actors

declare const ACTOR: unique symbol
declare const ACTOR_DEF: unique symbol
/** Evidence that actors named `N`, of definition `D`, can be launched and
 *  created here. `D` is held invariantly, as a function's signature is:
 *  evidence for one definition is not evidence for another of the same name. */
export type ActorAvailable<N extends string, D = unknown> = ActorEvidence<N, Meaning<D>>
/** The evidence itself, over a definition's meaning (held invariantly, as written: its variance
 *  is then measured on the meaning, not through a conditional type that could hide it). */
export interface ActorEvidence<N extends string, M> {
  readonly [ACTOR]: N
  readonly [ACTOR_DEF]: (definition: M) => M
}
/** What `Fn.toolkit` needs of a method tool whose id names no definition (`Actor.Id<"approver">`): the evidence of an
 *  actor type of that name whose method of the tool's name answers as the tool's (it calls that method). Discharged by
 *  `ActorEvidence<N, M>` exactly when `M`'s method `K` fits `Sg`: a generic source signature fits the evidence's only
 *  when its meaning meets the bound (another definition of the name, whose method differs, does not; adversarial pass
 *  113, it was `ActorEvidence<N, any>`, which any definition of the name met, and the handlers died when built). */
export interface ActorWithMethod<N extends string, K extends string, Sg> {
  readonly [ACTOR]: N
  readonly [ACTOR_DEF]: <M extends { readonly methods: { readonly [P in K]: Sg } }>(definition: M) => M
}
/** What a definition means, flattened to its methods' signatures (compared as written, a definition
 *  keeps its spec as a type argument, and TypeScript compares instances of one alias by those). */
type Meaning<D> = D extends ActorDefinitionBase<infer N, infer C, any>
  ? { readonly name: N; readonly make: C; readonly methods: { readonly [K in keyof D["methods"]]: SignatureOf<D["methods"][K]> } }
  : D
/** The evidence for each definition in `D`: one service per definition (a
 *  union of definitions is a union of services, discharged one at a time). */
export type ActorAvailableOf<D> = D extends ActorDefinitionBase<infer N, any, any> ? ActorAvailable<N, D> : never
interface ActorService { readonly definition: ActorDefinitionBase<any, any, any> }
export const actorKey = (name: string) => Context.Service<ActorEvidence<string, unknown>, ActorService>(`shem/actor/${name}`)

/** The definition an implementation implements: from its brand (not its `definition` field, which a
 *  spread can relabel), and none for a union of implementations (only one of which would be there). */
/** The definitions a list of implementations implements, element by element. */
type DefinitionsOf<Is extends ReadonlyArray<unknown>> = DefinitionsIn<Sure<Is>>
type DefinitionsIn<L> = { [K in keyof L]: DefinitionOfImpl<L[K]> }[number & keyof L]
type RawDefinitionOfImpl<I> = [I] extends [{ readonly "~shem/implements": (definition: infer D extends ActorDefinitionBase<any, any, any>) => unknown }] ? D : never
type DefinitionOfImpl<I> = [I] extends [{ readonly "~shem/implements": (definition: infer D extends ActorDefinitionBase<any, any, any>) => unknown }]
  ? (IsUnionOf<D> extends true ? never : D) : never
type Unwrap<T> = T extends infer U ? U : never
/** What an implementation needs: each function it may call and each actor
 *  it may create, available (computed from its types, transitively). */
export type RequirementsOf<I> = FnAvailableOf<FunctionRequirements<AllRequests<I>>> | ActorAvailableOf<CreationRequirements<AllRequests<I>>> | EachExtraRequirements<I> | EachExtraCalls<I>
/** The needs implementations declare beyond their requests (a loop harness's tool checks): for a provider's `host`. */
export type DeclaredRequirements<As extends ReadonlyArray<unknown>> = { [K in keyof As]: ExtraRequirements<As[K]> }[number]
/** Requirements an implementation declares beyond its requests (`"~shem/requirements"`, declared only): a loop
 *  harness's tool checks, as requirements no Layer provides. */
// (each implementation of a union by itself: indexed access on a union keeps only the keys all share)
type EachExtraRequirements<I> = I extends unknown ? ExtraRequirements<I> : never
// (read by indexed access, not a conditional on the whole implementation, which waits on a helper's
// generic slots; an implementation without the field declares nothing)
type ExtraRequirements<I> = Exclude<I["~shem/requirements" & keyof I], undefined> extends infer X ? (unknown extends X ? never : X) : never
/** Functions an implementation calls beyond its requests (`"~shem/calls"`, declared only, each `Fn.Available`):
 *  an intercepted implementation's `before` and `after` (decision 349). Unlike `"~shem/requirements"`, functions a
 *  provider's Layer provides, so they are among `FunctionsRequired`. */
type EachExtraCalls<I> = I extends unknown ? ExtraCalls<I> : never
type ExtraCalls<I> = Exclude<I["~shem/calls" & keyof I], undefined> extends infer X ? (unknown extends X ? never : X) : never

/** The functions implementations `As` call (each `Fn.Available`). */
// (from the function requests themselves: filtering all needs would wait on actor evidence, which a
// helper's generic actor names leave unreduced)
export type FunctionsRequired<As extends ReadonlyArray<AnyActorImpl>> = FnAvailableOf<FunctionRequirements<AllRequests<As[number]>>> | EachExtraCalls<As[number]>
/** The actor types implementations `As` create that are not among them. */
// (element by element: an implementation's requirement of its own actor type is met wherever it is in the list, so even a
// list typed as an array, which surely holds nothing, hosts a self-creating or self-calling actor)
export type ActorsRequired<As extends ReadonlyArray<AnyActorImpl>> = EachActorsRequired<As[number], DefinitionsOf<As>>
type EachActorsRequired<I, Ds> = I extends unknown ? Exclude<Extract<RequirementsOf<I>, ActorEvidence<any, any>>, ActorAvailableOf<Ds | OwnDefinition<I>>> : never
type OwnDefinition<I> = I["definition" & keyof I]
/** The actor types implementations `As` call (by name) that are not among them. */
export type ActorTypesCalled<As extends ReadonlyArray<AnyActorImpl>> = EachTypeCalled<As[number], DefinitionsOf<As>>
type EachTypeCalled<I, Ds> = I extends unknown ? MethodName<NotHosted<CalledMethod<AllRequests<I>>, HostedMethod<Ds | OwnDefinition<I>>>> : never
// each called method against the hosted ones, by signature (invariantly: one answering or failing more
// is not the one called), with no narrowing, so it decides on a helper's generic names
type NotHosted<Called, Hosted> = Called extends unknown ? (true extends SameAsOne<Called, Hosted> ? never : Called) : never
type SameAsOne<C, Hosted> = Hosted extends unknown ? ([(x: C) => C] extends [(x: Hosted) => Hosted] ? true : false) : never
// (told by kind, or for a signature without one, by its owner, as requirements are)
type CalledMethod<Sg> = Sg extends unknown ? (IsMethod<Sg> extends true ? Sg : never) : never
type HostedMethod<D> = D extends ActorDefinitionBase<any, any, any> ? { [K in keyof D["methods"]]: SignatureOf<D["methods"][K]> }[keyof D["methods"]] : never
type MethodName<Sg> = Sg extends { readonly owner: infer O extends string; readonly name: infer N extends string } ? `${O}.${N}` : never
/**
 * A provider's `host` options, checked: `functions` is a Layer providing
 * at least every function the actors call (a Layer providing more fits:
 * Layers are contravariant in what they provide) and needing at most
 * `Host`; it may be left out only when the actors call no function.
 */
// (`FE`: what building `functions` may fail with, as the provider handles it: Cloudflare answers the call and builds
// again, Cluster's runner fails to start; `never` where a provider assumes the build cannot fail, decision 268)
export type HostOptions<As extends ReadonlyArray<AnyActorImpl>, Host = never, FE = never> =
  // (`functions` typed outside the condition, so it is checked even where the condition waits on a
  // helper's generic names; the condition says only whether it may be left out)
  { readonly actors: As; readonly functions?: Layer.Layer<FunctionsRequired<As>, FE, Host> }
    // (`{}`, not `unknown`: `undefined` is no Layer, so `functions: undefined`, or `c ? price : undefined`, is refused
    // where functions are needed, decision 269)
    & ([FunctionsRequired<As>] extends [never] ? {} : { readonly functions: {} })
/** The actor types named twice among implementations (never if none is): for a `host`'s check. */
export type TwiceHosted<As extends ReadonlyArray<unknown>> = TwiceNamed<As>
/** For a `host` whose actor types must all be hosted together, as its rest
 *  parameter (`...check: HostedTogether<ActorsRequired<As>>`): none when `Missing` is
 *  empty, else one more argument no caller passes, whose type names it. */
export type HostedTogether<Missing> = [Missing] extends [never] ? [] : [actor_types_not_hosted_here: Missing]

// ---------------------------------------------------------------- the provider

/**
 * What the driver needs from a platform. Platforms (Golem Cloud, Effect
 * Cluster, Cloudflare) ship their own; `ShemProvider.memory` keeps
 * everything in this process.
 */
export interface Provider {
  readonly platform: string
  /** Host a local actor implementation; its function requests run on `functions`. */
  readonly host: (impl: AnyActorImpl, functions: ReadonlyMap<string, FunctionService>) => Effect.Effect<void>
  /** Register a local function: in the registry, and callable from elsewhere. */
  readonly register: (f: FunctionService) => Effect.Effect<void>
  /** Bring an actor to life wherever its implementation is hosted. */
  // (`definition`: the caller's, whose Schema encodes a creation's argument, as a call's argument is encoded with the
  // caller's: it may be another definition of the name that agrees with the hosted one on JSON, adversarial pass 127)
  readonly start: (actor: string, how: { readonly create: unknown; readonly definition?: ActorDefinitionBase<any, any, any> } | { readonly id: ActorId<string> }) => Effect.Effect<ActorId<string>>
  /** A message client for an actor id, wherever the actor lives. */
  readonly client: (d: ActorDefinitionBase<any, any, any>, id: ActorId<string>) => MessageClient<any>
  /** Call a function implemented elsewhere. */
  readonly call: (name: string, argument: unknown) => ReturnType<FunctionService["call"]>
  /** What the environment offers, untyped: reflected entries and dynamic calls. */
  readonly registry: Effect.Effect<Registry>
  /** Find the implementation backing a definition implemented elsewhere, or fail. */
  readonly resolve: (d: { readonly kind: "actor"; readonly definition: ActorDefinitionBase<any, any, any> } | { readonly kind: "function"; readonly definition: Definition<Signature> }) => Effect.Effect<void, Unavailable>
  /** Start an invocation whose outcome is kept; its receipt's handle. */
  // (`retention`: what the submission asks its record be kept after its end, in ms (`Invocation.withRetention`); the
  // provider keeps its default when none is asked, and at most its maximum, `retentionFor`)
  // (`keyed`: the key is the one its caller gave, so the submission is one call per (actor, method, key), decision 714)
  readonly submit: (d: ActorDefinitionBase<any, any, any>, id: ActorId<string>, message: { readonly _tag: string; readonly argument: unknown }, key?: string, retention?: number, keyed?: boolean) => Effect.Effect<string>
  /** Re-attach to a submitted invocation, as a call (an Effect, or a Channel if it streams). */
  // (`id`: the receipt's actor, for a provider that reaches the invocation through it, as `Http.provider` does)
  readonly attach: (d: ActorDefinitionBase<any, any, any>, method: string, handle: string, id?: ActorId<string>) => unknown
  /** Every wire delivered to an actor, as it happens (where the provider observes it). */
  readonly events?: Stream.Stream<ProviderEvent>
  /** Fire and forget: deliver a message now or at a time, not awaiting its result. At a time, the timer's id (ticket 71:
   *  opaque, unguessable, `t-...`), which `cancelTimer` takes; a provider that gives none (void) keeps a timer no cancel
   *  reaches (its reference cancels nothing). */
  // (`keyed`: the key is the one its caller gave, so the trigger is one call per (actor, method, key) within the receipt
  // retention, as a call is: ticket 141, decision 714)
  readonly trigger: (d: ActorDefinitionBase<any, any, any>, id: ActorId<string>, message: { readonly _tag: string; readonly argument: unknown }, at?: Date, key?: string, keyed?: boolean) => Effect.Effect<string | void>
  /** Fire and forget a function call at a time, kept with the provider's other durable work until it has run (`f`: the
   *  implementation the caller sees, run in this process; `argument`: its JSON). A provider without it leaves
   *  `Fn.client(F).triggerAt` to run the call in the caller's process. */
  // (`keyed`: the key is the one its caller gave: the call is one per key in its function's table, decision 815)
  readonly triggerFunction?: (f: FunctionService, argument: unknown, at: Date, key: string, keyed?: boolean) => Effect.Effect<string | void>
  /** A call of a function implemented here (`f`, with its implementation, `run`), made with a key its caller gave
   *  (`Idempotency.withIdempotencyKey`, an `Idempotency-Key`), through the function's table of calls by key in this
   *  provider (decision 815): one call per key, as an actor's own calls of it are. `argument` decoded; the call answers
   *  decoded values (an Effect, or a Channel if it streams). A provider without it runs such a call as any other. */
  readonly callOnce?: (f: FunctionService, argument: unknown) => Effect.Effect<unknown, unknown> | Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>
  /** Drop a timed trigger that has not fired (ticket 71, `POST .../timers/<id>/cancel`), atomically against its firing:
   *  `{cancelled: true}` when it was pending (the call then never runs, after any restart too), else
   *  `{cancelled: false}` (it fired, was cancelled before, or never existed; `fired`, its time, where kept). `target`:
   *  where the timer is kept, as its reference names it (an actor's key as a call's route spells it). One that cannot
   *  cancel in its present configuration answers `Unsupported` (the route's 501); one without it, 501 too. */
  readonly cancelTimer?: (target: TimerTarget, timer: string) => Effect.Effect<TimerCancelled | Unsupported>
  /** A function implemented in this process (an implementation Layer built over the provider): what a function call kept
   *  by `triggerFunction` runs after a restart, if nothing registered or hosted implements its name. */
  readonly implemented?: (f: FunctionService) => void
  /** Every function this host hosts (registered, implemented over it, or hosted with an actor): a kept run's clients
   *  (`keptRun`, ticket 297). None, a kept run has its implementation's build context only. */
  readonly hostFunctions?: () => Iterable<FunctionService>
  /** Every actor this host hosts: a kept run's evidence of them, `Actor.Available` (`keptRun`, ticket 297). None, a
   *  kept run has the evidence its implementation's build context gives only. */
  readonly hostActors?: () => Iterable<ActorDefinitionBase<any, any, any>>
  /** The implementation this host hosts of an actor type, by name (`ShemProvider.host`'s): what the inspection routes
   *  that read an implementation answer from (ticket 511, `GET /<actor>?modes`), waking no actor. None (or
   *  `undefined`): the type is not hosted here, and those routes answer 501. */
  readonly implementationOf?: (actor: string) => AnyActorImpl | undefined
  /** Where this host reports a defect (decision 636: a function implementation's crash called in this process, as
   *  `executeCall` reports one); none, the caller's `Effect.logError`. */
  readonly defect?: (message: string) => void
  /** The live actors of a type, a page at a time, in key order (ticket 65, `GET /<actor>`): read where the platform
   *  keeps them, and from what the provider stores for the rest (decision 496); nothing is woken or written. A provider
   *  that cannot list in its present configuration answers `Unsupported` (the route's 501); one without it lists
   *  nothing (501 too). */
  readonly list?: (actor: string, page: PageRequest) => Effect.Effect<ActorPage | Unsupported>
  /** One actor, read-only (ticket 66, `GET /<actor>/<key>`): its snapshot as stored, split by its implementation
   *  (`inspectedOf`), with its timers and stored sends; `undefined` for an actor that does not exist (never created, an
   *  argument key never called), which inspecting does not bring to life. `key` as a call's route spells it
   *  (`canonicalId`). Runs no turn, fires no timer, sends and writes nothing. */
  readonly inspect?: (actor: string, key: string) => Effect.Effect<Inspected | undefined | Unsupported>
  /** The calls it keeps for later (ticket 67, `GET /?calls`): receipts' calls (running, or ended while they can be
   *  attached), triggers not yet applied, calls at a time not yet run, in any order; at least those in `scope` (the
   *  router leaves out the rest, and adds an actor's open invocations from `inspect`). One that cannot list them in its
   *  present configuration answers `Unsupported` (the route's 501). Reads only: nothing runs, is applied or removed. */
  readonly calls?: (scope: CallScope) => Effect.Effect<ReadonlyArray<ListedCall> | Unsupported>
  /** Cancel a submitted invocation (ticket 70, `POST .../receipts/<handle>/cancel`): interrupt the invocation itself, as
   *  its caller going away would, and answer once it has ended (its finalizers run, its end kept) whether this cancel
   *  ended it and its end (`internal/cancel.ts`). A handle never submitted, or of another method or actor type, is no
   *  invocation of the receipt: nothing is interrupted, and it answers `{cancelled: false, end: {interrupted: true}}`,
   *  as attach answers it. `id`: the receipt's actor. One that cannot cancel in its present configuration answers
   *  `Unsupported` (the route's 501); one without it, 501 too. */
  readonly cancel?: (d: ActorDefinitionBase<any, any, any>, method: string, handle: string, id?: ActorId<string>) => Effect.Effect<Cancelled | Unsupported>
}
/** What a provider reports for each wire delivered to an actor, and for each element and end an actor's invocation
 *  answers a caller that is no actor (an HTTP or Effect caller), under that actor (ticket 68), marked `toCaller`.
 *  `actor`: the actor as `<type>/<key>`; `method`, an invoke's; `end`, an end's tag (not its value). */
export interface ProviderEvent {
  readonly actor: string
  readonly wire: "init" | "invoke" | "call" | "element" | "end"
  readonly handle?: string
  readonly method?: string
  readonly end?: CallEnd
  /** An element or end the actor answered its caller, which is no actor (not a wire delivered to the actor). */
  readonly toCaller?: true
}
/** No implementation backs a definition, the one found does not match it, or what a call needs cannot be read by the
 *  code now running (`unavailable.ts`). */
export { Unavailable } from "./unavailable.js"
import { passedOn, Unavailable } from "./unavailable.js"
import { pageFrom, type ActorPage, type CallEnd, type CallScope, type ListedCall, type PageRequest, type Stamps, type Unsupported } from "./inspection.js"
import type { Inspected } from "./inspect.js"
import type { Cancelled } from "./cancel.js"
import { freshTimerId, TIMER_CANCELLED, TIMER_NOT_PENDING, timerRefOf, timerTargetOf, type TimerCancelled, type TimerRef, type TimerTarget } from "./timers.js"
import { isUnsupported } from "./inspection.js"

/** A definition's shape, for comparing a definition with the one an implementation was built from. */
export const fingerprint = (d: { readonly kind: string } & Record<string, any>): string => {
  const js = (x: Schema.Top) => JSON.stringify(Schema.toJsonSchemaDocument(x as never))
  const sig = (m: Definition<Signature>) => [m.name, js(m.schemas.argument), js(m.schemas.result), js(m.schemas.error), js(m.schemas.emits), js(m.schemas.receives)].join("|")
  return d.kind === "actor"
    ? [js(d.constructorSchema), ...Object.values(d.methods as Record<string, Definition<Signature>>).map(sig).sort()].join("\n")
    : sig(d as never)
}
export class ShemProvider extends Context.Service<ShemProvider, Provider>()("shem/ShemProvider") {}
/** How long a submitted invocation's record is kept after its end, so its receipt attaches (ticket 32): 24 hours unless
 *  set. Read when a provider is built; each record's deadline is its end's time plus the retention then, so a record's
 *  rule does not change with later configuration, nor with which process reads it. */
export const ReceiptRetention = Context.Reference<Duration.Duration>("shem/ReceiptRetention", { defaultValue: () => Duration.millis(RECEIPT_RETENTION) })
/** The bounds of each actor's table of calls by idempotency key (decision 780, ticket 118): at most `count` calls and
 *  `bytes` bytes of keys, elements and ends, an entry over `endBytes` kept as "ran" (its duplicate `Unconfirmed`).
 *  1024 calls, 1 MiB and 64 KiB unless set; read when a provider is built, as `ReceiptRetention` is. */
export const CallTableBounds = Context.Reference<TableBounds>("shem/CallTableBounds", { defaultValue: () => DEFAULT_TABLE_BOUNDS })
/** Bounds that are whole numbers of at least one, else refused (`CallTableBounds`). */
export const checkTableBounds = (b: TableBounds): TableBounds => {
  for (const f of ["count", "bytes", "endBytes"] as const) if (!Number.isInteger(b[f]) || b[f] < 1) throw new Error(`CallTableBounds: ${f} ${String(b[f])} is not a whole number of at least 1`)
  return b
}
/** The longest retention a submission may ask for (`Invocation.withRetention`): 7 days unless set; one asking more
 *  is kept this long. Read when a provider is built, as `ReceiptRetention` is; a provider whose `ReceiptRetention` is
 *  longer is refused when built. */
export const MaxReceiptRetention = Context.Reference<Duration.Duration>("shem/MaxReceiptRetention", { defaultValue: () => Duration.millis(MAX_RECEIPT_RETENTION) })
/** The retention a submission asks for (`Invocation.withRetention`), if any: read by `submit`, in the caller's context. */
export const SubmitRetention = Context.Reference<Duration.Duration | undefined>("shem/SubmitRetention", { defaultValue: () => undefined })
/** The retention a provider keeps, in milliseconds (at least 0, whole). */
export const receiptRetentionMillis = (d: Duration.Duration): number => Math.max(0, Math.ceil(Duration.toMillis(d)))
/** The retention a record keeps (ms): the one its submission asked for, at most the provider's maximum; else the
 *  provider's default. */
export const retentionFor = (asked: number | undefined, defaultRetention: number, maxRetention: number): number =>
  asked === undefined ? defaultRetention : Math.min(Math.max(0, Math.ceil(asked)), maxRetention)
/** A provider's retentions checked when it is built: refused, naming both, if its default is past its maximum. */
export const checkRetentions = (where: string, defaultRetention: number, maxRetention: number): void => {
  if (defaultRetention > maxRetention) throw new Error(`${where}: the receipt retention (${defaultRetention} ms) is longer than the maximum a submission may ask for (${maxRetention} ms): set MaxReceiptRetention (maxReceiptRetention) at least as long`)
}
/** A duration a submission asks for, in ms: refused, naming it, if it is no finite duration of zero or more. */
const askedRetention = (where: string, value: unknown): Duration.Duration => {
  const d = Duration.isDuration(value) ? Option.some(value) : Duration.fromInput(value as Duration.Input)
  if (Option.isNone(d) || !Duration.isFinite(d.value) || Duration.isNegative(d.value)) throw new Error(`${where}: ${shown(value)} is not a finite duration of zero or more`)
  return d.value
}
type Submission = Effect.Effect<any, any, any>
/** Run `self` (a `submit`, or an Effect that submits) asking that each record it submits be kept this long after
 *  its invocation's end (at most the provider's `MaxReceiptRetention`), rather than the provider's `ReceiptRetention`.
 *  A duration that is not finite, or is negative, is refused when given. */
export const withRetention: {
  (retention: Duration.Input): <E extends Submission>(self: E) => E
  <E extends Submission>(self: E, retention: Duration.Input): E
} = function (...args: ReadonlyArray<unknown>): any {
  if (args.length >= 2) return Effect.provideService(args[0] as Submission, SubmitRetention, askedRetention("Invocation.withRetention", args[1]))
  const d = askedRetention("Invocation.withRetention", args[0])
  return (self: Submission) => Effect.provideService(self, SubmitRetention, d)
} as never
/** A host's `receiptRetention` option (a Duration input; Cloudflare's and Golem's hosts, which no Layer builds), in
 *  milliseconds: `RECEIPT_RETENTION` (24 hours) when left out; refused, naming the option, if it is no finite duration
 *  of zero or more. */
export const receiptRetentionOption = (where: string, value: unknown): number => {
  if (value === undefined) return RECEIPT_RETENTION
  const d = Duration.isDuration(value) ? Option.some(value) : Duration.fromInput(value as Duration.Input)
  if (Option.isNone(d) || !Duration.isFinite(d.value) || Duration.isNegative(d.value)) throw new Error(`${where}: receiptRetention ${shown(value)} is not a finite duration of zero or more`)
  return receiptRetentionMillis(d.value)
}
/** A host's `maxReceiptRetention` option, as `receiptRetentionOption` reads `receiptRetention`: `MAX_RECEIPT_RETENTION`
 *  (7 days) when left out. */
export const maxReceiptRetentionOption = (where: string, value: unknown): number => {
  if (value === undefined) return MAX_RECEIPT_RETENTION
  const d = Duration.isDuration(value) ? Option.some(value) : Duration.fromInput(value as Duration.Input)
  if (Option.isNone(d) || !Duration.isFinite(d.value) || Duration.isNegative(d.value)) throw new Error(`${where}: maxReceiptRetention ${shown(value)} is not a finite duration of zero or more`)
  return receiptRetentionMillis(d.value)
}
/** No record is kept for this receipt: never submitted (for its method and actor type), or deleted once its retention
 *  after the invocation's end had passed (`ReceiptRetention`). An attached call fails with it before any element. */
export class ReceiptNotFound extends Data.TaggedError("ReceiptNotFound")<{ readonly actor: ActorId<string>; readonly method: string; readonly handle: string }> {
  override get message(): string { return `ReceiptNotFound: no record is kept for ${this.actor.actor}.${this.method} receipt ${this.handle} (never submitted, or deleted after its retention)` }
}
/** A provider's end for an attach that finds no record (`ReceiptNotFound`, a failure no method's Schema decodes). */
export const receiptNotFound = (actor: ActorId<string> | undefined, method: string, handle: string): WireExit =>
  ({ _tag: "Failure", error: new ReceiptNotFound({ actor: actor ?? { actor: "", key: "" } as ActorId<string>, method, handle }) })
/**
 * How long a caller waits on a turn the store keeps refusing (decision 481) before it hears `Unavailable`
 * (`StoreRefused`, `ran: true`), and the most the pause grows to between its tries (from 200 ms, doubling). The turn's
 * message is still delivered again after that, until a run of it is saved, so the call may yet be applied. Unset, it is the provider's lease: the runners' on Effect Cluster, and on memory and SQLite, which have no
 * lease, the same default (`DEFAULT_LEASE`, 15 s), so one law has one default on every provider. Read as the provider's
 * Layer is built.
 */
export const RefusedTurnWait = Context.Reference<Duration.Input | undefined>("shem/RefusedTurnWait", { defaultValue: () => undefined })
/**
 * How long an actor of a memory or SQLite provider stays in memory with no open work (no invocation it serves, no
 * request it waits on but a sleep) before it is let go (ticket 33): on SQLite its snapshot is the store's, on memory one
 * kept for it; its next message restores it from there, as Effect Cluster passivates an idle entity and Cloudflare and
 * Golem evict an idle object or agent. A timer it set still fires, and wakes it. 5 minutes by default, as Effect
 * Cluster's actor entities. Read as the provider's Layer is built.
 */
export const IdleTime = Context.Reference<Duration.Input>("shem/IdleTime", { defaultValue: () => "5 minutes" })
/**
 * How long a function run of a memory or SQLite provider that was asked to stop (its caller interrupted it, every
 * caller of its key left, or the provider is closing) may take to end before it is reported unended (ticket 425): the
 * provider logs it at each bound until it ends, by name, and a caller that needs what it holds (a new call of its key)
 * ends `Unavailable` (`RunUnended`) within one bound. Nothing the run holds is freed before it has ended, so an
 * uninterruptible part (a WorkspaceLocal write) never overlaps what comes after; and no such wait is silent. The same
 * law holds on every provider, each with its own mid-call bound (Cluster's `midCallBoundOf`, Golem's and Cloudflare's
 * `MID_CALL_BOUND`). 30 seconds by default: chosen, not measured (a run in this process cannot lose its end, so only a
 * part of user code that does not end is reported, and an ordinary write ends well within it). Read as the provider's
 * Layer is built.
 */
export const MidCallBound = Context.Reference<Duration.Input>("shem/MidCallBound", { defaultValue: () => "30 seconds" })
/** A `MidCallBound` in milliseconds; one that is not a finite duration above zero is refused, naming it. */
export const midCallBoundOf = (given: Duration.Input): number => {
  const d = Duration.fromInput(given)
  if (Option.isNone(d) || !Duration.isFinite(d.value) || Duration.toMillis(d.value) <= 0) throw new Error(`ShemProvider.MidCallBound ${shown(given)} is not a finite duration above zero`)
  return Duration.toMillis(d.value)
}
/** An `IdleTime` in milliseconds; one that is not a finite duration of zero or more is refused, naming it. */
export const idleTimeOf = (given: Duration.Input): number => {
  const d = Duration.fromInput(given)
  if (Option.isNone(d) || !Duration.isFinite(d.value) || Duration.isNegative(d.value)) throw new Error(`ShemProvider.IdleTime ${shown(given)} is not a finite duration of zero or more`)
  return Duration.toMillis(d.value)
}
/** A `RefusedTurnWait` in milliseconds, `lease` where it is unset. */
export const refusedTurnWaitOf = (given: Duration.Input | undefined, lease: Duration.Input = DEFAULT_LEASE): number =>
  Duration.toMillis(Duration.fromInputUnsafe(given ?? lease))

/** Where a provider keeps actor snapshots (each host's engine tree and routes)
 *  and submitted invocations across restarts. */
export type StoreService = SystemStore
export class Store extends Context.Service<Store, StoreService>()("shem/Store") {}
/** A SQLite store's time columns (ticket 65), added to a table made before them: its rows' times unknown (null). */
export const stampColumns = (db: { exec: (sql: string) => void; prepare: (sql: string) => { all: () => Array<unknown> } }): void => {
  const columns = new Set((db.prepare("pragma table_info(shem_actors)").all() as Array<{ name: string }>).map((c) => c.name))
  // (another process sharing the file may add them first: its column is the same)
  const add = (column: string) => { try { db.exec(`alter table shem_actors add column ${column} integer`) } catch (e) { if (!/duplicate column/i.test(String(e))) throw e } }
  if (!columns.has("created")) add("created")
  if (!columns.has("active")) add("active")
}
/** A row's times, if it has them (a row from before the columns has none). */
export const stampsOf = (row: { created?: number | bigint | null; active?: number | bigint | null } | undefined): Stamps | undefined =>
  row === undefined || row.created == null || row.active == null ? undefined : { created: Number(row.created), active: Number(row.active) }
/** A store in this process (survives a provider, not the process). */
export const memoryStore: Layer.Layer<Store> = Layer.sync(Store, () => {
  const m = new Map<string, string>()
  // (each entry's first and last write, with the write: ticket 65's created and active times)
  const times = new Map<string, Stamps>()
  const stamp = (id: string) => { const now = Date.now(); times.set(id, { created: times.get(id)?.created ?? now, active: now }) }
  let clients: string | undefined
  return {
    save: (id, snap) => Effect.sync(() => { m.set(id, snap); stamp(id) }),
    load: (id) => m.get(id),
    remove: (id) => Effect.sync(() => { m.delete(id); times.delete(id) }),
    swap: (id, expected, next) => Effect.sync(() => {
      if (m.get(id) !== expected) return false
      if (next === undefined) { m.delete(id); times.delete(id) } else { m.set(id, next); stamp(id) }
      return true
    }),
    stamps: (id) => times.get(id),
    ids: () => [...m.keys()],
    saveClients: (json) => Effect.sync(() => { clients = json }),
    loadClients: () => clients
  }
})
/** How long a store's read waits, at most, for a lock another connection holds on its file (ms), blocking the event loop
 *  meanwhile: past it the read fails "database is locked". In WAL mode a read never waits on a writer; it meets a lock
 *  only while another connection rebuilds the WAL's index after a process ended without closing the store (recovery)
 *  or, as the file's last connection closes, copies the WAL into the file and deletes it (its last checkpoint). Each
 *  is work over the WAL, which stays near its auto-checkpoint size, 1000 pages (4 MiB), plus the last transaction (one
 *  entry: a statement of one row; a larger entry grows the WAL by its size). Measured on one Mac (APFS, unloaded): recovery of a 4 MiB WAL 1.4 to 4.8 ms, the
 *  last checkpoint 4 to 38 ms, its fsync included. The wait covers the work at a sustained 10 MiB/s, a hundredth of
 *  that disk's rate (a loaded or a spinning disk), 400 ms, and one more fsync, rounded up: 500 ms (ticket 304). */
const SQLITE_READ_WAIT = 500
/** The pauses between a write's tries while another process holds the file's write lock (ms), the last repeated:
 *  SQLite's own busy handler's (`sqliteDefaultBusyCallback`), slept by the event loop rather than in SQLite. */
const SQLITE_WRITE_PAUSES = [1, 2, 5, 10, 15, 20, 25, 25, 25, 50, 50, 100]
/** Ticket 304's check: the read wait of the stores opened after it is set (ms; none: `SQLITE_READ_WAIT`), and each
 *  write that met the lock, by its SQL, said before it is tried again or refused (so a check can see the wait whether
 *  or not the retry follows: mutant busy-not-retried, t304-land2). */
const sqliteTesting = (): { readWait?: () => number | undefined; busy?: (sql: string) => void } | undefined =>
  (globalThis as { [k: symbol]: ReturnType<typeof sqliteTesting> })[Symbol.for("shem/sqlite/testing")]
/** Whether a `node:sqlite` error is SQLite's busy result (`SQLITE_BUSY`, "database is locked"), any extended code. */
const isBusy = (e: unknown): boolean => {
  const code = (e as { errcode?: unknown } | null)?.errcode
  return typeof code === "number" ? (code & 0xff) === 5 : /database is locked/i.test(String(e))
}
/** A store's write (a statement, or the store's setup), tried at once and, each time it meets another process's write
 *  lock, again after a pause (`SQLITE_WRITE_PAUSES`) in which the event loop runs: the connection's busy timeout is 0,
 *  so no try waits in SQLite for the lock, and none blocks the event loop for longer than its own work (ticket 304).
 *  Made at once, it completes synchronously, as before. SQLite lets waiting writers in by polling, with no queue: under
 *  six processes saving at once one writer was starved past five seconds while the others went on committing
 *  (t300-land3). So a write waits until it is made: as long as other processes keep committing, and once they pause it
 *  is made; a process stopped holding the lock holds it for ever (decision 799's limit, as on Cluster).
 *  Retrying one statement is sound only in autocommit, where each is its own transaction: a BUSY there means the lock
 *  was never taken, so the next try starts afresh. Inside an open transaction a BUSY on its upgrade from read to write
 *  never clears by retrying the statement (two such transactions would wait on each other for ever), so there a BUSY
 *  is refused (`open`, the connection's `isTransaction`), for the transaction's owner to roll back. The store opens no
 *  transaction of its own, and any it ever opens must begin immediate, taking the write lock at once so no upgrade
 *  happens (`test/sqlite-begin-gate.mjs`, a static gate, with its mutants). A refusal dies, as a throw in a write did. */
const retried = <A>(sql: string, f: () => A, open: () => boolean): Effect.Effect<A> => {
  const attempt = (n: number): Effect.Effect<A> => Effect.suspend(() => {
    try { return Effect.succeed(f()) } catch (e) {
      if (!isBusy(e)) return Effect.die(e)
      sqliteTesting()?.busy?.(sql)
      if (open()) return Effect.die(e)
      return Effect.andThen(Effect.sleep(SQLITE_WRITE_PAUSES[Math.min(n, SQLITE_WRITE_PAUSES.length - 1)]), attempt(n + 1))
    }
  })
  return attempt(0)
}
/** A SQLite store (Node's built-in `node:sqlite`): survives the process. Its file is in WAL mode, with `synchronous =
 *  full` (a commit is on disk when it returns), on two connections: writes on one whose busy timeout is 0 (`retried`),
 *  reads on one that waits up to `SQLITE_READ_WAIT` (in WAL mode a read never waits on a writer). Both are closed with
 *  the store's scope, the last connection to close copying the WAL into the file and deleting it. */
export const sqliteStore = (path: string): Layer.Layer<Store> => Layer.effect(Store, Effect.gen(function* () {
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const { existsSync } = process.getBuiltinModule("node:fs") as typeof import("node:fs")
  // (a WAL is not tied to its file: one left by a process that ended without closing the store, beside a file since
  // removed, would be taken up by a fresh file of the same name, its entries coming back. In WAL mode the file holds
  // its first page from when it is made, so a WAL beside no file is a stale one: refused, never deleted)
  if (!existsSync(path)) {
    const stale = [`${path}-wal`, `${path}-shm`].filter((f) => existsSync(f))
    if (stale.length > 0) return yield* Effect.die(new Error(`the SQLite store ${path} is gone but its WAL files are still beside it (${stale.join(", ")}): if the store was meant to be deleted, delete them too; a fresh store would take up their entries`))
  }
  const closed = (db: import("node:sqlite").DatabaseSync) => Effect.sync(() => { if (db.isOpen) db.close() })
  const w = yield* Effect.acquireRelease(Effect.sync(() => new DatabaseSync(path)), closed)
  w.exec("pragma busy_timeout = 0")
  w.exec("pragma synchronous = full")
  const open = () => w.isTransaction
  const write = (sql: string) => retried(sql, () => w.exec(sql), open)
  // (a database in memory, `:memory:` or "", is this connection's alone: no other connection, no WAL, its reads its own)
  const inMemory = path === "" || path === ":memory:"
  // (the WAL copied into the file once it holds 1000 pages, SQLite's default, stated: the read bound, `SQLITE_READ_WAIT`,
  // holds only while the WAL stays near that size, which it does while no reader holds a transaction open long enough
  // to starve the checkpoint: the store's reads are single statements, each its own transaction)
  if (!inMemory) w.exec("pragma wal_autocheckpoint = 1000")
  if (!inMemory) yield* retried("pragma journal_mode = wal", () => {
    const mode = (w.prepare("pragma journal_mode = wal").get() as { journal_mode?: string } | undefined)?.journal_mode
    if (mode !== "wal") throw new Error(`the SQLite store ${path} could not be put in WAL mode (its journal mode: ${String(mode)})`)
  }, open)
  yield* write("create table if not exists shem_actors (id text primary key, snapshot text not null, created integer, active integer)")
  yield* write("create table if not exists shem_runtime (k text primary key, v text not null)")
  // (each entry's first write's time, `created`, and its last's, `active`, set by the statement that writes it: ticket
  // 65's times, with no write of their own, decision 496)
  yield* retried("stamp columns", () => stampColumns(w), open)
  // submitted invocations' records apart, their deadlines indexed (`ReceiptStore`, ticket 32)
  yield* write("create table if not exists shem_receipts (handle text primary key, until integer, record text not null)")
  yield* write("create index if not exists shem_receipts_until on shem_receipts (until)")
  // (the reads' connection, opened once the file is in WAL mode, closed before the writes' so the last to close, the
  // writes', copies the WAL in)
  const r = inMemory ? w : yield* Effect.acquireRelease(Effect.sync(() => new DatabaseSync(path)), closed)
  if (!inMemory) r.exec(`pragma busy_timeout = ${sqliteTesting()?.readWait?.() ?? SQLITE_READ_WAIT}`)
  const writing = (sql: string) => retried(sql, () => w.prepare(sql), open)
  const reading = (sql: string) => r.prepare(sql)
  const run = (st: import("node:sqlite").StatementSync, ...a: Array<import("node:sqlite").SQLInputValue>) => retried(st.sourceSQL, () => st.run(...a), open)
  const put = yield* writing("insert into shem_actors (id, snapshot, created, active) values (?, ?, ?, ?) on conflict(id) do update set snapshot = excluded.snapshot, active = excluded.active")
  const get = reading("select snapshot from shem_actors where id = ?")
  const all = reading("select id from shem_actors")
  const del = yield* writing("delete from shem_actors where id = ?")
  const times = reading("select created, active from shem_actors where id = ?")
  const putClients = yield* writing("insert into shem_runtime (k, v) values ('clients', ?) on conflict(k) do update set v = excluded.v")
  const putReceipt = yield* writing("insert into shem_receipts (handle, until, record) values (?, ?, ?) on conflict(handle) do update set until = excluded.until, record = excluded.record")
  const getReceipt = reading("select record from shem_receipts where handle = ?")
  const delReceipt = yield* writing("delete from shem_receipts where handle = ?")
  const runningReceipts = reading("select handle, record from shem_receipts where until is null")
  const dueReceipts = yield* writing("delete from shem_receipts where handle in (select handle from shem_receipts where until <= ? order by until limit ?)")
  const nextReceipt = reading("select min(until) as m from shem_receipts")
  const endedReceipts = reading("select handle, record from shem_receipts where until > ?")
  const getClients = reading("select v from shem_runtime where k = 'clients'")
  // (each one statement: the comparison and the change are one, against any connection to the file)
  const insertIfAbsent = yield* writing("insert into shem_actors (id, snapshot, created, active) values (?, ?, ?, ?) on conflict(id) do nothing")
  const updateIf = yield* writing("update shem_actors set snapshot = ?, active = ? where id = ? and snapshot = ?")
  const deleteIf = yield* writing("delete from shem_actors where id = ? and snapshot = ?")
  // (a store closes its connections with its scope: one used after that, built with `Effect.provide` around a read of
  // it say, is refused naming that, at the call and again as its effect runs, not with SQLite's "statement has been
  // finalized")
  const usable = () => { if (!w.isOpen) throw new Error(`the SQLite store ${path} was used after its scope closed: build it in the scope it is used in (Layer.build, or Layer.buildWithScope), not with Effect.provide around a read of it`) }
  const guarded = <F extends (...a: Array<any>) => unknown>(f: F): F => ((...a: Array<unknown>) => {
    usable()
    const out = f(...a)
    return Effect.isEffect(out) ? Effect.andThen(Effect.sync(usable), out) : out
  }) as F
  const guardAll = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "function" ? guarded(v as (...a: Array<any>) => unknown) : v])) as T
  const store: StoreService = guardAll({
    file: path,
    save: (id, snap) => Effect.suspend(() => { const now = Date.now(); return Effect.asVoid(run(put, id, snap, now, now)) }),
    remove: (id) => Effect.asVoid(run(del, id)),
    swap: (id, expected, next) => Effect.suspend(() => {
      const now = Date.now()
      if (expected === undefined) return next === undefined ? Effect.sync(() => get.get(id) === undefined) : Effect.map(run(insertIfAbsent, id, next, now, now), (r) => r.changes > 0)
      return Effect.map(next === undefined ? run(deleteIf, id, expected) : run(updateIf, next, now, id, expected), (r) => r.changes > 0)
    }),
    stamps: (id) => stampsOf(times.get(id) as { created?: number | null; active?: number | null } | undefined),
    load: (id) => (get.get(id) as { snapshot?: string } | undefined)?.snapshot,
    ids: () => (all.all() as Array<{ id: string }>).map((r) => r.id),
    saveClients: (json) => Effect.asVoid(run(putClients, json)),
    loadClients: () => (getClients.get() as { v?: string } | undefined)?.v,
    receipts: guardAll({
      save: (handle, record, until) => Effect.asVoid(run(putReceipt, handle, until ?? null, record)),
      load: (handle) => (getReceipt.get(handle) as { record?: string } | undefined)?.record,
      remove: (handle) => Effect.asVoid(run(delReceipt, handle)),
      running: () => (runningReceipts.all() as Array<{ handle: string; record: string }>).map((r) => [r.handle, r.record] as const),
      removeDue: (now, limit) => Effect.map(run(dueReceipts, now, limit), (r) => Number(r.changes)),
      next: () => { const m = (nextReceipt.get() as { m: number | null } | undefined)?.m; return m === null || m === undefined ? undefined : m },
      ended: (now) => (endedReceipts.all(now) as Array<{ handle: string; record: string }>).map((r) => [r.handle, r.record] as const)
    } satisfies NonNullable<StoreService["receipts"]>)
  } satisfies StoreService)
  return store
}))

/** Core capabilities every provider supplies; timers are answered by actor hosts
 *  themselves (scheduled wires), so this executor map is for the rest. */
const coreFunctions = (): ReadonlyMap<string, FunctionService> => new Map([
  [Sleep.name, { definition: Sleep as Definition<Signature>, call: (a: unknown) => Effect.sleep(Math.max(0, (a as { millis: number }).millis)) }]
])
const encodeWith = toJson
const decodeWith = fromJson
import { fromJson, toJson } from "./json.js"
import { defectReport } from "./defect-report.js"

/** An entry point of the in-process system that answers once its store writes have completed (at once, for a store
 *  whose writes complete synchronously; else once the output gate lets them through): a failure, or a throw, dies, as
 *  a throw inside `Effect.sync` does. */
const awaiting = <A>(go: (ok: (a: A) => void, fail: (e: unknown) => void) => void): Effect.Effect<A> => Effect.callback<A>((resume) => {
  try { go((a) => resume(Effect.succeed(a)), (e) => resume(Effect.die(e))) } catch (e) { resume(Effect.die(e)) }
})
/** The logging of the context a provider is built in (its loggers, where they write, the least level logged): what the
 *  provider runs on its own logs as the code that built it does (under `shem`, to stderr), not with Effect's defaults. */
const logging = Effect.map(Effect.all([Effect.service(Logger.CurrentLoggers), Effect.service(Logger.LogToStderr), Effect.service(References.MinimumLogLevel)]),
  ([loggers, toStderr, least]) => <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(
    Effect.provideService(Logger.CurrentLoggers, loggers), Effect.provideService(Logger.LogToStderr, toStderr), Effect.provideService(References.MinimumLogLevel, least)))
type Logging = Effect.Success<typeof logging>
const makeProvider = (store?: StoreService, retention: number = RECEIPT_RETENTION, maxRetention: number = MAX_RECEIPT_RETENTION, refusedTurnWait = refusedTurnWaitOf(undefined), logged?: Logging, idleTime = idleTimeOf("5 minutes"), tableBounds: TableBounds = DEFAULT_TABLE_BOUNDS, midCallBound = midCallBoundOf("30 seconds")): Provider => {
  checkRetentions("ShemProvider", retention, maxRetention)
  const core = coreFunctions()
  const sys = new LocalSystem(store, retention, idleTime)
  sys.midCallBound = midCallBound
  sys.tableBounds = checkTableBounds(tableBounds)
  if (logged !== undefined) sys.fork = (effect) => Effect.runFork(logged(effect))
  sys.refusedTurnWait = refusedTurnWait
  const pubsub = Effect.runSync(PubSub.unbounded<ProviderEvent>())
  sys.observer = (e) => { PubSub.publishUnsafe(pubsub, e) }
  const hosted = new Map<string, { impl: AnyActorImpl; functions: ReadonlyMap<string, FunctionService> }>()
  const registered = new Map<string, FunctionService>()
  // (function implementations built over this provider, by name, and the implementation each function call triggered
  // from Effect code in this process was made through, by handle: what a call kept in the store runs, ticket 1)
  const implementations = new Map<string, FunctionService>()
  const triggeredWith = new Map<string, FunctionService>()
  // (and the implementation each call made with a key its caller gave runs, by handle: `callOnce`, decision 815)
  const calledWith = new Map<string, FunctionService>()
  /** The implementation a function call runs: its actor's (hosted with it), or registered; for a call triggered from
   *  Effect code (no actor made it), the one its caller saw, else one registered, built here, or hosted with any actor. */
  const implementationOf = (wire: Extract<Wire, { t: "call" }>): FunctionService | undefined => {
    const type = wire.by ?? (wire.replyTo.kind === "actor" ? wire.replyTo.actor : "")
    if (type !== "") return core.get(wire.name) ?? hosted.get(type)?.functions.get(wire.name) ?? registered.get(wire.name)
    const f = core.get(wire.name) ?? calledWith.get(wire.handle) ?? triggeredWith.get(wire.handle) ?? registered.get(wire.name) ?? implementations.get(wire.name)
    if (f) return f
    for (const h of hosted.values()) { const g = h.functions.get(wire.name); if (g) return g }
    return undefined
  }
  /** Every function this host hosts, registered first: a kept run's clients (`keptRun`, ticket 297). */
  const hostFunctions = (): Array<FunctionService> => [...registered.values(), ...implementations.values(), ...[...hosted.values()].flatMap((h) => [...h.functions.values()])]
  /** Every actor this host hosts: a kept run's evidence of them (`keptRun`, ticket 297). */
  const hostActors = (): Array<ActorDefinitionBase<any, any, any>> => [...hosted.values()].map((h) => h.impl.definition as ActorDefinitionBase<any, any, any>)
  sys.canCall = (wire) => implementationOf(wire) !== undefined
  // (a function unsafe to repeat, by its implementation's definition: its start is recorded before it runs, 815)
  sys.unsafe = (wire) => unsafeToRepeat(implementationOf(wire)?.definition as never)
  // Function calls run here, through the implementations their actor was hosted with.
  sys.executor = (wire, answer) => {
    // (none here: the call is still answered, interrupted, as every other provider's `executeCall` answers it)
    // (a kept run, from Effect code, scope "": with its host's services, registered or not, its caller's or none: ticket 297)
    const found = implementationOf(wire)
    const f = found !== undefined && wire.scope === "" ? keptRun(found, hostFunctions(), hostActors()) : found
    calledWith.delete(wire.handle)
    const fromEffect = triggeredWith.delete(wire.handle)
    const input = callInput()
    // (a call triggered from Effect code that fails is logged, as a triggered call run in its caller's process was)
    const told = fromEffect ? (w: Wire) => { if (w.t === "end" && w.exit?._tag === "Failure") sys.fork(Effect.logWarning(`a triggered call of ${wire.name} failed`, w.exit.error)); return answer(w) } : answer
    // (an answer the system says to wait on, an element whose actor's turn waits for room: the run waits, `bounds.ts`)
    const fiber = sys.fork(executeCall(f, wire, (w) => Effect.suspend(() => { const applied = told(w); return applied === undefined ? Effect.void : Effect.promise(() => applied) }), (m) => { sys.defect(m) }, input))
    // (`ended` once the fiber has ended: Fiber.interrupt waits for it, an uninterruptible part included, ticket 147)
    return { send: (v, taken) => input.offer(v, taken), interrupt: (ended) => { Effect.runFork(Effect.ensuring(Fiber.interrupt(fiber), Effect.sync(() => ended?.()))) } }
  }
  const portFor = (d: ActorDefinitionBase<any, any, any>, method: string, handle: string, id?: ActorId<string>): unknown => {
    const m = (d.methods as Record<string, Definition<Signature>>)[method]!
    let started: Parameters<InvocationPort["start"]>[0] | undefined
    const port: InvocationPort = {
      applies: true,
      size: (v) => sizeOf(encodeWith(m.schemas.receives, v)),
      // (no record: never submitted, another method's, or deleted after its retention, ticket 32)
      start: (events) => { started = events; if (sys.attach(d, method, handle, events)) events.found?.(); else events.end(receiptNotFound(id, method, handle)) },
      send: (v) => sys.send(d, handle, v, started?.applied),
      interrupt: () => sys.interrupt(handle),
      // (an attach over HTTP at its bound: it hears nothing more, its invocation running on, decision 517)
      leave: () => { if (started !== undefined) sys.detach(started) }
    }
    return streams(m) ? channelCall(port) : effectCall(port)
  }
  const provider: Provider & { readonly stop: () => Promise<void> | undefined } = {
    stop: () => sys.stop(),
    platform: "memory",
    // (what this system hosts and created, or its store holds: ticket 65)
    list: (actor, page) => Effect.sync(() => pageFrom(sys.list(actor), page)),
    // (its snapshot as this system holds it, or its store: ticket 66)
    inspect: (actor, key) => Effect.sync(() => sys.inspect({ actor, key } as ActorId<string>)),
    // (its client records, triggered requests and timers, held in memory as in its store: ticket 67)
    calls: () => Effect.sync(() => sys.calls()),
    // (the invocation interrupted as an attached caller going away interrupts it, answered once its end is kept: ticket 70)
    cancel: (d, method, handle) => awaiting<Cancelled>((ok) => { sys.cancel(d, method, handle, ok) }),
    host: (impl, functions) => Effect.sync(() => {
      const already = hosted.get(impl.definition.name)
      if (already) {
        // hosted once (a Layer built twice); another definition under that name would never run
        if (already.impl.definition !== impl.definition && fingerprint(already.impl.definition as never) !== fingerprint(impl.definition as never))
          throw new Error(`the actor type ${impl.definition.name} is already hosted, from a different definition`)
        // (another implementation of it, in another `host` Layer, would never run: refused, as `host(a, b)` is)
        if (already.impl !== impl) throw new Error(`the actor type ${impl.definition.name} is already hosted, by another implementation`)
        return
      }
      hosted.set(impl.definition.name, { impl, functions })
      sys.register(impl as never)
      sys.resume(impl.definition.name) // a previous process's work for this type, if any
      sys.functionsChanged()           // (and kept function calls waiting on its type, or on a function it was given)
    }),
    register: (f) => Effect.sync(() => { registered.set(f.definition.name, f); sys.functionsChanged() }),
    implemented: (f) => { implementations.set(f.definition.name, f); sys.functionsChanged() },
    hostFunctions,
    hostActors,
    implementationOf: (actor) => hosted.get(actor)?.impl,
    defect: (message) => { sys.defect(message) },
    // kept in the store as a timer whose wire is the call, until the call has ended (with a store, it survives a restart)
    // (`keyed`: one per key in the function's table, decision 815)
    triggerFunction: (f, argument, at, key, keyed) => awaiting<string>((ok, fail) => {
      const handle = `ft-${fresh()}`
      triggeredWith.set(handle, f)
      const timer = freshTimerId()
      sys.callAt(f.definition.name, argument, at.getTime(), key, handle, (made, e) => { if (made) return ok(timer); triggeredWith.delete(handle); fail(e) }, timer, keyed === true)
    }),
    // a call made with a key its caller gave: through the function's table here (decision 815), run by `f`
    callOnce: (f, argument) => {
      const d = f.definition
      let call: ReturnType<LocalSystem["callOnce"]> | undefined
      let applied: (() => void) | undefined
      // (the handle `f` is bound to, until the call ends or is left: a duplicate's, attached or answered from the table,
      // never runs, so nothing else would let it go)
      let bound: string | undefined
      const done = () => { if (bound !== undefined) calledWith.delete(bound) }
      const port: InvocationPort = {
        applies: true,
        size: (v) => sizeOf(encodeWith(d.schemas.receives, v)),
        start: (events, key) => {
          applied = events.applied
          const decoded = { element: (v: unknown) => events.element(decodeWith(d.schemas.emits, v)), end: (exit: WireExit) => { done(); events.end(decodeEnd(d, exit, (m) => sys.defect(m))) } }
          call = sys.callOnce(d.name, encodeWith(d.schemas.argument, argument), key ?? fresh(), decoded, (handle) => { bound = handle; calledWith.set(handle, f) })
        },
        send: (v) => { if (call !== undefined) call.send(encodeWith(d.schemas.receives, v), applied); else applied?.() },
        interrupt: () => { done(); call?.interrupt() }
      }
      return streams(d) ? channelCall(port) : effectCall(port)
    },
    start: (actor, how) => awaiting<ActorId<string>>((ok, fail) => {
      if (!hosted.has(actor)) throw new Error(`no implementation of ${actor} is hosted`)
      if ("create" in how) return sys.create(actor, how.create, how.definition, (id, e) => id ? ok(id) : fail(e))
      // the key respelled through the definition, as every delivery respells it (a tool's `to`, a receipt's id)
      const id = { actor: how.id.actor, key: respelled(hosted.get(actor)!.impl.definition, how.id.key) } as ActorId<string>
      // an argument id whose actor cannot start (its `init` throws, its state does not encode) is still its id: calls
      // to it end interrupted, as on every other provider; a created id that names no actor is none
      // (and a created id whose creation is recorded, its actor unable to start, likewise)
      sys.ensure(id, (exists) => !exists && !id.key.startsWith("arg:") && !sys.created(id) ? fail(new Error(`no actor ${id.actor}/${id.key}`)) : ok(id))
    }),
    client: (d, id) => sys.messageClient(d, id),
    call: (name, argument) => {
      const f = registered.get(name)
      // (a streaming one run ahead of its caller, within the bound every provider keeps, `bounds.ts`)
      if (!f) return Effect.die(new Error(`no implementation of ${name} is registered`))
      const c = callJson(f, argument)   // JSON in, JSON out
      return Effect.isEffect(c) ? c : runAhead(c)
    },
    registry: Effect.sync(() => makeRegistry(provider, [...registered.values()], [...hosted.values()].map((h) => h.impl.definition))),
    resolve: (r) => {
      const found = r.kind === "actor" ? hosted.get(r.definition.name)?.impl.definition : registered.get(r.definition.name)?.definition
      if (!found) return Effect.fail(new Unavailable({ kind: r.kind, name: r.definition.name, reason: { _tag: r.kind === "actor" ? "NotHosted" : "NotRegistered" }, ran: false }))
      if (fingerprint(found as never) !== fingerprint(r.definition as never)) return Effect.fail(new Unavailable({ kind: r.kind, name: r.definition.name, reason: { _tag: "DefinitionDiffers" }, ran: false }))
      return Effect.void
    },
    submit: (d, id, message, key, asked, keyed) => awaiting<string>((ok, fail) => {
      sys.open(d, id, message._tag, message.argument, key ?? fresh(), true, undefined, (handle, e) => handle !== undefined ? ok(handle) : fail(e), retentionFor(asked, retention, maxRetention), keyed === true)
    }),
    attach: (d, method, handle, id) => portFor(d, method, handle, id),
    events: Stream.fromPubSub(pubsub),
    trigger: (d, id, message, at, key, keyed) => awaiting<string | void>((ok, fail) => {
      // with a time: a durable timer (with a store, it survives a restart), a time already passed too, so a call
      // triggered for a time already passed does not overtake one triggered before it, due no later and still waiting on its
      // timer (its due time comes first, and ties go in the order set, adversarial pass 103); without one: at once
      // (at a time, answered with the timer's id once it is kept: ticket 71)
      if (at) { const timer = freshTimerId(); sys.invokeAt(d, id, message._tag, message.argument, at.getTime(), key ?? fresh(), (made, e) => made ? ok(timer) : fail(e), timer, keyed === true && key !== undefined) }
      else sys.fire(d, id, message._tag, message.argument, key ?? fresh(), (made, e) => made ? ok() : fail(e), keyed === true && key !== undefined)
    }),
    // (a timer still armed dropped, from memory and then the store: ticket 71)
    cancelTimer: (target, timer) => awaiting<TimerCancelled>((ok, fail) => { sys.cancelTimer(target, timer, ok, fail) })
  }
  // (its in-process system, for the bookkeeping property to read on a real provider, pass 109: not API)
  Object.defineProperty(provider, SYSTEM, { value: sys, enumerable: false })
  return provider
}
/** A memory or SQLite provider stopped as its Layer goes: once every function run it holds has ended (ticket 425: a
 *  run's uninterruptible part never outlives the provider's scope, and one that does not end is reported at each
 *  mid-call bound, `MidCallBound`, never waited on in silence). */
const stopped = (p: Provider): Effect.Effect<void> => Effect.suspend(() => {
  const ending = (p as { readonly stop?: () => Promise<void> | undefined }).stop?.()
  // (nothing running: over at once, synchronously, so a Layer released inside Effect.runSync still is)
  return ending === undefined ? Effect.void : Effect.promise(() => ending)
})
/** The key under which a memory or SQLite provider keeps its in-process system (tests only, not API). */
export const SYSTEM: unique symbol = Symbol.for("shem/internal/system") as never
/** The in-memory provider: one process, actor hosts over a queue. */
export const memory: Layer.Layer<ShemProvider> = Layer.effect(ShemProvider, Effect.flatMap(Effect.all([Effect.service(ReceiptRetention), Effect.service(MaxReceiptRetention), Effect.service(CallTableBounds)]), ([retention, max, bounds]) =>
  // when the provider goes, so do its timers
  Effect.acquireRelease(Effect.flatMap(Effect.all([Effect.service(RefusedTurnWait), logging, Effect.service(IdleTime), Effect.service(MidCallBound)]), ([wait, logged, idle, bound]) => Effect.sync(() => makeProvider(undefined, receiptRetentionMillis(retention), receiptRetentionMillis(max), refusedTurnWaitOf(wait), logged, idleTimeOf(idle), bounds, midCallBoundOf(bound)))), (p) => stopped(p))))
/** The in-memory runtime with actor state in a `Store` (memory or SQLite):
 *  actors survive a restart of the provider, and their pending work resumes. */
export const persistent: Layer.Layer<ShemProvider, never, Store> = Layer.effect(ShemProvider, Effect.flatMap(Effect.all([Effect.service(Store), Effect.service(ReceiptRetention), Effect.service(MaxReceiptRetention), Effect.service(RefusedTurnWait), logging, Effect.service(IdleTime), Effect.service(CallTableBounds), Effect.service(MidCallBound)]), ([store, retention, max, wait, logged, idle, bounds, bound]) =>
  // when the provider goes (a restart), its timers stop here; the store keeps them for the next one
  // (once what it writes as it starts is made: refused, at once or later, the Layer fails, the provider stopped)
  Effect.acquireRelease(Effect.suspend(() => {
    const p = makeProvider(store, receiptRetentionMillis(retention), receiptRetentionMillis(max), refusedTurnWaitOf(wait), logged, idleTimeOf(idle), bounds, midCallBoundOf(bound))
    const stop = stopped(p)
    return Effect.as(Effect.onError((p as unknown as { readonly [SYSTEM]: LocalSystem })[SYSTEM].opened, () => stop), p)
  }), (p) => stopped(p))))

/** The first actor type named twice among implementations (never if none is). */
type TwiceNamed<Is extends ReadonlyArray<unknown>, Seen extends ReadonlyArray<unknown> = []> =
  Is extends readonly [infer H, ...infer R] ? (ClashesAny<NameOfImpl<H>, Seen> extends true ? DefinitionOfImpl<H>["name"] : TwiceNamed<R, [...Seen, NameOfImpl<H>]>) : never
type BrandOf<H> = [H] extends [{ readonly "~shem/implements": (definition: infer D) => unknown }] ? D : never
type NameOfImpl<H> = BrandOf<H>["name" & keyof BrandOf<H>]
type NameIfOne<H> = OneName<DefinitionOfImpl<H>["name"]> extends true ? DefinitionOfImpl<H>["name"] : never
type OneName<T> = [T] extends [string] ? ({} extends Record<T, 1> ? false : true) : false
/** Implementations of distinct actor types (an actor type is hosted once: a second would never run). */
/** Hosting an actor type twice, as a requirement no Layer provides (in the result, not the arguments, so
 *  a generic helper, whose names are not known, still hosts). */
export type HostedTwice<Is extends ReadonlyArray<unknown>> = TwiceNamed<Is> extends infer X ? ([X] extends [never] ? never : { readonly "an actor type is hosted twice": X }) : never
/** An implementation whose brand names another definition than its `definition` (one relabelled, `Object.assign({}, a,
 *  { definition: B })`), as a requirement no Layer provides: it implements neither (the Layer refuses it when built).
 *  (In the result, as `HostedTwice`, so a generic helper's implementation, whose brand and definition are one type,
 *  still hosts.) */
export type Relabelled<Is extends ReadonlyArray<unknown>> = Is[number] extends infer H ? (H extends unknown ? RelabelledOne<H> : never) : never
type RelabelledOne<H> = H extends { readonly definition: infer D; readonly "~shem/implements": infer B }
  ? ([B] extends [(definition: D) => D] ? ([(definition: D) => D] extends [B] ? never : { readonly "an implementation relabelled with another definition implements neither": D }) : { readonly "an implementation relabelled with another definition implements neither": D })
  : never
type ImplementedOf<I> = I extends { readonly "~shem/implements": (definition: infer D) => unknown } ? D : never
type IsUnionOf<T> = [T] extends [UnionToIntersectionOf<T>] ? false : true
type UnionToIntersectionOf<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never
/**
 * Host local actor implementations with the provider. The Layer provides
 * `Actor.Available<D>` for each and requires what they need. Implementations
 * stay values (they compose); hosting installs them.
 */
export const host = <const Is extends ReadonlyArray<AnyActorImpl>>(...impls: Is):
  Layer.Layer<ProvidedImpls<Is>, never, ShemProvider | Exclude<RequirementsOf<Is[number]>, ProvidedImpls<Is>> | HostedTwice<Is> | Relabelled<Is>> =>
  Layer.effectContext(Effect.gen(function* () {
    const provider = yield* ShemProvider
    const all = yield* Effect.context<never>()
    let ctx = Context.empty() as Context.Context<never>
    for (const impl of impls as ReadonlyArray<AnyActorImpl>) {
      if (!isImplementation(impl)) throw new Error(`ShemProvider.host: ${impl.definition?.name ?? "this"} is not an implementation Actor.implement made of the definition it names`)
      const functions = new Map<string, FunctionService>()
      for (const [name, ds] of functionDefinitions(impl)) {
        const f = Context.getOption(all, fnKey(name))
        if (Option.isSome(f)) { for (const d of ds) sameFunction(f.value, d); functions.set(name, f.value) }
      }
      yield* provider.host(impl, functions)
      ctx = Context.add(ctx, actorKey(impl.definition.name), { definition: impl.definition }) as never
    }
    return ctx
  })) as never

/** `remote`'s options, checked when given (null lists read as none, as undefined ones). */
const checkRemote = (defs: unknown): void => {
  refuseNonObject("ShemProvider.remote", defs)
  if (defs === undefined) throw new Error("ShemProvider.remote: the options are not an object")
  refuseUnknownKeys("ShemProvider.remote", defs, ["functions", "actors"])
  // (Shem's own, a creation or a core capability such as `shem.sleep`, which no other process implements: named, as
  // `Fn.implement` names them; a creation, a function object, was refused as "not a list of function definitions",
  // and `shem.sleep` failed the Layer as not registered; adversarial pass 110)
  const fs = (defs as { functions?: unknown }).functions
  if (Array.isArray(fs)) for (const f of fs) {
    const name = (f as { name?: unknown } | null)?.name
    if (typeof name === "string" && /^(shem\.|create:)/.test(name)) throw new Error(`ShemProvider.remote: functions holds ${name}, Shem's own (${name.startsWith("create:") ? `a creation: list the actor definition ${name.slice(7)} in actors` : "every host answers it itself"}), not a function implemented elsewhere`)
  }
  const of = (kind: "function" | "actor") => (v: unknown) => Array.isArray(v) && v.every((d) => d !== null && typeof d === "object" && (d as { kind?: unknown }).kind === kind && (kind === "actor" || (d as { owner?: unknown }).owner === ""))
  const { functions, actors } = defs as { functions?: unknown; actors?: unknown }
  if (functions !== null) refuseValue("ShemProvider.remote", "functions", functions, of("function"), "a list of function definitions (Fn.define's)")
  if (actors !== null) refuseValue("ShemProvider.remote", "actors", actors, of("actor"), "a list of actor definitions (Actor.define's)")
}

/**
 * Definitions implemented elsewhere: the provider finds the implementation
 * backing each (and checks it was built from the same definition), or the
 * Layer fails with `Unavailable`; then it routes calls and creations.
 * Provides `Fn.Available` and `Actor.Available` for each, so code holding
 * only the definitions calls and creates type-safely.
 */
// (not Shem's own functions, a creation or a core capability such as `Timer.Sleep`: no other process implements them, so
// the evidence remote gave for them was a lie, `Fn.client(Timer.Sleep)` compiling to a Layer that always failed, and a
// creation refused when built; each is a requirement no Layer provides, naming it, as `Fn.implement` refuses them; in the
// requirements, not the list's type, which would stop `[...fs, F]` reading as a tuple; adversarial pass 110)
export const remote = <const Fs extends ReadonlyArray<Fn<any>> = [], const As extends ReadonlyArray<ActorDefinitionBase<any, any, any>> = []>(
  defs: { readonly functions?: Fs; readonly actors?: As }
): Layer.Layer<ProvidedFns<Fs> | ProvidedActors<As>, Unavailable, ShemProvider | ShemsOwnIn<Fs>> =>
  // (a key it does not read is refused: a misspelled `actors` provided nothing, adversarial pass 102; so are options
  // that are no object, and lists that are not of definitions of their kind, which failed the Layer when built, or
  // resolved a string letter by letter; adversarial pass 109)
  (checkRemote(defs), Layer.effectContext(Effect.gen(function* () {
    const provider = yield* ShemProvider
    let ctx = Context.empty() as Context.Context<never>
    for (const f of (defs.functions ?? []) as ReadonlyArray<Definition<Signature>>) {
      yield* provider.resolve({ kind: "function", definition: f })
      ctx = Context.add(ctx, fnKey(f.name), { definition: f, call: viaJson(f.schemas, (json) => provider.call(f.name, json)) }) as never
    }
    for (const d of (defs.actors ?? []) as ReadonlyArray<ActorDefinitionBase<any, any, any>>) {
      yield* provider.resolve({ kind: "actor", definition: d })
      ctx = Context.add(ctx, actorKey(d.name), { definition: d }) as never
    }
    return ctx
  }))) as never

/** Shem's own functions in a list (a creation, a core capability), each a requirement no Layer provides, naming it. */
type ShemsOwnIn<Fs extends ReadonlyArray<unknown>> = Fs[number] extends infer F ? (F extends Definition<infer Sg> ? ([ShemsOwnKind<Sg>] extends [true] ? ReservedName<Sg["name"]> : never) : never) : never
/** Whether a signature is Shem's own, by its kind (a literal every definition fixes; `any` is not). */
type ShemsOwnKind<Sg> = "kind" extends keyof Sg ? (NonNullable<Sg["kind" & keyof Sg]> extends "core" | "create" ? true : false) : false

/** Register local functions: in the registry, and callable from elsewhere. */
export const register = <const Fs extends ReadonlyArray<Fn<any>>>(...fs: Fs): Layer.Layer<never, never, ShemProvider | FnAvailableOfDef<Fs[number]>> =>
  Layer.effectDiscard(Effect.gen(function* () {
    const provider = yield* ShemProvider
    const all = yield* Effect.context<never>()
    for (const f of fs as ReadonlyArray<Definition<Signature>>) {
      const svc = Context.getUnsafe(all, fnKey(f.name)) as FunctionService
      sameFunction(svc, f)   // (another definition's implementation of the name is not registered as this one)
      yield* provider.register(svc)
    }
  })) as never

/** Every wire delivered to an actor, as the provider observes it (process-wide
 *  events, as Flue's `observe`); empty where the provider does not observe. */
export const events: Stream.Stream<ProviderEvent, never, ShemProvider> =
  Stream.unwrap(Effect.map(Effect.service(ShemProvider), (p: Provider) => p.events ?? Stream.empty))
/** The registry, untyped: what the provider offers. */
export const registry: Effect.Effect<Registry, never, ShemProvider> = Effect.flatMap(ShemProvider, (p: Provider) => p.registry)

/** What an implementation may request: the functions it may call, the actor
 *  types whose methods it may call, the actor types it may create, and the
 *  core capabilities it uses. A provider derives permissions from it (on
 *  Golem, invoke grants). Mirrors `RequirementsOf`, at runtime. */
export interface Permissions {
  readonly functions: ReadonlyArray<string>
  readonly calls: ReadonlyArray<string>
  readonly creates: ReadonlyArray<string>
  readonly core: ReadonlyArray<string>
}
export const permissions = (impl: AnyActorImpl): Permissions => {
  const functions = new Set<string>(), calls = new Set<string>(), creates = new Set<string>(), core = new Set<string>()
  const visit = (d: { children: Record<string, any> }) => {
    for (const slot of Object.values(d.children)) {
      const defs = slot.kind === "modes" ? Object.values(slot.cases) : [slot.def]
      for (const c of defs as any[]) {
        if (c.role === "request" && c.target) {
          const name = String(c.target.name)
          if (c.target.owner !== "") calls.add(String(c.target.owner))
          else if (name.startsWith("create:")) creates.add(name.slice("create:".length))
          else if (name.startsWith("shem.")) core.add(name)
          else functions.add(name)
        }
        visit(c)
      }
    }
  }
  visit(impl as never)
  return { functions: [...functions].sort(), calls: [...calls].sort(), creates: [...creates].sort(), core: [...core].sort() }
}
/** The function definitions an implementation requests, by name (what its children await). */
// (every definition each name is requested by: two nodes of one actor may request two definitions of a name)
export const functionDefinitions = (impl: AnyActorImpl): ReadonlyMap<string, ReadonlySet<Definition<Signature>>> => {
  const out = new Map<string, Set<Definition<Signature>>>()
  const visit = (d: { children: Record<string, any> }) => {
    for (const slot of Object.values(d.children)) for (const c of (slot.kind === "modes" ? Object.values(slot.cases) : [slot.def]) as any[]) {
      if (c.role === "request" && c.target && c.target.owner === "") {
        const name = String(c.target.name)
        out.set(name, (out.get(name) ?? new Set()).add(c.target))
      }
      visit(c)
    }
  }
  visit(impl as never)
  return out
}
const fnPrints = new WeakMap<object, string>()
const fnPrint = (d: Definition<Signature>) => { let p = fnPrints.get(d); if (p === undefined) { p = fingerprint(d as never); fnPrints.set(d, p) } return p }
/** The implementation available for a function name is of this definition (two definitions of one name
 *  merged into one Layer leave the last: a defect, as for actors), or throws. */
export const sameFunction = (svc: FunctionService, d: Definition<Signature>): void => {
  if (svc.definition !== d && fnPrint(svc.definition) !== fnPrint(d)) throw new Error(`the function ${d.name} available here is implemented from a different definition`)
}

/** For providers that look functions up by name (Cloudflare, Golem): the names whose implementation in
 *  `ctx` is of a different definition than one these actors request, each with its reason (a provider
 *  treats those names as unimplemented, as `host` refuses them). */
export const otherFunctions = (impls: ReadonlyArray<AnyActorImpl>, ctx: Context.Context<never>): ReadonlyMap<string, string> => {
  const out = new Map<string, string>()
  for (const impl of impls) for (const [name, ds] of functionDefinitions(impl)) {
    const f = Context.getOption(ctx, fnKey(name))
    if (Option.isSome(f)) for (const d of ds) { try { sameFunction(f.value, d) } catch (e) { out.set(name, String((e as Error).message)) } }
  }
  return out
}

// ---------------------------------------------------------------- clients, from a definition

declare const ID: unique symbol
/** Fire and forget, on calls that are one value (not streams). */
// (`All`: the arguments of every member a call may be, as `ArgsAll` reads them)
type Triggers<Sg extends Signature, All = ArgumentsOfSigs<Sg>, R = never> = Streams<Sg> extends true ? {} : {
  /** Deliver now; do not await the result. */
  readonly trigger: (...argument: ArgsAll<Sg["argument"], All>) => Effect.Effect<void, never, R>
  /** Deliver at a time; do not await the result. Answers the timer's reference (ticket 71), which
   *  `Invocation.cancelTimer` takes to drop it before it fires. */
  readonly triggerAt: (at: Date, ...argument: ArgsAll<Sg["argument"], All>) => Effect.Effect<TimerRef, never, R>
}
/** A submitted invocation's receipt: serializable; any process sharing the
 *  provider's store can re-attach with `Invocation.attach`. */
export interface Receipt<Sg extends Signature = Signature> {
  readonly actor: ActorId<Sg["owner"]>
  readonly method: Sg["name"]
  readonly handle: string
  readonly _sig?: Sg
}
type Submit<Sg extends Signature, All = ArgumentsOfSigs<Sg>, R = never> = {
  /** Start the invocation durably and return its receipt instead of awaiting it. */
  readonly submit: (...argument: ArgsAll<Sg["argument"], All>) => Effect.Effect<Receipt<Sg>, never, R>
}
type MethodCall<Sg extends Signature, All = ArgumentsOfSigs<Sg>, R = never> = ((...argument: ArgsAll<Sg["argument"], All>) => Call<Sg, R>) & Triggers<Sg, All, R> & Submit<Sg, All, R>
/** What an actor client's calls need: the provider, and the actor available (hosted here, or reached). */
export type ClientRequirements<D> = ShemProvider | ActorAvailableOf<D>
/** An actor's client (method form, decision 340): a value, one call per method, each with `trigger`, `triggerAt`
 *  and `submit`; every call needs the provider and the actor (`Actor.ClientRequirements<D>`). `Actor.idOf(client)` gives
 *  its id; `Actor.messageClient(D)(client)` its message form. */
export type Client<D extends ActorDefinitionBase<any, any, any>> =
  // (only the methods every member of a union definition has: the one at runtime has no other)
  { readonly [M in MessageOf<D> as M["_tag"] & SharedMethods<D>]: EachMethodCall<SignatureOfMessage<M>, ArgumentsOfSigs<SignatureOfMessage<Extract<MessageOf<D>, { readonly _tag: M["_tag"] }>>>, ClientRequirements<D>> } & { readonly [ID]: ActorId<D["name"], D> }
type SharedMethods<D> = keyof (D extends ActorDefinitionBase<any, any, any> ? D["methods"] : never)
// (a method two members of a union definition share is a union of calls: its argument must fit each)
type EachMethodCall<Sg extends Signature, All, R> = Sg extends unknown ? MethodCall<Sg, All, R> : never
/** The id of the actor a client calls. */
export const idOf = <D extends ActorDefinitionBase<any, any, any>>(client: Client<D>): ActorId<D["name"], D> => (client as unknown as { [k: symbol]: ActorId<D["name"], D> })[idSymbol]!
const idSymbol = Symbol.for("shem/actor-id")

// (by the AST, as Cluster and Http decide: an annotated Schema.Never is another object, and never streams)
const streams = (m: Definition<Signature>) => m.schemas.emits.ast._tag !== "Never" || m.schemas.receives.ast._tag !== "Never"
/** A call's end (JSON) through its definition's Schemas; one that does not decode ends it interrupted, a defect. */
/** A client's call under its key `key`: given by its caller (`keyed`), passed on as given (`routerKeyed`); else the
 *  call's own key only (`implementationKeyed`). */
const keyedFor = <C>(c: C, key: string, keyed: boolean): C => keyed ? routerKeyed(c, key, true) : implementationKeyed(c, key)
const decodeEnd = (d: Definition<Signature>, exit: WireExit, defect: (m: string) => void): WireExit => {
  try { return mapExit(exit, d.schemas, decodeWith) }
  catch (e) { defect(`the end of ${d.name} does not decode: ${e instanceof Error ? e.message : String(e)}`); return { _tag: "Interrupt" } }
}

const prints = new WeakMap<object, string>()
const printOf = (d: ActorDefinitionBase<any, any, any>) => { let p = prints.get(d); if (p === undefined) { p = fingerprint(d as never); prints.set(d, p) } return p }
/** The evidence is for this definition (a cast can claim it for another of the same name): a defect otherwise. */
const sameDefinition = (evidence: ActorDefinitionBase<any, any, any>, d: ActorDefinitionBase<any, any, any>) => {
  if (evidence !== d && printOf(evidence) !== printOf(d)) throw new Error(`the actor ${d.name} available here was built from a different definition`)
}
/**
 * An actor's client, a value (decision 346): each call starts the actor through the provider in its context
 * (`start`: the actor for an argument created if absent, an existing one reached), once per provider, then sends. The id is known
 * now; one that does not decode is a defect of each call.
 */
const clientOf = (d: ActorDefinitionBase<any, any, any>, id: ActorId<string>, idError?: unknown, started?: { readonly provider: object; readonly id: ActorId<string> }) => {
  type Sender = { readonly provider: Provider; readonly id: ActorId<string>; readonly send: (m: unknown) => unknown }
  const senders = new WeakMap<object, Sender>()
  const senderOf = (provider: Provider, at: ActorId<string>): Sender => {
    const sender = { provider, id: at, send: provider.client(d, at) as unknown as (m: unknown) => unknown }
    senders.set(provider, sender)
    return sender
  }
  const sender: Effect.Effect<Sender, never, any> = Effect.gen(function* () {
    if (idError !== undefined) return yield* Effect.die(idError)
    const provider = yield* ShemProvider
    const known = senders.get(provider)
    if (known !== undefined) return known
    sameDefinition((yield* actorKey(d.name)).definition, d) // the evidence: hosted here, or resolved elsewhere
    return senderOf(provider, yield* provider.start(d.name, { id }))
  })
  const client: Record<string | symbol, unknown> = { [idSymbol]: id }
  for (const [tag, m] of Object.entries(d.methods as Record<string, Definition<Signature>>)) {
    const call = (argument?: unknown) => streams(m)
      ? Ch.unwrap(Effect.map(sender, (s) => s.send({ _tag: tag, argument }) as Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>))
      : Effect.flatMap(sender, (s) => s.send({ _tag: tag, argument }) as Effect.Effect<unknown, unknown>)
    const submit = (argument?: unknown) => Effect.flatMap(sender, (s) => Effect.flatMap(Effect.all([callKey, Effect.service(SubmitRetention)]), ([{ key, keyed }, asked]) =>
      Effect.map(s.provider.submit(d, s.id, { _tag: tag, argument }, key, asked === undefined ? undefined : receiptRetentionMillis(asked), keyed), (handle) => ({ actor: s.id, method: tag, handle }))))
    client[tag] = streams(m) ? Object.assign(call, { submit }) : Object.assign(call, {
      submit,
      // fire and forget, with the caller's idempotency key (or a fresh one); a key the caller gave makes it one call per
      // (actor, method, key) within the callee's window, as a call is (ticket 141, decisions 714 and 780)
      trigger: (argument?: unknown) => Effect.flatMap(sender, (s) => Effect.flatMap(callKey, ({ key, keyed }) => s.provider.trigger(d, s.id, { _tag: tag, argument }, undefined, key, keyed))),
      // (answered with the timer's reference, ticket 71: the provider's id, or, from one that gives none, a reference
      // no cancel reaches)
      triggerAt: (at: Date, argument?: unknown) => Effect.andThen(whenOf(`${d.name}.${tag}`, at), Effect.flatMap(sender, (s) => Effect.flatMap(callKey, ({ key, keyed }) =>
        Effect.map(s.provider.trigger(d, s.id, { _tag: tag, argument }, at, key, keyed), (timer) => timerRefOf({ actor: s.id.actor, key: s.id.key, method: tag }, typeof timer === "string" ? timer : freshTimerId())))))
    })
  }
  if (started !== undefined) senderOf(started.provider as Provider, started.id)
  return client
}
/** Create an actor of `d` and return its client. */
const spawn = (d: ActorDefinitionBase<any, any, any>, argument: unknown) =>
  Effect.gen(function* () {
    const provider = yield* ShemProvider
    sameDefinition((yield* actorKey(d.name)).definition, d) // the evidence: hosted here, or resolved elsewhere
    // (a creation's argument encoded with this definition, the caller's, as its calls' arguments are)
    const id = yield* provider.start(d.name, { create: argument, definition: d })
    return clientOf(d, id, undefined, { provider, id })
  })

/** Creating actors of `D`: callable from Effect code (a fresh actor and its
 *  client), and a function definition actors request (`Call.one(...)`). */
// (per member of a union definition: a child awaiting it is then a union of relays, which `call` refuses)
export type Create<D extends ActorDefinitionBase<any, any, any>> = (D extends unknown ? Definition<CreateSig<D["name"], ConstructorOf<D>, D>> : never) & { readonly kind: "function" } & {
  (...argument: ConstructorArgs<D>): Effect.Effect<Client<D>, never, ShemProvider | ActorAvailableOf<D>>
}
/**
 * Create an actor of `d`: `yield* Actor.create(Counter)({ start: 0 })` gives a
 * fresh actor's client. Requires the provider and `Actor.Available<D>`
 * (hosted here, or implemented elsewhere).
 */
export const create = <D extends ActorDefinitionBase<any, any, any>>(d: D): Create<D> => {
  const def = createDefinition(d)
  const f = (argument?: unknown) => spawn(d, argument)
  Object.defineProperty(f, "name", { value: def.name })
  return Object.assign(f, { kind: def.kind, owner: def.owner, description: def.description, schemas: def.schemas }) as never
}

/**
 * The client of the actor of `d` for this constructor argument (get-or-create, Golem's `client.get`), a value:
 * `Actor.client(Counter)({ start: 0 })`. The same argument always reaches the same actor; its first call creates it.
 */
export const client = <D extends ActorDefinitionBase<any, any, any>>(d: D) =>
  (...argument: ConstructorArgs<D>): Client<D> =>
    clientOf(d, idForArgument(d, argument[0]) as ActorId<string>) as never

/**
 * The client of an existing actor, by id (one created earlier, perhaps by another process), a value:
 * `Actor.fromId(Counter)(id)`. Its calls need the provider and `Actor.Available<D>`.
 */
// (none for a definition typed as a union: an id of one member would be called with the other's Schemas)
export const fromId = <D extends ActorDefinitionBase<any, any, any>>(d: D): NotUnion<D, (id: ActorId<D["name"], unknown>) => Client<D>> =>
  ((id: ActorId<D["name"], unknown>) => {
    // an argument key respelled canonically (an id built by hand, or decoded from elsewhere); one that does not
    // decode is a defect of each call
    try { return clientOf(d, canonicalId(d, id as ActorId<string>)) } catch (e) { return clientOf(d, id as ActorId<string>, e) }
  }) as never

/**
 * Re-attach to a submitted invocation by its receipt (from this process or a
 * previous one sharing the store): its elements so far, then the rest and
 * its end, as the call would have been (an Effect, or a Channel).
 */
// (none for a definition typed as a union, as `Actor.fromId`)
export const attachInvocation = <D extends ActorDefinitionBase<any, any, any>>(d: D): NotUnion<D, AttachReceipt<D>> =>
  // the call is D's method of that name (a receipt of another definition's is decoded by D's Schemas)
  (<Sg extends Signature>(receipt: Receipt<Sg>) =>
    Effect.gen(function* () {
      const provider = yield* ShemProvider
      sameDefinition((yield* actorKey(d.name)).definition, d)
      // (a receipt of a method the definition no longer has, one a deploy removed: its call dies with `Unavailable`,
      // as the invocation it names ended, ticket 13)
      // (a submitted invocation: it may have run under the code that had the method)
      if (!Object.hasOwn(d.methods, receipt.method)) return Effect.die(new Unavailable({ kind: "actor", name: d.name, reason: { _tag: "NoSuchMethod", method: receipt.method }, ran: true })) as never
      yield* provider.start(d.name, { id: receipt.actor as ActorId<string> })
      return provider.attach(d, receipt.method, receipt.handle, receipt.actor as ActorId<string>) as AttachedCall<Sg>
    })) as never
// (the receipt read member by member: one of several methods' receipts attaches as a union of their calls, as a
// union of messages gives one, decision 270)
type AttachReceipt<D extends ActorDefinitionBase<any, any, any>> = <R extends Receipt<SignatureOf<D["methods"][keyof D["methods"]]>>>(receipt: R) =>
  // (by the receipt's own `method`, as the runtime attaches it: a receipt rebuilt from its parts carries no signature,
  // decision 271)
  Effect.Effect<R extends unknown ? AttachedCall<SignatureOf<D["methods"][R["method"]]>> : never, never, ShemProvider | ActorAvailableOf<D> | UnionDefinition<D>>
/**
 * Cancel a submitted invocation by its receipt (ticket 70): it is interrupted, as its caller going away would interrupt
 * it, so every attachment still waiting ends interrupted, and every later attach answers interrupted at once; answered
 * once it has ended, with whether this cancel ended it (`cancelled`) and its end, as the cancel route answers it (its
 * values as JSON: `{result}`, `{error}`, `{interrupted: true}`, `{defect}`). An invocation that had already ended keeps
 * its end (`cancelled: false`); a second cancel answers as the first left it; a handle never submitted answers
 * `{cancelled: false, end: {interrupted: true}}`. A provider that cannot cancel is a defect of the call.
 */
// (none for a definition typed as a union, as `Invocation.attach`)
export const cancelInvocation = <D extends ActorDefinitionBase<any, any, any>>(d: D): NotUnion<D, CancelReceipt<D>> =>
  ((receipt: Receipt<Signature>) =>
    Effect.gen(function* () {
      const provider = yield* ShemProvider
      sameDefinition((yield* actorKey(d.name)).definition, d)
      // (a receipt of a method the definition no longer has: `Unavailable`, as its attach dies, ticket 13)
      if (!Object.hasOwn(d.methods, receipt.method)) return yield* Effect.die(new Unavailable({ kind: "actor", name: d.name, reason: { _tag: "NoSuchMethod", method: receipt.method }, ran: true }))
      if (provider.cancel === undefined) return yield* Effect.die(new Error(`the provider (${provider.platform}) cannot cancel a submitted call`))
      yield* provider.start(d.name, { id: receipt.actor as ActorId<string> })
      const c = yield* provider.cancel(d, receipt.method, receipt.handle, receipt.actor as ActorId<string>)
      if (isUnsupported(c)) return yield* Effect.die(new Error(c.error))
      return c
    })) as never
type CancelReceipt<D extends ActorDefinitionBase<any, any, any>> = (receipt: Receipt<SignatureOf<D["methods"][keyof D["methods"]]>>) =>
  Effect.Effect<Cancelled, never, ShemProvider | ActorAvailableOf<D> | UnionDefinition<D>>
/** The Schema of receipts of method `m`, so they can be stored and passed,
 *  and decoded back to typed receipts. */
export const receiptSchema = <Sg extends Signature>(m: Definition<Sg>): Schema.Codec<Receipt<Sg>, { readonly actor: { readonly actor: Sg["owner"]; readonly key: string }; readonly method: Sg["name"]; readonly handle: string }> =>
  // the owner and method are literals: a receipt of another method does not decode
  Schema.Struct({ actor: Schema.Struct({ actor: Schema.Literal(m.owner), key: Schema.String }), method: Schema.Literal(m.name), handle: Schema.String }) as never

/** A caller sends no end of input (spec §4.3): when what the caller pipes in
 *  ends, the callee simply hears nothing more, on every provider alike. */
const noEndOfInput = <O, E, D>(c: Channel.Channel<O, E, D, unknown, unknown, unknown>): Channel.Channel<O, E, D, unknown, unknown, unknown> =>
  Ch.fromTransform((upstream: Pull.Pull<unknown, unknown, unknown>, scope) =>
    Ch.toTransform(c)(Pull.catchDone(upstream, () => Effect.never) as never, scope)) as never
/**
 * Intercept a function: `around(argument, next, call)` runs in place of
 * each call to the implementation. It may run `next` (the call, as it was
 * made), `call(argument)` (the implementation, with an argument it chose:
 * redacted, rewritten), change what either answers, or answer without
 * them (Flue's interceptors; logging, caching, redaction, approval).
 * Neither runs the implementation until it is run. It wraps the
 * implementation's Layer, keeping whatever else that Layer provides, so it
 * composes with any implementation, a model's steps included:
 *
 *     const logged = Fn.intercept(Price, (argument, next) =>
 *       Effect.tap(next, (n) => Effect.log(argument.item, n)))(price)
 */
export const intercept = <Sg extends Signature>(f: Fn<Sg>,
  // (`call` leaves out an argument that takes nothing, void or undefined, as every client form does, `ArgsOf`)
  around: (argument: Sg["argument"], next: Call<Sg>, call: (...argument: ArgsOf<Sg["argument"]>) => Call<Sg>) => Call<Sg>) =>
  <A, E, R>(implementation: Layer.Layer<A | ProvidedFn<Sg>, E, R>): Layer.Layer<A | ProvidedFn<Sg>, E, R> =>
    // (less the idempotency key, as `implement` keeps its context: one present when the Layer was built is no call's)
    Layer.effectContext(Effect.map(Effect.map(Effect.context<A | ProvidedFn<Sg>>(), Context.omit(IdempotencyKey, KeyGiven)), (ctx) => {
      const key = fnKey(f.name)
      const svc = Context.get(ctx as Context.Context<never>, key as never) as FunctionService
      // the implementation, run only when what `around` answers is run
      const lazily = (argument: unknown): Call<Sg> => (streams(f as Definition<Signature>)
        ? Ch.unwrap(Effect.sync(() => svc.call(argument) as Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>))
        : Effect.suspend(() => svc.call(argument) as Effect.Effect<unknown, unknown>)) as never
      // (told to the provider, as `implement`'s is, after it: a kept call of it runs intercepted after a restart)
      return Context.add(ctx, key, offered(ctx as Context.Context<never>, { definition: svc.definition, call: (argument: unknown) => around(argument as Sg["argument"], lazily(argument), lazily as never) as never }))
    })).pipe(Layer.provide(implementation)) as never
/** What a client knows of what it calls: its Schemas and description, enough to describe it to a model as a
 *  tool (decision 340). */
export interface ClientSignature { readonly schemas: Schemas; readonly description?: string | undefined }
/** A function's client (decision 340): a value, callable (an Effect, or a Channel if it streams), with `trigger` and
 *  `triggerAt`, and its Schemas. Its calls need `R`: for `Fn.client(F)`, `F` available. */
// (per signature: a function typed `Fn<A | B>` is a union of clients, so its argument must fit each)
export type FnClient<Sg extends Signature, R = FnAvailableOf<Sg>, All = ArgumentsOfSigs<Sg>> = Sg extends unknown ? ((...argument: ArgsAll<Sg["argument"], All>) => Call<Sg, R>) & Triggers<Sg, All, R> & ClientSignature & ClientTypes<Sg, R> : never
/** A client's signature and requirements, as types (declared only): what composition reads. */
export interface ClientTypes<Sg, R> { readonly "~signature"?: Sg; readonly "~requirements"?: () => R }
/** Any client, of any signature, needing anything. */
export type AnyClient = ((...argument: never) => unknown) & ClientSignature
/** The Schemas of a function that answers one value. */
export const oneValueSchemas = (s: { readonly argument: Schema.Top; readonly result: Schema.Top; readonly error: Schema.Top }): Schemas =>
  ({ argument: s.argument, result: s.result, error: s.error, emits: Schema.Never, receives: Schema.Never }) as never
/**
 * Wait until the wall clock (`Date.now()`) reaches `at`: never before. (`Effect.sleep` counts on the timers'
 * own clock, which may end a wait a millisecond before `Date.now()` reaches the time it was for, and a fractional
 * time is reached only at the next whole millisecond: so the wait is made again for what is left, the properties
 * found, timers.ts (c).)
 */
export const sleepUntil = (at: number): Effect.Effect<void> =>
  Effect.suspend(() => { const left = at - Date.now(); return left > 0 ? Effect.andThen(Effect.sleep(left), sleepUntil(at)) : Effect.void })
/**
 * A client of calls that answer one value (decision 340): `call` with its Schemas and description, and `trigger` and
 * `triggerAt`, which run a call detached in this process (not durably), with the caller's idempotency key (or a fresh
 * one, fixed now) and context; a failure is logged, not dropped.
 */
export const oneValueClient = (what: string, call: (argument?: unknown) => Effect.Effect<unknown, unknown, any>, schemas: Schemas, description?: string): unknown => {
  const fire = (argument: unknown, at?: Date) => Effect.flatMap(Effect.context<never>(), (ctx) => Effect.flatMap(Effect.service(IdempotencyKey), (k) => Effect.sync(() => {
    const c = Effect.provideService(call(argument), IdempotencyKey, k ?? fresh())
    const logged = Effect.ignore(Effect.tapCause(c, (cause) => Effect.logWarning(`a triggered call of ${what} failed`, cause)))
    if (at === undefined) { Effect.runFork(Effect.provide(logged, ctx) as Effect.Effect<void>); return undefined }
    // (at a time: a timer of this process, cancellable here until it fires, ticket 71; it leaves the list as it fires,
    // in the step that starts the call, so a cancel either drops it or finds it gone)
    const timer = freshTimerId()
    const fiber = Effect.runFork(Effect.provide(Effect.andThen(sleepUntil(at.getTime()), Effect.suspend(() => { inProcessTimers.delete(timer); return logged })), ctx) as Effect.Effect<void>)
    inProcessTimers.set(timer, () => { Effect.runFork(Fiber.interrupt(fiber)) })
    return timer
  })))
  return Object.assign(call, { schemas, description, trigger: (a?: unknown) => Effect.asVoid(fire(a)),
    triggerAt: (at: Date, a?: unknown) => Effect.andThen(whenOf(what, at), Effect.map(fire(a, at), (timer): TimerRef => ({ function: what, timer: timer! }))) })
}
/** The timers of calls triggered at a time in this process (a client no provider keeps them for: a composite's, an
 *  intercepted one's): each one's cancel, while it has not fired (ticket 71). */
const inProcessTimers = new Map<string, () => void>()
/**
 * Drop a timed trigger before it fires (ticket 71), by the reference `triggerAt` answered: `{cancelled: true}` when it
 * was pending (the call then never runs, after a restart too), `{cancelled: false}` when it is not (it fired, was
 * cancelled before, or never existed; `fired`, its time, where the provider keeps it). A timer of this process (a
 * composite's or an intercepted client's `triggerAt`) is dropped here; every other by the provider that keeps it
 * (`Http.provider` sends the route). A provider that cannot cancel is a defect of the call.
 */
export const cancelTimer = (ref: TimerRef): Effect.Effect<TimerCancelled> => Effect.gen(function* () {
  const here = inProcessTimers.get(ref.timer)
  if (here !== undefined) { inProcessTimers.delete(ref.timer); here(); return TIMER_CANCELLED }
  const provider = yield* Effect.serviceOption(ShemProvider)
  // (no provider here, and no timer of this process: none was kept here, or it has fired)
  if (Option.isNone(provider)) return TIMER_NOT_PENDING
  const cancel = provider.value.cancelTimer
  if (cancel === undefined) return yield* Effect.die(new Error(`the provider (${provider.value.platform}) cannot cancel a timed trigger`))
  const c = yield* cancel(timerTargetOf(ref), ref.timer)
  if (isUnsupported(c)) return yield* Effect.die(new Error(c.error))
  return c
})
/** The time a call is triggered at: a Date that is a time, or a defect (an Invalid Date ran the call at once, adversarial
 *  pass 102). */
const whenOf = (what: string, at: unknown): Effect.Effect<void> =>
  at instanceof Date && !Number.isNaN(at.getTime()) ? Effect.void : Effect.die(new Error(`${what}.triggerAt: ${at instanceof Date ? "an Invalid Date" : String(at)} is not a time`))
/** The client of function `f`, a value: `const price = Fn.client(Price)`. Its calls require `Fn.Available<F>`. Its
 *  `triggerAt` is kept by a provider that keeps durable work (memory and SQLite), else run in this process. */
// (and a choice of definitions, `c ? F : G`: an invariant `Fn<Sg>` infers `Sg` from its first member alone, so the
// second signature was refused; it reads the definition's own type, as `Call.handled` does, adversarial pass 108)
export const fnClient: {
  <Sg extends Signature>(f: Fn<Sg>): FnClient<Sg>
  <D extends Fn<any>>(f: D): FnClient<SignatureOf<D>>
} = <Sg extends Signature>(f: Fn<Sg>): FnClient<Sg> => {
  // the implementation, found when a call runs, and checked to be of this definition
  const service = Effect.map(fnKey(f.name), (svc) => { sameFunction(svc, f as Definition<Signature>); return svc })
  // the argument is checked against the definition when the call runs, local or
  // remote alike: one that does not conform (say, 1.5 for an Int) is a defect
  // and what it answers is checked against the definition too, local or remote alike: a result, error or element
  // that does not conform is a defect, as an actor's request and Http.handler (which encode it) make it
  // (adversarial pass 102: a local implementation's 1.5 for an Int arrived as a success)
  const sc = f.schemas
  const conform = (s: Schema.Top, v: unknown) => Effect.sync(() => { Schema.asserts(s as never, v); return v })
  const start = (svc: FunctionService, argument: unknown) => {
    Schema.asserts(sc.argument as never, argument)
    const c = svc.call(argument)
    return Effect.isEffect(c)
      ? Effect.flatMap(Effect.catchCause(c as Effect.Effect<unknown, unknown>, (cause) => {
          const e = Cause.findErrorOption(cause)
          return e._tag === "Some" ? Effect.flatMap(conform(sc.error, e.value), Effect.fail) : Effect.failCause(cause)
        }), (v) => conform(sc.result, v))
      : (c as Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>).pipe(
          Ch.mapEffect((v: unknown) => conform(sc.emits, v)),
          Ch.catchCause((cause: Cause.Cause<unknown>) => {
            const e = Cause.findErrorOption(cause)
            return e._tag === "Some" ? Ch.fromEffect(Effect.flatMap(conform(sc.error, e.value), Effect.fail)) : Ch.failCause(cause)
          }),
          Ch.mapDone((v: unknown) => { Schema.asserts(sc.result as never, v); return v }))
  }
  // the caller's key, or a fresh one, is the invocation's key; one its caller gave is passed on as given, so the call
  // is one per key in its function's table (decision 815: `throughTable`, or the endpoint `Http.provider` calls), and
  // an implementation run here runs under it as its own key only
  const call = (argument?: unknown) => streams(f as Definition<Signature>)
    ? Ch.unwrap(Effect.flatMap(service, (svc) => Effect.flatMap(callKey, ({ key: k, keyed }) => Effect.sync(() => noEndOfInput(keyedFor(start(svc, argument) as Channel.Channel<unknown, unknown, unknown, unknown, unknown, unknown>, k ?? fresh(), keyed))))))
    : Effect.flatMap(service, (svc) => Effect.flatMap(callKey, ({ key: k, keyed }) => Effect.suspend(() => keyedFor(start(svc, argument) as Effect.Effect<unknown, unknown>, k ?? fresh(), keyed))))
  const description = (f as { description?: string }).description
  if (streams(f as Definition<Signature>)) return Object.assign(call, { schemas: sc, description }) as never
  const client = oneValueClient(String(f.name), call as never, sc, description) as { triggerAt: (at: Date, argument?: unknown) => Effect.Effect<TimerRef, never, unknown> }
  const inProcess = client.triggerAt
  // `triggerAt` kept by the provider where it keeps durable work (memory and SQLite: a timer in its store, until the call
  // has ended), so a restart before its time runs it after (ticket 1: it ran in the caller's process, and a restart lost
  // it); the argument encoded now, with the caller's key (or a fresh one, fixed now); elsewhere, run in this process
  client.triggerAt = (at, argument) => Effect.andThen(whenOf(String(f.name), at), Effect.flatMap(Effect.serviceOption(ShemProvider), (p) => {
    const keep = Option.isSome(p) ? p.value.triggerFunction : undefined
    if (keep === undefined) return inProcess(at, argument)
    // (answered with the timer's reference, ticket 71: the provider's id, or, from one that gives none, a reference no
    // cancel reaches)
    // (a key its caller gave makes the call one per key in its function's table, decision 815)
    return Effect.flatMap(service, (svc) => Effect.flatMap(callKey, ({ key: k, keyed }) =>
      Effect.map(Effect.suspend(() => keep(svc, toJson(sc.argument, argument), at, k ?? fresh(), keyed)), (timer) => timerRefOf({ fn: String(f.name) }, typeof timer === "string" ? timer : freshTimerId()))))
  }))
  return client as never
}
