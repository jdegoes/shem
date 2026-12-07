/**
 * Composition operators (decision 340): they compose clients, not definitions. A client is a running function, its
 * Schemas and its calls; a composite is another client, an anonymous value (virtual: nothing is deployed or named),
 * whose calls need what its parts' calls need and whose Schemas derive from theirs. Materializing one is giving it a
 * definition: `Fn.implement(Def)(composite)`. Dual, as Effect's operators are:
 *
 *     const quote = Fn.andThen(Fn.client(Parse), Fn.client(Price))   // or pipe(parse, Fn.andThen(price))
 *     yield* quote({ text: "tea" })                                   // needs parse and price available
 *
 *     andThen     :: Client i m e -> Client m o e' -> Client i o (e | e')        (Effect.andThen)
 *     orElse      :: Client i o e -> Client i o e' -> Client i o e'              (Option.orElse)
 *     race        :: Client i o e -> Client i o e' -> Client i o (e | e')        (Effect.race)
 *     zip         :: Client i a e -> Client i b e' -> Client i [a, b] (e | e')   (Effect.zip)
 *     map         :: Client i a e -> Schema b -> (a -> b) -> Client i b e        (Effect.map)
 *     mapInput    :: Client a o e -> Schema i -> (i -> a) -> Client i o e        (Sink.mapInput)
 *     taggedUnion :: { k: Client a o e } -> Client { _tag: k, argument: a } o e  (Schema.TaggedUnion)
 *     cases       :: the inverse of taggedUnion
 *     provide     :: Client i o e (r | s) -> Context s -> Client i o e r         (Effect.provide)
 *
 * All take clients that answer one value (no `yields`, no `receives`). Each composite has `trigger` and `schedule`.
 */
import { Cause, Context, Effect, Option, Schema } from "effect"
import { dual } from "effect/Function"
import type { Sig, Signature, SignatureOf } from "./function.js"
import type { ActorAvailableOf, AnyClient, FnClient, ShemProvider } from "./launch.js"
import { attach, oneValueClient, oneValueSchemas } from "./launch.js"
import type { ActorDefinitionBase, ActorId } from "./actor.js"
import { idSchema } from "./actor.js"
import type { NotUnion } from "./forms.js"
import type { ActorUnion, UnionAvailable, UnionIds, UnionMethods, UnionParts } from "./union.js"
import { attachUnion, isUnion, unionIdSchema } from "./union.js"

/** A client that answers one value: `A` in; `B`, or the error `E`; its calls need `R`. */
export type OneValueClient<A, B, E, R> = FnClient<Sig<"", "", A, B, E, never, never>, R>
/** A client's signature, and what its calls need, as types. */
export type SignatureOfClient<C> = C extends { readonly "~signature"?: infer S extends Signature } ? S : never
export type NeedsOfClient<C> = C extends { readonly "~needs"?: () => infer R } ? R : never

const never = (s: Schema.Top) => s.ast._tag === "Never"
/** An error Schema covering both parts' (a part that cannot fail adds nothing). */
const errorOf = (...es: ReadonlyArray<Schema.Top>): Schema.Top => {
  const can = es.filter((e) => !never(e))
  return can.length === 0 ? Schema.Never : can.length === 1 ? can[0]! : Schema.Union(can)
}
export const isClient = (c: unknown): c is AnyClient =>
  typeof c === "function" && typeof (c as { schemas?: unknown }).schemas === "object" && (c as { schemas?: unknown }).schemas !== null
type Call1 = (argument?: unknown) => Effect.Effect<unknown, unknown, any>
const refuseStreams = (op: string, c: unknown): Call1 => {
  if (!isClient(c)) throw new Error(`Fn.${op}: ${typeof c === "object" && c !== null && "kind" in c ? "a definition is not a client: compose its client, Fn.client(F)" : "not a client"}`)
  if (!never(c.schemas.yields) || !never(c.schemas.receives)) throw new Error(`Fn.${op}: a part streams; ${op} takes clients that answer one value`)
  return c as unknown as Call1
}
const client = (op: string, call: Call1, s: { argument: Schema.Top; result: Schema.Top; error: Schema.Top }): unknown =>
  oneValueClient(`a composite (${op})`, call, oneValueSchemas(s))

type Fits<F extends Signature, G extends Signature> = [F["result"]] extends [G["argument"]] ? unknown
  : { readonly "the first's result does not fit the second's argument": [F["result"], G["argument"]] }
type SameArgument<F extends Signature, G extends Signature> = [F["argument"]] extends [G["argument"]] ? unknown
  : { readonly "the arguments differ": [F["argument"], G["argument"]] }
type Same<F extends Signature, G extends Signature> = [F["argument"]] extends [G["argument"]]
  ? ([F["result"]] extends [G["result"]] ? unknown : { readonly "the results differ": [F["result"], G["result"]] })
  : { readonly "the arguments differ": [F["argument"], G["argument"]] }
type Answers<Sg extends Signature> = [Sg["yields"], Sg["receives"]] extends [never, never] ? unknown
  : { readonly "a part streams; composition takes clients that answer one value": Sg["name"] }

type BinaryOp = "andThen" | "orElse" | "race" | "zip"
/** What each operator asks of its parts. */
type Rule<Op extends BinaryOp, F extends Signature, G extends Signature> =
  Op extends "andThen" ? Fits<F, G> : Op extends "zip" ? SameArgument<F, G> : Same<F, G>
/** What each operator builds. */
type Built<Op extends BinaryOp, F extends Signature, G extends Signature, R> = OneValueClient<
  F["argument"],
  Op extends "zip" ? readonly [F["result"], G["result"]] : G["result"],
  Op extends "orElse" ? G["error"] : F["error"] | G["error"],
  R>
type S<C> = SignatureOfClient<C>
type N<C> = NeedsOfClient<C>
// (one signature over a tuple of parts, not overloads: an overloaded call given inline as another's part was resolved
// against the outer call's parameters before their types were known, so `Fn.zip(Fn.zip(a, b), c)` did not infer)
type Parts = readonly [AnyClient, AnyClient] | readonly [AnyClient]
type CheckParts<Op extends BinaryOp, A> = A extends readonly [infer F, infer G]
  ? readonly [Answers<S<F>>, Answers<S<G>> & Rule<Op, S<F>, S<G>>]
  : A extends readonly [infer G] ? readonly [Answers<S<G>>] : unknown
type BinaryOut<Op extends BinaryOp, A> = A extends readonly [infer F, infer G]
  ? Built<Op, S<F>, S<G>, N<F> | N<G>>
  : A extends readonly [infer G]
    ? <F extends AnyClient>(first: F & NoInfer<Answers<S<F>> & Rule<Op, S<F>, S<G>>>) => Built<Op, S<F>, S<G>, N<F> | N<G>>
    : never
/** A binary operator: `op(first, second)`, or `op(second)` to pipe `first` into. */
export type Binary<Op extends BinaryOp> = <const A extends Parts>(...parts: A & NoInfer<CheckParts<Op, A>>) => BinaryOut<Op, A>
const binaryOp = (op: BinaryOp, build: (f: Call1, g: Call1) => Call1, schemas: (f: AnyClient, g: AnyClient) => { result: Schema.Top; error: Schema.Top }) =>
  dual(2, (first: AnyClient, second: AnyClient) => {
    const f = refuseStreams(op, first), g = refuseStreams(op, second)
    return client(op, build(f, g), { argument: first.schemas.argument, ...schemas(first, second) })
  })

/** Both on the argument at once; the first success answers; if both fail, the last failure's error. */
const raceBoth = (f: Effect.Effect<unknown, unknown, any>, g: Effect.Effect<unknown, unknown, any>) => Effect.suspend(() => {
  let last: Option.Option<unknown> = Option.none()
  const note = (e: Effect.Effect<unknown, unknown, any>) => Effect.tapError(e, (error) => Effect.sync(() => { last = Option.some(error) }))
  return Effect.catchCause(Effect.race(note(f), note(g)), (cause) =>
    Option.isSome(last) && !Cause.hasDies(cause) ? Effect.fail(last.value) : Effect.failCause(cause))
})

/** Call `first`, then `second` on its result. Fails with either's error; interrupted if either is. */
export const andThen: Binary<"andThen"> = binaryOp("andThen", (f, g) => (a) => Effect.flatMap(f(a), g),
  (f, g) => ({ result: g.schemas.result, error: errorOf(f.schemas.error, g.schemas.error) })) as never
/** Call `first`; if it fails with its error, call `second` with the same argument. An interruption is not a failure:
 *  it is not caught. */
export const orElse: Binary<"orElse"> = binaryOp("orElse", (f, g) => (a) => Effect.catch(f(a), () => g(a)),
  (_f, g) => ({ result: g.schemas.result, error: g.schemas.error })) as never
/** Call both at once: the first to succeed answers, and the other is interrupted. If both fail, the one that fails
 *  last decides the error (the race is lost when it does); if both are interrupted, the composite is. */
export const race: Binary<"race"> = binaryOp("race", (f, g) => (a) => raceBoth(f(a), g(a)),
  (f, g) => ({ result: g.schemas.result, error: errorOf(f.schemas.error, g.schemas.error) })) as never
/** Call both at once; the result is both results, `[a, b]`. The first failure (or interruption) ends the composite
 *  and interrupts the other. */
export const zip: Binary<"zip"> = binaryOp("zip", (f, g) => (a) => Effect.zip(f(a), g(a), { concurrent: true }),
  (f, g) => ({ result: Schema.Tuple([f.schemas.result, g.schemas.result]), error: errorOf(f.schemas.error, g.schemas.error) })) as never

type OneValue = Signature & { readonly yields: never; readonly receives: never }
type OneValueOf<C> = S<C> extends OneValue ? C : never
/** Call `first`, then a pure `f` on its result, which `schema` describes. */
export const map: {
  <C extends AnyClient, Sc extends Schema.Top>(first: C & OneValueOf<C>, schema: Sc, f: (a: S<C>["result"]) => Sc["Type"]): OneValueClient<S<C>["argument"], Sc["Type"], S<C>["error"], N<C>>
  <C extends AnyClient, Sc extends Schema.Top>(schema: Sc, f: (a: S<C>["result"]) => Sc["Type"]): (first: C & OneValueOf<C>) => OneValueClient<S<C>["argument"], Sc["Type"], S<C>["error"], N<C>>
} = dual(3, (first: AnyClient, schema: Schema.Top, f: (a: unknown) => unknown) => {
  const c = refuseStreams("map", first)
  return client("map", (a) => Effect.map(c(a), f), { argument: first.schemas.argument, result: schema, error: first.schemas.error })
}) as never
/** Call a pure `f` on the argument, which `schema` describes, then `first` on what it gives. */
export const mapInput: {
  <C extends AnyClient, Sc extends Schema.Top>(first: C & OneValueOf<C>, schema: Sc, f: (a: Sc["Type"]) => S<C>["argument"]): OneValueClient<Sc["Type"], S<C>["result"], S<C>["error"], N<C>>
  <C extends AnyClient, Sc extends Schema.Top>(schema: Sc, f: (a: Sc["Type"]) => S<C>["argument"]): (first: C & OneValueOf<C>) => OneValueClient<Sc["Type"], S<C>["result"], S<C>["error"], N<C>>
} = dual(3, (first: AnyClient, schema: Schema.Top, f: (a: unknown) => unknown) => {
  const c = refuseStreams("mapInput", first)
  return client("mapInput", (a) => Effect.suspend(() => c(f(a))), { argument: schema, result: first.schemas.result, error: first.schemas.error })
}) as never

type Cases = Readonly<Record<string, AnyClient>>
type SigsOf<R extends Cases> = { [K in keyof R]: S<R[K]> }[keyof R]
/** The argument of a tagged union: one case's tag and that case's argument. */
export type TaggedArgument<R extends Cases> = { [K in keyof R & string]: { readonly _tag: K; readonly argument: S<R[K]>["argument"] } }[keyof R & string]
export type TaggedUnionClient<R extends Cases> =
  OneValueClient<TaggedArgument<R>, SigsOf<R>["result"], SigsOf<R>["error"], { [K in keyof R]: N<R[K]> }[keyof R]> & { readonly "~cases"?: R }
const CASES = Symbol.for("shem/cases")
/** One client offering a choice of clients: its argument names a case (`_tag`) and carries that case's argument, and
 *  the case answers. Given to a model as one tool, the model picks the case. `Fn.cases` gives the parts back. */
export const taggedUnion = <const R extends Cases>(cases: R & { readonly [K in keyof R]: OneValueOf<R[K]> }): TaggedUnionClient<R> => {
  const keys = Object.keys(cases)
  if (keys.length === 0) throw new Error("Fn.taggedUnion: give at least one case")
  const calls = Object.fromEntries(keys.map((k) => [k, refuseStreams("taggedUnion", cases[k])]))
  const parts = keys.map((k) => cases[k]!)
  const u = client("taggedUnion", (argument) => Effect.suspend(() => {
    const { _tag, argument: inner } = argument as { readonly _tag: string; readonly argument: unknown }
    return calls[_tag]!(inner)
  }), {
    argument: Schema.Union(keys.map((k) => Schema.Struct({ _tag: Schema.Literal(k), argument: cases[k]!.schemas.argument }))),
    result: parts.length === 1 ? parts[0]!.schemas.result : Schema.Union(parts.map((p) => p.schemas.result)),
    error: errorOf(...parts.map((p) => p.schemas.error))
  })
  return Object.defineProperty(u as object, CASES, { value: { ...cases }, enumerable: false }) as never
}
/** The cases of a tagged union, as given. */
export const cases = <R extends Cases>(u: TaggedUnionClient<R>): R => {
  const r = (u as unknown as Record<symbol, R | undefined>)[CASES]
  if (r === undefined) throw new Error(`Fn.cases: not a tagged union (Fn.taggedUnion)`)
  return r
}

/** Provide a context to every call of a client: the calls need what they needed less what it holds (as
 *  `Effect.provide` with a context). */
export const provide: {
  <C extends AnyClient, Sv>(self: C & OneValueOf<C>, context: Context.Context<Sv>): OneValueClient<S<C>["argument"], S<C>["result"], S<C>["error"], Exclude<N<C>, Sv>>
  <Sv>(context: Context.Context<Sv>): <C extends AnyClient>(self: C & OneValueOf<C>) => OneValueClient<S<C>["argument"], S<C>["result"], S<C>["error"], Exclude<N<C>, Sv>>
} = dual(2, (self: AnyClient, context: Context.Context<never>) => {
  const c = refuseStreams("provide", self)
  if (!Context.isContext(context)) throw new Error("Fn.provide: give a Context (a Layer would be built at every call)")
  return client("provide", (a) => Effect.provide(c(a), context), { argument: self.schemas.argument, result: self.schemas.result, error: self.schemas.error })
}) as never

// ---- Actors' methods as clients (decisions 337 and 340).

type MethodSig<D extends ActorDefinitionBase<any, any, any>, K extends keyof D["methods"]> = SignatureOf<D["methods"][K]>
/** The argument of a method seen as a function: the actor it goes `to`, and the method's argument. */
export interface MethodArgument<To, A> { readonly to: To; readonly argument: A }
/** A method as a function's client: its argument carries the actor. */
export type MethodFn<D extends ActorDefinitionBase<any, any, any>, K extends keyof D["methods"] & string> =
  MethodSig<D, K> extends infer M extends Signature
    ? OneValueClient<MethodArgument<ActorId<D["name"], D>, M["argument"]>, M["result"], M["error"], ShemProvider | ActorAvailableOf<D>>
    : never
/** A union's method as a function's client: its argument carries the record of the parts' ids. */
export type UnionMethodFn<R extends UnionParts, K extends keyof UnionMethods<R> & string> =
  SignatureOf<UnionMethods<R>[K]> extends infer M extends Signature
    ? OneValueClient<MethodArgument<UnionIds<R>, M["argument"]>, M["result"], M["error"], ShemProvider | UnionAvailable<R>>
    : never
type OneValueMethods<D extends ActorDefinitionBase<any, any, any>> =
  { [K in keyof D["methods"] & string]: [MethodSig<D, K>["yields"], MethodSig<D, K>["receives"]] extends [never, never] ? K : never }[keyof D["methods"] & string]
type OneValueUnionMethods<R extends UnionParts> =
  { [K in keyof UnionMethods<R> & string]: [SignatureOf<UnionMethods<R>[K]>["yields"], SignatureOf<UnionMethods<R>[K]>["receives"]] extends [never, never] ? K : never }[keyof UnionMethods<R> & string]

/**
 * An actor's method as a function's client: `Actor.fn(Desk, "quote")` takes `{ to, argument }` (the actor's id, and
 * the method's argument) and answers as the method does. Every `Fn` operator composes it: `Fn.mapInput` fixes the
 * actor, `Fn.zip` asks two. `Fn.implement(F)(…)` materializes it as function `F`.
 *
 * Law: `Actor.fn(D, "m")({ to, argument })` behaves as `Actor.attach(D)(to).m(argument)`. A streaming method is
 * refused.
 */
export const methodFn: {
  <R extends UnionParts, const K extends OneValueUnionMethods<R>>(u: ActorUnion<string, R>, method: K): UnionMethodFn<R, K>
  <D extends ActorDefinitionBase<any, any, any>, const K extends OneValueMethods<D>>(d: D, method: K): NotUnion<D, MethodFn<D, K>>
} = (d: ActorDefinitionBase<any, any, any> | ActorUnion<string, UnionParts>, method: string): never => {
  if ((d as { kind?: string })?.kind !== "actor" && !isUnion(d)) throw new Error(`Actor.fn: ${String((d as { name?: unknown })?.name)} is not an actor's definition`)
  const m = Object.hasOwn(d.methods, method) ? (d.methods as Record<string, { schemas: Record<string, Schema.Top>; description?: string }>)[method] : undefined
  if (m === undefined) throw new Error(`Actor.fn: ${d.name} has no method ${String(method)}`)
  if (!never(m.schemas.yields!) || !never(m.schemas.receives!)) throw new Error(`Actor.fn: ${d.name}.${method} streams; a function answers one value`)
  const attachTo = (isUnion(d) ? attachUnion(d) : attach(d)) as unknown as (id: unknown) => Effect.Effect<Record<string, Call1>, never, any>
  return oneValueClient(`${d.name}.${method}`, (argument) => Effect.suspend(() => {
    const { to, argument: inner } = argument as MethodArgument<unknown, unknown>
    return Effect.flatMap(attachTo(to), (c) => c[method]!(inner))
  }), oneValueSchemas({ argument: Schema.Struct({ to: isUnion(d) ? unionIdSchema(d) : idSchema(d), argument: m.schemas.argument! }), result: m.schemas.result!, error: m.schemas.error! }),
  m.description) as never
}
