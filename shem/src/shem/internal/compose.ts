/**
 * Composition operators for functions (decisions 329 and 331): each takes
 * definitions and gives a new definition, whose implementation needs only
 * that its parts are available, so a composite composes what is local and
 * what is remote alike, as `Layer.provide` does. Dual, as Effect's operators
 * are:
 *
 *     const Quote = Fn.andThen(Parse, Price)        // or pipe(Parse, Fn.andThen(Price))
 *     const quote = Fn.implement(Quote)()           // a Layer needing Parse and Price
 *
 *     andThen     :: Fn i m e -> Fn m o e' -> Fn i o (e | e')        (Effect.andThen)
 *     orElse      :: Fn i o e -> Fn i o e' -> Fn i o e'              (Option.orElse)
 *     race        :: Fn i o e -> Fn i o e' -> Fn i o (e | e')        (Effect.race)
 *     zip         :: Fn i a e -> Fn i b e' -> Fn i [a, b] (e | e')   (Effect.zip)
 *     map         :: Fn i a e -> Schema b -> (a -> b) -> Fn i b e    (Effect.map)
 *     mapInput    :: Fn a o e -> Schema i -> (i -> a) -> Fn i o e    (Sink.mapInput)
 *     taggedUnion :: { k: Fn a o e } -> Fn { _tag: k, argument: a } o e   (Schema.TaggedUnion)
 *     cases       :: the inverse of taggedUnion
 *
 * All take functions that answer one value (no `yields`, no `receives`).
 */
import { Cause, Effect, Option, Schema } from "effect"
import type { Layer } from "effect"
import { dual } from "effect/Function"
import type { Definition, Fn, Sig, Signature, SignatureOf } from "./function.js"
import { define, isDefinition } from "./function.js"
import type { ProvidedFn } from "./launch.js"
import { attach, fnClient, implement } from "./launch.js"
import type { ActorAvailableOf } from "./launch.js"
import type { ActorDefinitionBase, ActorId } from "./actor.js"
import { idSchema } from "./actor.js"
import type { NotUnion } from "./forms.js"
import type { ShemProvider } from "./launch.js"
import type { ActorUnion, UnionAvailable, UnionIds, UnionMethods, UnionParts } from "./union.js"
import { attachUnion, isUnion, unionIdSchema } from "./union.js"

/** A function that answers one value: it streams nothing either way. */
export type OneValue = Signature & { readonly yields: never; readonly receives: never }

type Recipe =
  | { readonly op: "andThen" | "orElse" | "race" | "zip"; readonly first: Fn<any>; readonly second: Fn<any> }
  | { readonly op: "map" | "mapInput"; readonly first: Fn<any>; readonly f: (a: unknown) => unknown }
  | { readonly op: "taggedUnion"; readonly cases: Readonly<Record<string, Fn<any>>> }
  | { readonly op: "method"; readonly definition: ActorDefinitionBase<any, any, any> | ActorUnion<string, UnionParts>; readonly method: string }
/** A composite's definition: a function whose parts are the signatures `Parts`, and which needs `R` besides
 *  (an actor's method as a function needs the actor: `ShemProvider` and its `Actor.Available`). */
export type Composite<Sg extends Signature, Parts extends Signature, R = never> = Fn<Sg> & { readonly "~recipe": Recipe; readonly "~parts"?: Parts; readonly "~needs"?: () => R }
/** The evidence that every part of a composite is available. */
export type PartsAvailable<P extends Signature> = P extends unknown ? ProvidedFn<P> : never
/** Options: the composite's name (by default, from the operator and its parts' names). */
// (`kind` and `schemas` are never: a definition, which has both, is not taken for the options, so a second part that
// does not fit is refused rather than read as `Fn.andThen(second, options)`)
export interface CompositeOptions<N extends string> { readonly name?: N; readonly kind?: never; readonly schemas?: never }
/** Options with a name required: for composites whose behavior their parts' names do not determine (a pure function
 *  has no name), so a derived name could give two different functions one name. */
export interface NamedOptions<N extends string> { readonly name: N; readonly kind?: never; readonly schemas?: never }

export const isComposite = (f: unknown): f is Composite<Signature, Signature> =>
  isDefinition(f) && "~recipe" in (f as object)

const never = (s: Schema.Top) => s.ast._tag === "Never"
/** An error Schema covering both parts' (a part that cannot fail adds nothing). */
const errorOf = (...es: ReadonlyArray<Schema.Top>): Schema.Top => {
  const can = es.filter((e) => !never(e))
  return can.length === 0 ? Schema.Never : can.length === 1 ? can[0]! : Schema.Union(can)
}
const refuseStreams = (op: string, f: Definition<Signature>, where = `Fn.${op}`) => {
  if (!isDefinition(f) || (f as { kind?: string }).kind !== "function") throw new Error(`Fn.${op}: ${String((f as { name?: unknown })?.name)} is not a function's definition`.replace(`Fn.${op}`, where))
  if (!never(f.schemas.yields) || !never(f.schemas.receives))
    throw new Error(`${where}: ${String(f.name)} streams; ${op} takes functions that answer one value`)
}
const named = (op: string, options: NamedOptions<string> | undefined): string => {
  if (typeof options?.name !== "string") throw new Error(`Fn.${op}: give the composite a { name }: its parts' names do not determine what it does`)
  return options.name
}
const make = (recipe: Recipe, name: string, spec: { argument: Schema.Top; result: Schema.Top; error: Schema.Top }, description: string): unknown => {
  const def = define(name, { ...spec, description } as never) as object
  return Object.assign(def, { "~recipe": recipe })
}
const binary = (op: "andThen" | "orElse" | "race" | "zip", first: Fn<any>, second: Fn<any>, result: Schema.Top, error: Schema.Top, name?: string): unknown => {
  refuseStreams(op, first); refuseStreams(op, second)
  return make({ op, first, second }, name ?? `${op}(${first.name},${second.name})`,
    { argument: first.schemas.argument, result, error }, `${op}(${first.name}, ${second.name})`)
}

/** A composite's name: the one given, or the operator applied to its parts' names, as `binary` builds it. */
type NameOf<Op extends string, F extends Signature, G extends Signature, N extends string> =
  [N] extends [never] ? `${Op}(${F["name"]},${G["name"]})` : N
type Fits<F extends Signature, G extends Signature> = [F["result"]] extends [G["argument"]] ? unknown
  : { readonly "the first's result does not fit the second's argument": [F["result"], G["argument"]] }
type SameArgument<F extends Signature, G extends Signature> = [F["argument"]] extends [G["argument"]] ? unknown
  : { readonly "the arguments differ": [F["argument"], G["argument"]] }
type Same<F extends Signature, G extends Signature> = [F["argument"]] extends [G["argument"]]
  ? [F["result"]] extends [G["result"]] ? unknown : { readonly "the results differ": [F["result"], G["result"]] }
  : { readonly "the arguments differ": [F["argument"], G["argument"]] }
type Answers<S extends Signature> = [S["yields"], S["receives"]] extends [never, never] ? unknown
  : { readonly "a part streams; composition takes functions that answer one value": S["name"] }

type BinaryOp = "andThen" | "orElse" | "race" | "zip"
/** What each operator asks of its parts. */
type Rule<Op extends BinaryOp, F extends Signature, G extends Signature> =
  Op extends "andThen" ? Fits<F, G> : Op extends "zip" ? SameArgument<F, G> : Same<F, G>
/** What each operator builds. */
type Built<Op extends BinaryOp, F extends Signature, G extends Signature, N extends string> = Composite<Sig<NameOf<Op, F, G, N>, "",
  F["argument"],
  Op extends "zip" ? readonly [F["result"], G["result"]] : G["result"],
  Op extends "orElse" ? G["error"] : F["error"] | G["error"],
  never, never>, F | G>
type SigOf<D> = D extends Fn<infer S> ? S : never
type NameIn<O> = O extends { readonly name: infer N extends string } ? N : never
// (one signature over a tuple of parts, not overloads: an overloaded call given inline as another's part was resolved
// against the outer call's parameters before their types were known, so `Fn.zip(Fn.zip(a, b), c)` did not infer)
type Parts = readonly [Fn<any>, Fn<any>, CompositeOptions<string>?] | readonly [Fn<any>, CompositeOptions<string>?]
type CheckParts<Op extends BinaryOp, A> = A extends readonly [infer F, infer G extends Fn<any>, ...unknown[]]
  ? readonly [Answers<SigOf<F>>, Answers<SigOf<G>> & Rule<Op, SigOf<F>, SigOf<G>>, ...unknown[]]
  : A extends readonly [infer G, ...unknown[]] ? readonly [Answers<SigOf<G>>, ...unknown[]] : unknown
type BinaryOut<Op extends BinaryOp, A> = A extends readonly [infer F, infer G extends Fn<any>, ...infer Rest]
  ? Built<Op, SigOf<F>, SigOf<G>, NameIn<Rest[0]>>
  : A extends readonly [infer G, ...infer Rest]
    ? <F extends Signature>(first: Fn<F> & NoInfer<Answers<F> & Rule<Op, F, SigOf<G>>>) => Built<Op, F, SigOf<G>, NameIn<Rest[0]>>
    : never
/** A binary operator: `op(first, second, options?)`, or `op(second, options?)` to pipe `first` into. */
export type Binary<Op extends BinaryOp> = <const A extends Parts>(...parts: A & NoInfer<CheckParts<Op, A>>) => BinaryOut<Op, A>
const binaryOp = (op: BinaryOp, schemas: (first: Fn<any>, second: Fn<any>) => { result: Schema.Top; error: Schema.Top }) =>
  dual((args) => isDefinition(args[1]), (first: Fn<any>, second: Fn<any>, options?: CompositeOptions<string>) => {
    const { result, error } = schemas(first, second)
    return binary(op, first, second, result, error, options?.name)
  })

/** Run `first`, then `second` on its result. Fails with either's error; interrupted if either is. */
export const andThen: Binary<"andThen"> = binaryOp("andThen", (f, g) =>
  ({ result: g.schemas.result, error: errorOf(f.schemas.error, g.schemas.error) })) as never
/** Run `first`; if it fails with its error, run `second` on the same argument. An interruption is not a failure:
 *  it is not caught. */
export const orElse: Binary<"orElse"> = binaryOp("orElse", (_f, g) =>
  ({ result: g.schemas.result, error: g.schemas.error })) as never
/** Run both on the argument at once: the first to succeed answers, and the other is interrupted. If both fail, the
 *  one that fails last decides the error (the race is lost when it does); if neither succeeds and neither fails
 *  (both interrupted), the composite is interrupted. */
export const race: Binary<"race"> = binaryOp("race", (f, g) =>
  ({ result: g.schemas.result, error: errorOf(f.schemas.error, g.schemas.error) })) as never
/** Run both on the argument at once; the result is both results, `[a, b]`. The first failure (or interruption) ends
 *  the composite and interrupts the other. */
export const zip: Binary<"zip"> = binaryOp("zip", (f, g) =>
  ({ result: Schema.Tuple([f.schemas.result, g.schemas.result]), error: errorOf(f.schemas.error, g.schemas.error) })) as never

type MapOf<F extends Signature, B, N extends string> =
  Composite<Sig<N, "", F["argument"], B, F["error"], never, never>, F>
/** Run `first`, then a pure `f` on its result, which `schema` describes. The composite is implemented where it is
 *  defined (its `f` is code, not a name a provider can find), and needs a `name`. */
export const map: {
  <F extends OneValue, S extends Schema.Top, const N extends string>(first: Fn<F>, schema: S, f: (a: F["result"]) => S["Type"], options: NamedOptions<N>): MapOf<F, S["Type"], N>
  <F extends OneValue, S extends Schema.Top, const N extends string>(schema: S, f: (a: F["result"]) => S["Type"], options: NamedOptions<N>):
    (first: Fn<F>) => MapOf<F, S["Type"], N>
} = dual((args) => isDefinition(args[0]), (first: Fn<any>, schema: Schema.Top, f: (a: unknown) => unknown, options: NamedOptions<string>) => {
  refuseStreams("map", first)
  return make({ op: "map", first, f }, named("map", options),
    { argument: first.schemas.argument, result: schema, error: first.schemas.error }, `map(${first.name})`)
}) as never

type MapInputOf<F extends Signature, A, N extends string> =
  Composite<Sig<N, "", A, F["result"], F["error"], never, never>, F>
/** Run a pure `f` on the argument, which `schema` describes, then `first` on what it gives. Implemented where it is
 *  defined, and needs a `name`, as `map`. */
export const mapInput: {
  <F extends OneValue, S extends Schema.Top, const N extends string>(first: Fn<F>, schema: S, f: (a: S["Type"]) => F["argument"], options: NamedOptions<N>): MapInputOf<F, S["Type"], N>
  <F extends OneValue, S extends Schema.Top, const N extends string>(schema: S, f: (a: S["Type"]) => F["argument"], options: NamedOptions<N>):
    (first: Fn<F>) => MapInputOf<F, S["Type"], N>
} = dual((args) => isDefinition(args[0]), (first: Fn<any>, schema: Schema.Top, f: (a: unknown) => unknown, options: NamedOptions<string>) => {
  refuseStreams("mapInput", first)
  return make({ op: "mapInput", first, f }, named("mapInput", options),
    { argument: schema, result: first.schemas.result, error: first.schemas.error }, `mapInput(${first.name})`)
}) as never

type Cases = Readonly<Record<string, Fn<any>>>
type SigsOf<R extends Cases> = { [K in keyof R]: SignatureOf<R[K]> }[keyof R]
/** The argument of a tagged union: one case's tag and that case's argument. */
export type TaggedArgument<R extends Cases> = { [K in keyof R & string]: { readonly _tag: K; readonly argument: SignatureOf<R[K]>["argument"] } }[keyof R & string]
type TaggedUnionOf<R extends Cases, N extends string> =
  Composite<Sig<N, "", TaggedArgument<R>, SigsOf<R>["result"], SigsOf<R>["error"], never, never>, SigsOf<R> & Signature> & { readonly "~cases"?: R }
/** One function offering a choice of functions: its argument names a case (`_tag`) and carries that case's argument,
 *  and the case answers. A model given it as a tool picks the case. Needs a `name`. `Fn.cases` gives the parts back. */
export const taggedUnion = <const R extends Cases, const N extends string>(cases: R & { readonly [K in keyof R]: Fn<OneValue> }, options: NamedOptions<N>): TaggedUnionOf<R, N> => {
  const keys = Object.keys(cases)
  if (keys.length === 0) throw new Error("Fn.taggedUnion: give at least one case")
  for (const k of keys) refuseStreams("taggedUnion", cases[k]!)
  const parts = keys.map((k) => cases[k]!)
  return make({ op: "taggedUnion", cases: { ...cases } }, named("taggedUnion", options), {
    argument: Schema.Union(keys.map((k) => Schema.Struct({ _tag: Schema.Literal(k), argument: cases[k]!.schemas.argument }))),
    result: parts.length === 1 ? parts[0]!.schemas.result : Schema.Union(parts.map((p) => p.schemas.result)),
    error: errorOf(...parts.map((p) => p.schemas.error))
  }, `taggedUnion(${keys.join(", ")})`) as never
}
/** The cases of a tagged union, as given. */
export const cases = <R extends Cases, N extends string>(u: TaggedUnionOf<R, N>): R => {
  const recipe = (u as Composite<Signature, Signature>)["~recipe"]
  if (recipe?.op !== "taggedUnion") throw new Error(`Fn.cases: ${String(u.name)} is not a tagged union`)
  return recipe.cases as R
}

type CallOne = (a: unknown) => Effect.Effect<unknown, unknown>
const clientOf = (f: Fn<any>) => Effect.map(fnClient(f), (c) => c as unknown as CallOne)
/** Both on the argument at once; the first success answers; if both fail, the last failure's error. */
const raceBoth = (f: Effect.Effect<unknown, unknown>, g: Effect.Effect<unknown, unknown>) => Effect.suspend(() => {
  let last: Option.Option<unknown> = Option.none()
  const note = (e: Effect.Effect<unknown, unknown>) => Effect.tapError(e, (error) => Effect.sync(() => { last = Option.some(error) }))
  return Effect.catchCause(Effect.race(note(f), note(g)), (cause) =>
    Option.isSome(last) && !Cause.hasDies(cause) ? Effect.fail(last.value) : Effect.failCause(cause))
})

/** A composite's implementation as a run: each call calls its parts through their clients. */
export const compositeRun = (c: Composite<Signature, Signature>) => {
  const recipe = c["~recipe"]
  return (argument: unknown): Effect.Effect<unknown, unknown, any> => Effect.gen(function* () {
    switch (recipe.op) {
      case "andThen": {
        const f = yield* clientOf(recipe.first), g = yield* clientOf(recipe.second)
        return yield* g(yield* f(argument))
      }
      case "orElse": {
        const f = yield* clientOf(recipe.first), g = yield* clientOf(recipe.second)
        return yield* Effect.catch(f(argument), () => g(argument))
      }
      case "race": {
        const f = yield* clientOf(recipe.first), g = yield* clientOf(recipe.second)
        return yield* raceBoth(f(argument), g(argument))
      }
      case "zip": {
        const f = yield* clientOf(recipe.first), g = yield* clientOf(recipe.second)
        return yield* Effect.zip(f(argument), g(argument), { concurrent: true })
      }
      case "map": return recipe.f(yield* (yield* clientOf(recipe.first))(argument))
      case "mapInput": return yield* (yield* clientOf(recipe.first))(recipe.f(argument))
      case "taggedUnion": {
        const { _tag, argument: inner } = argument as { readonly _tag: string; readonly argument: unknown }
        return yield* (yield* clientOf(recipe.cases[_tag]!))(inner)
      }
      case "method": {
        const { to, argument: inner } = argument as { readonly to: ActorId<string>; readonly argument: unknown }
        const client = yield* ((isUnion(recipe.definition) ? attachUnion(recipe.definition) : attach(recipe.definition)) as unknown as (id: ActorId<string>) => Effect.Effect<Record<string, (a: unknown) => Effect.Effect<unknown, unknown>>>)(to)
        return yield* client[recipe.method]!(inner)
      }
    }
  })
}

// ---- Actors' methods as functions (decision 337).

type MethodSig<D extends ActorDefinitionBase<any, any, any>, K extends keyof D["methods"]> = SignatureOf<D["methods"][K]>
/** The argument of a method seen as a function: the actor it goes `to`, and the method's argument. */
export interface MethodArgument<To, A> { readonly to: To; readonly argument: A }
/** A method's signature as a function's: named `actor.method`, its argument carrying the actor. */
export type MethodFn<D extends ActorDefinitionBase<any, any, any>, K extends keyof D["methods"] & string> =
  MethodSig<D, K> extends infer M extends Signature
    ? Composite<Sig<`${D["name"]}.${K}`, "", MethodArgument<ActorId<D["name"], D>, M["argument"]>, M["result"], M["error"], never, never>, never, ShemProvider | ActorAvailableOf<D>>
    : never
/** The methods of `D` that answer one value. */
type OneValueMethods<D extends ActorDefinitionBase<any, any, any>> =
  { [K in keyof D["methods"] & string]: [MethodSig<D, K>["yields"], MethodSig<D, K>["receives"]] extends [never, never] ? K : never }[keyof D["methods"] & string]

const refuseMethod = (where: string, d: ActorDefinitionBase<any, any, any> | ActorUnion<string, UnionParts>, method: string): Definition<Signature> => {
  if ((d as { kind?: string })?.kind !== "actor" && !isUnion(d)) throw new Error(`${where}: ${String((d as { name?: unknown })?.name)} is not an actor's definition`)
  const m = Object.hasOwn(d.methods, method) ? (d.methods as Record<string, Definition<Signature>>)[method] : undefined
  if (m === undefined) throw new Error(`${where}: ${d.name} has no method ${String(method)}`)
  if (!never(m.schemas.yields) || !never(m.schemas.receives)) throw new Error(`${where}: ${d.name}.${method} streams; a function answers one value`)
  return m
}
/** A union's method as a function: its argument carries the record of the parts' ids. */
export type UnionMethodFn<N extends string, R extends UnionParts, K extends keyof UnionMethods<R> & string> =
  SignatureOf<UnionMethods<R>[K]> extends infer M extends Signature
    ? Composite<Sig<`${N}.${K}`, "", MethodArgument<UnionIds<R>, M["argument"]>, M["result"], M["error"], never, never>, never, ShemProvider | UnionAvailable<R>>
    : never
type OneValueUnionMethods<R extends UnionParts> =
  { [K in keyof UnionMethods<R> & string]: [SignatureOf<UnionMethods<R>[K]>["yields"], SignatureOf<UnionMethods<R>[K]>["receives"]] extends [never, never] ? K : never }[keyof UnionMethods<R> & string]

/**
 * An actor's method as a function: `Actor.fn(Desk, "quote")` is the function
 * `desk.quote`, whose argument is `{ to, argument }` (the actor's id, and the
 * method's argument), and whose result and error are the method's. A
 * composite, so `Fn.implement(F)()` derives it, needing `ShemProvider` and the
 * actor; every `Fn` operator then composes actors' methods with functions:
 *
 *     const quoteAt = Fn.mapInput(Actor.fn(Desk, "quote"), Schema.String,
 *       (text) => ({ to: deskId, argument: text }), { name: "quote-at-desk" })
 *
 * Law: `Fn.client(Actor.fn(D, "m"))({ to, argument })` behaves as
 * `Actor.attach(D)(to).m(argument)`. A streaming method is refused.
 */
export const methodFn: {
  <N extends string, R extends UnionParts, const K extends OneValueUnionMethods<R>>(u: ActorUnion<N, R>, method: K): UnionMethodFn<N, R, K>
  <D extends ActorDefinitionBase<any, any, any>, const K extends OneValueMethods<D>>(d: D, method: K): NotUnion<D, MethodFn<D, K>>
} = (d: ActorDefinitionBase<any, any, any> | ActorUnion<string, UnionParts>, method: string): never => {
  const m = refuseMethod("Actor.fn", d, method)
  return make({ op: "method", definition: d, method }, `${d.name}.${method}`,
    { argument: Schema.Struct({ to: isUnion(d) ? unionIdSchema(d) : idSchema(d), argument: m.schemas.argument }), result: m.schemas.result, error: m.schemas.error },
    `${d.name}.${method}, as a function`) as never
}

/** Whether method `M` may serve function `F`: `F`'s argument is one `M` takes (arguments contravariant), and `M`'s
 *  result and error are ones `F` may answer (covariant). */
type Serves<F extends Signature, M extends Signature> =
  [F["argument"]] extends [M["argument"]] ? ([M["result"]] extends [F["result"]] ? ([M["error"]] extends [F["error"]] ? unknown
    : { readonly "the method's error is not the function's": [M["error"], F["error"]] })
    : { readonly "the method's result is not the function's": [M["result"], F["result"]] })
    : { readonly "the function's argument is not the method's": [F["argument"], M["argument"]] }
/** The actor a call goes to: one id, or one chosen from the call's argument (as for sharding). */
export type Route<D extends ActorDefinitionBase<any, any, any>, A> = ActorId<D["name"], unknown> | ((argument: A) => ActorId<D["name"], unknown>)

/**
 * Implement function `F` by an actor's method, as `Layer.provide` provides a
 * service: each call of `F` is a call of `m` on the actor `to` names (an id,
 * or a function of the argument choosing one). The types require that `m`
 * serves `F`: `F`'s argument is one `m` takes, and `m`'s result and error
 * are ones `F` may answer.
 *
 *     const price = Actor.provide(Price, Pricer, "price", pricerId)
 *
 * Law: a call of `F` behaves as `Actor.attach(D)(to).m(argument)`. It is
 * `Fn.implement(F)` of a call of `Actor.fn(D, "m")`, under `F`'s own name.
 */
export const provide = <F extends Signature, D extends ActorDefinitionBase<any, any, any>, const K extends OneValueMethods<D>>(
  f: Fn<F> & NoInfer<Answers<F>>, d: D, method: K & NoInfer<Serves<F, MethodSig<D, K>>>, to: Route<D, NoInfer<F["argument"]>>
): NotUnion<D, Layer.Layer<ProvidedFn<F>, never, ShemProvider | ActorAvailableOf<D>>> => {
  refuseStreams("provide", f as never, "Actor.provide")
  refuseMethod("Actor.provide", d, method)
  if (typeof to !== "function" && (typeof to !== "object" || to === null)) throw new Error(`Actor.provide: to is an actor's id, or a function of the argument giving one`)
  const route = typeof to === "function" ? to : () => to
  const call = attach(d) as unknown as (id: ActorId<string>) => Effect.Effect<Record<string, (a: unknown) => Effect.Effect<unknown, unknown>>>
  return (implement(f as Fn<Signature>) as unknown as (run: (a: unknown) => Effect.Effect<unknown, unknown, any>) => unknown)(
    (argument) => Effect.flatMap(call(route(argument) as ActorId<string>), (client) => client[method]!(argument))) as never
}
