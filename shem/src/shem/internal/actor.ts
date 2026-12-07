/**
 * Actor definitions and actor ids.
 *
 * An **actor definition** is what callers need: a name, a constructor input
 * Schema, and a record of **methods**, each with its signature (Golem style:
 * one field per method). Implementing a definition (implement.ts) supplies
 * the actor's behavior; definitions alone give first-class references to
 * actors.
 *
 * An **actor id** names one concrete actor, wherever it runs (location
 * transparency). It is either created fresh (a unique key) or derived from
 * constructor input (upsert: the one actor for that input).
 */
import { checkJson, fromJson, toJson } from "./json.js"
import { Schema } from "effect"
import type { ArgOf, Definition, ErrorOf, Exact, ReceivesOf, ResultOf, SchemaLike, Sig, SigOf, SignatureSpec, TypeOfLike, YieldsOf } from "./function.js"
import { schemaOfLike, schemasOf, urlSpelled, voidAst } from "./function.js"
import type { Fn } from "./function.js"
import type * as Meta from "../Meta.js"

/** A method of a named actor definition: a definition you can invoke on an actor id. */
export interface Method<Sg extends import("./function.js").Signature> extends Definition<Sg> {
  readonly kind: "method"
}
/** The methods of actor `N`, from their specs (plain records). */
// (each key as the string a method is named by at run time: a numeric key, or a string enum's member, is
// its string, so it is neither dropped nor kept as the enum type; decision 283)
export type MethodsOf<N extends string, M> = {
  readonly [K in keyof M & (string | number) as `${K}`]: Method<Sig<`${K}`, N, ArgOf<M[K]>, ResultOf<M[K]>, ErrorOf<M[K]>, YieldsOf<M[K]>, ReceivesOf<M[K]>, "method">>
}

declare const ACTOR: unique symbol
/** One concrete actor of definition `N`: serializable, passable, location transparent. */
declare const DEFN: unique symbol
/** One concrete actor of definition `N`: serializable, passable, location
 *  transparent. `D`, when known, is its definition (a type only), so a
 *  handler can request its methods by name: `client(id).wait()`. */
export interface ActorId<N extends string, D = unknown> { readonly actor: N; readonly key: string; readonly [ACTOR]?: N; readonly [DEFN]?: D }

/** What every actor definition has (without `implement`, which refers back to it). */
export interface ActorDefinitionBase<N extends string, C, M> {
  readonly kind: "actor"
  readonly name: N
  readonly description?: string
  readonly constructorSchema: Schema.Top
  readonly methods: MethodsOf<N, M>
  readonly meta?: Meta.Actor
  readonly [ACTOR]?: C
}
/** What `Actor.define("")` gives: no definition (an actor's name may not be ""). */
export interface NamelessActor { readonly "an actor's name may not be \"\" (a function's owner)": true }
/** An actor definition: name, constructor input, methods. */
export type ActorDefinition<N extends string, C, M> = ActorDefinitionBase<N, C, M>
export type AnyActorDefinition = ActorDefinitionBase<string, any, any>
export type ConstructorOf<D> = D extends ActorDefinitionBase<any, infer C, any> ? C : never
/** The constructor argument a call takes: for a definition typed as a union, one fitting every member
 *  (at runtime it is one of them), their constructors' intersection. */
// (a void member, of a union some member of which takes a constructor, takes any, as its `Schema.Void` does: so
// the union's call takes the others', as a method's does, `ArgsAll`)
export type ConstructorArg<D, All = ConstructorsMarked<D>> =
  (D extends ActorDefinitionBase<any, infer C, any> ? (x: Voidish<All> extends true ? C : TakesAny<C> extends true ? unknown : C) => void : never) extends (x: infer I) => void ? I : never
/** Each member's constructor, a never one marked (it would vanish from the union: `never | void` is void). */
export type ConstructorsMarked<D> = D extends ActorDefinitionBase<any, infer C, any> ? MarkNever<C> : never
/** A call's constructor argument, left out only if every member takes none (read on the union: `void & X`
 *  would read as void). */
export type ConstructorArgs<D> = Voidish<ConstructorsMarked<D>> extends true ? [argument?: ConstructorArg<D>] : [argument: ConstructorArg<D>]
export type NameOf<D> = D extends ActorDefinitionBase<infer N, any, any> ? N : never

/** What an actor definition is declared with: a plain record. */
export interface ActorSpec {
  readonly description?: string
  /** Provider-specific metadata (extend `Meta.Actor` by declaration merging). */
  readonly meta?: Meta.Actor
  /** The constructor's argument (`make`, Effect's name for constructors): a
   *  Schema, named fields, or omitted (a singleton). */
  readonly make?: SchemaLike
  readonly methods: Readonly<Record<string, SignatureSpec>>
}
// (a method's metadata is a method's: a key only a function's carries, say Golem's retry policy, which
// an actor's methods never run under, is refused; decision 278)
// (each member of a spec written as a union is checked, and a `meta` that may be undefined checks only its
// defined part; decision 279)
type MetaOf<Mk> = Mk extends { readonly meta?: infer X } ? NonNullable<X> : never
// (keys a method's meta has that `Meta.Signature` does not, and, in a namespace `Meta.Signature` and
// `Meta.Function` both declare (a provider's `golem`), the keys only `Meta.Function` declares there: only
// those known keys are looked for, so a list or a union value in a namespace is never misread; decisions 280, 281)
type KeysOf<T> = T extends unknown ? keyof T : never
type FunctionOnlyIn<K> = K extends keyof Meta.Function & keyof Meta.Signature
  ? Exclude<KeysOf<NonNullable<Meta.Function[K]>>, KeysOf<NonNullable<Meta.Signature[K]>>> : never
type MetaBadKeys<X> = X extends unknown ? Exclude<keyof X, keyof Meta.Signature>
  | { [K in keyof X & keyof Meta.Signature]: Extract<KeysOf<NonNullable<X[K]>>, FunctionOnlyIn<K>> extends infer B
      ? [B] extends [never] ? never : `${K & string}.${B & string}` : never }[keyof X & keyof Meta.Signature] : never
type ExactMeta<Mk> = [MetaBadKeys<MetaOf<Mk>>] extends [never] ? unknown
  : { readonly meta: `"${MetaBadKeys<MetaOf<Mk>> & string}" is not a key of a method's meta (a function's only?)` }
type ExactMethods<M> = { readonly [K in keyof M]: Exact<M[K], SignatureSpec> & ExactMeta<M[K]> }
// (an actor's own metadata is an actor's: a key `Meta.Actor` does not declare, say Golem's function retry
// policy, is refused; decision 281)
type ActorMetaBadKeys<S> = S extends { readonly meta?: infer X } ? KeysOf<NonNullable<X>> extends infer B ? Exclude<B, keyof Meta.Actor> : never : never
// (a spec whose methods record did not resolve to its own keys, as when a method's meta in a variable does
// not fit `Meta.Signature` and inference falls back to `ActorSpec`, is refused: every method's type would be
// lost; decision 282)
type ResolvedMethods<S> = S extends { readonly methods: infer M } ? string extends keyof M
  ? { readonly methods: "the spec's methods did not resolve to their names (does each method's meta fit Meta.Signature?)" }
  // (a method may not be named `__proto__`, decision 265: an object literal takes the key as its prototype, so the
  // method was dropped while the types kept it, adversarial pass 121)
  : [Extract<keyof M, "__proto__">] extends [never] ? unknown : { readonly methods: "a method may not be named __proto__ (it names an object's prototype: an object literal holds no method under it)" } : unknown
type ExactActorMeta<S> = ResolvedMethods<S> & ExactActorMeta1<S>
type ExactActorMeta1<S> = [ActorMetaBadKeys<S>] extends [never] ? unknown
  : { readonly meta: `"${ActorMetaBadKeys<S> & string}" is not a key of an actor's meta` }
type CtorOf<S> = S extends { readonly make: infer C } ? (C extends SchemaLike ? TypeOfLike<C> : void) : void

/**
 * Declare an actor:
 *
 *     const Counter = Actor.define("counter", {
 *       make: { start: Schema.Number },
 *       methods: {
 *         value: { result: Schema.Number },
 *         add: { argument: { by: Schema.Number }, result: Schema.Number }
 *       }
 *     })
 */
// (the name "" is a function's owner: an actor so named would have its requests routed as function
// requests, so it is refused, in its own overload, which a generic helper's name cannot match, and here)
export function define<const S extends ActorSpec>(name: "", spec: Exact<S, ActorSpec> & { readonly methods: ExactMethods<S["methods"]> } & ExactActorMeta<S>): NamelessActor
export function define<const N extends string, const S extends ActorSpec>(
  name: N, spec: Exact<S, ActorSpec> & { readonly methods: ExactMethods<S["methods"]> } & ExactActorMeta<S>
): ActorDefinition<N, CtorOf<S>, S["methods"]>
export function define(name: string, spec: ActorSpec): unknown {
  // providers address actors as `<name>/<key>`: a name with a slash would be misrouted
  if (name.includes("/")) throw new Error(`Actor.define: an actor's name may not contain "/" (${name})`)
  if (name === "") throw new Error(`Actor.define: an actor's name may not be "" (a function's owner: its requests would be routed as function requests)`)
  // (a URL path resolves "." and ".." segments before any router sees them: such a name cannot be reached over HTTP)
  const dots = (n: string) => n === "." || n === ".."
  if (dots(name)) throw new Error(`Actor.define: an actor's name may not be "${name}" (a URL path cannot carry it)`)
  for (const k of Object.keys(spec.methods)) if (dots(k) || k === "") throw new Error(`Actor.define: a method's name may not be "${k}" (a URL path cannot carry it)`)
  // (a lone surrogate has no UTF-8: no URL path can carry the name, adversarial pass 102)
  for (const n of [name, ...Object.keys(spec.methods)]) if (!urlSpelled(n)) throw new Error(`Actor.define: ${n === name ? "an actor's" : "a method's"} name may not hold a lone surrogate (${JSON.stringify(n)}): it has no UTF-8, so a URL path cannot carry it`)
  // (`__proto__` names an object's prototype, not an entry: every table keyed by method would lose it, decision 265)
  // (and written as a key of an object literal, `{ __proto__: … }`, it sets the record's prototype, and the method was
  // dropped silently: adversarial pass 121)
  const mp = Object.getPrototypeOf(spec.methods)
  if (Object.keys(spec.methods).includes("__proto__") || (mp !== Object.prototype && mp !== null)) throw new Error(`Actor.define: a method's name may not be "__proto__" (it names an object's prototype)`)
  // (memory's and SQLite's creation records are kept under "shem-init:<actor>/<key>": a type so named would read
  // another's as its snapshots, decision 265)
  if (name.startsWith("shem-init:")) throw new Error(`Actor.define: an actor's name may not begin "shem-init:" (Shem's store keeps its creation records under it)`)
  const methods: Record<string, unknown> = {}
  for (const [k, m] of Object.entries(spec.methods as Record<string, SignatureSpec>)) methods[k] = { kind: "method", name: k, owner: name, schemas: schemasOf(m, `Actor.define("${name}"), method ${k}`), ...(m.description ? { description: m.description } : {}), ...(m.meta ? { meta: m.meta } : {}) }
  const constructorSchema = schemaOfLike(spec.make)
  checkJson(`Actor.define("${name}"): the constructor`, constructorSchema)
  const d = { kind: "actor", name, constructorSchema, methods, ...(spec.description ? { description: spec.description } : {}), ...(spec.meta ? { meta: spec.meta } : {}) }
  defined.set(name, d as never)
  return d as never
}

/** The id of the one actor of `d` for this constructor input (upsert). Pure:
 *  the id is a function of the definition and the encoded input, and the
 *  actor comes into existence on its first invocation. */
export const upsert = <D extends ActorDefinitionBase<any, any, any>>(d: D) => (...argument: ConstructorArgs<D>): UpsertId<D> => upsertId(d, argument[0]) as never
/** A void argument may be omitted. */
/** An argument that may be left out: void (or undefined), not never, which no call can give (a call of a
 *  `Schema.Never` argument is none to make). */
export type Voidish<A> = [A] extends [never] ? false : [A] extends [void] ? true : false
/** Whether a member's argument takes any value: one taking void does (its `Schema.Void` accepts anything); one
 *  taking only undefined does not (its `Schema.Undefined` accepts only undefined), though either may be left out. */
export type TakesAny<A> = Voidish<A> extends true ? ([A] extends [undefined] ? false : true) : false
/** A member's argument as it enters the union of a union's arguments: a never one marked, as it would vanish
 *  (`never | void` is void), and that member's call may not leave it out. */
export interface NeverArgument { readonly "~shem/neverArgument": true }
export type MarkNever<A> = [A] extends [never] ? NeverArgument : A
/** The arguments of each member signature, a never one marked. */
export type ArgumentsOfSigs<Sg> = Sg extends { readonly argument: infer A } ? MarkNever<A> : never
export type ArgsOf<A> = Voidish<A> extends true ? [argument?: A] : [argument: A]
/** One member's argument, left out only if every member's (`All`, their union) may be: a union of calls is
 *  called with the fewest arguments any member takes, so each member's decides on the whole union. */
// (a void member, of a union some member of which takes an argument, takes any: so the union's call takes the
// others' argument, required)
export type ArgsAll<A, All> = Voidish<All> extends true ? [argument?: A] : [argument: TakesAny<A> extends true ? unknown : A]
/** An id that remembers its definition (as a type). */
export type UpsertId<D extends ActorDefinitionBase<any, any, any>> = ActorId<D["name"], D>
export const upsertId = <N extends string, C>(d: ActorDefinitionBase<N, C, any>, input: C): ActorId<N> =>
  // (a constructor taking nothing keys as "", whatever is given it: a union's call may give a void member another's)
  withDefinition({ actor: d.name, key: `upsert:${input === undefined || nothingAst(d.constructorSchema.ast as never) ? "" : canonical(toJson(d.constructorSchema, input))}` }, d) as ActorId<N>
/** Whether a Schema's AST takes nothing: void or undefined, or a union of them, beside members with no values
 *  (`void | never` is void, decision 252). */
// (a suspension of one too, decision 253)
export const nothingAst = (a: { readonly _tag: string; readonly types?: ReadonlyArray<{ readonly _tag: string }> }): boolean => voidAst(a as never, true)
/** The definition an id was made from, where it was (`Actor.upsert`): a forgotten call encodes through it. */
const ID_DEFINITION = Symbol.for("shem/idDefinition")
const withDefinition = <A extends object>(id: A, d: ActorDefinitionBase<any, any, any>): A =>
  Object.defineProperty(id, ID_DEFINITION, { value: d, enumerable: false })
// (else the definition this process gave the id's actor type: an id read back from state, an argument or a
// creation's result encodes as the one `Actor.upsert` made, before a restart and after)
export const definitionOfId = (id: ActorId<string>): ActorDefinitionBase<any, any, any> | undefined =>
  (id as unknown as Record<symbol, ActorDefinitionBase<any, any, any> | undefined>)[ID_DEFINITION] ?? defined.get(id.actor)
/** The actor definitions this process made, by name (the latest of a name). */
const defined = new Map<string, ActorDefinitionBase<any, any, any>>()
/** JSON with object keys sorted: one spelling per value, so equal inputs give equal ids. */
const canonical = (json: unknown): string =>
  Array.isArray(json) ? `[${json.map(canonical).join(",")}]`
  : json !== null && typeof json === "object" ? `{${Object.keys(json).sort().map((k) => `${JSON.stringify(k)}:${canonical((json as Record<string, unknown>)[k])}`).join(",")}}`
  : JSON.stringify(json)
/** An upsert key respelled canonically without its definition (an actor type
 *  served elsewhere): its JSON with sorted keys. Throws if it is not JSON. */
export const canonicalKey = (key: string): string =>
  key.startsWith("upsert:") && key.length > "upsert:".length ? `upsert:${canonical(JSON.parse(key.slice("upsert:".length)))}` : key
/** An id from outside (a URL, another platform), with an upsert key
 *  respelled canonically; throws if the key does not decode. */
export const canonicalId = <N extends string>(d: ActorDefinitionBase<N, any, any>, id: ActorId<N>): ActorId<N> =>
  id.key.startsWith("upsert:") ? upsertId(d, upsertInput(d, id)) : id
/**
 * An actor key as a provider delivering to it spells it: respelled through its definition where the
 * provider has it (as every way in from outside respells, `canonicalId`), else its JSON sorted; a key
 * that does not decode passes unchanged (its actor then fails to start, and its caller hears so).
 */
export const respelled = (d: ActorDefinitionBase<any, any, any> | undefined, key: string): string => {
  if (!key.startsWith("upsert:")) return key
  try { return d ? canonicalId(d, { actor: d.name, key }).key : canonicalKey(key) } catch { try { return canonicalKey(key) } catch { return key } }
}
/** Recover the constructor input from an upsert id. */
export const upsertInput = (d: AnyActorDefinition, id: ActorId<string>): unknown =>
  {
    const k = id.key.slice("upsert:".length)
    if (k !== "") return fromJson(d.constructorSchema, JSON.parse(k))
    // no input: a singleton's key, which an actor with a constructor argument does not have
    if (!Schema.is(d.constructorSchema as Schema.Codec<unknown, unknown>)(undefined)) throw new Error(`${d.name} takes a constructor argument: "upsert:" is not one of its keys`)
    return undefined
  }
export const showId = (id: ActorId<string>): string => `${id.actor}/${id.key}`
/** The Schema of ids of `d`'s actors, so ids can live in state, inputs and results. */
// (none for a definition typed as a union: its actor literal is one member's name)
type IdUnionCheck<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never
// (the mark in the value type, not around the Codec: a helper generic over D reads a field holding it)
export const idSchema = <D extends ActorDefinitionBase<any, any, any>>(d: D): Schema.Codec<ActorId<D["name"], D> & ([D] extends [IdUnionCheck<D>] ? unknown : never), { readonly actor: string; readonly key: string }> =>
  Schema.Struct({ actor: Schema.Literal(d.name), key: Schema.String }) as never

/**
 * The function definition of creating an actor of `d`: its argument is
 * `d`'s constructor argument and its result the new actor's id. Creating is
 * asynchronous on some platforms (Golem), so inside an actor it is a request
 * like any other: `children: { c: Child.one(Actor.create(Counter)) }`, then
 * `call("c", { start: 0 })`. `Actor.create(d)` (launch.ts) is this
 * definition, callable from Effect code.
 */
export type CreateSig<N extends string, C, D = unknown> = {
  readonly name: `create:${N}`; readonly owner: ""; readonly argument: C; readonly result: ActorId<N, D>
  readonly error: never; readonly yields: never; readonly receives: never; readonly kind?: "create"
}
export const createDefinition = <D extends ActorDefinitionBase<any, any, any>>(d: D): Fn<CreateSig<D["name"], ConstructorOf<D>, D>> => ({
  kind: "function", name: `create:${d.name}`, owner: "",
  description: `Create an actor of ${d.name}`,
  schemas: { argument: d.constructorSchema, result: idSchema(d), error: Schema.Never, yields: Schema.Never, receives: Schema.Never }
}) as never
