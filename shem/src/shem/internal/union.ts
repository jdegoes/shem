/**
 * Virtual actor unions (decisions 332, 338 and 339): `Actor.taggedUnion({ a: A, b: B }, { name })`
 * is the coproduct of its parts' messages, `a.m` for each part `a` and each of its methods `m`,
 * so its method form is the product of their method forms. It is virtual: not an actor of its
 * own, hosted or deployed, but its parts, routed. Its id is the record of its parts' ids, and
 * its state the record of their states, each held by its part, so every part stays itself (a
 * part that hands out its own id hands out its own). No message spans two parts, so each turn
 * is as atomic as the part's.
 *
 *     const Desk = Actor.taggedUnion({ till: Till, stock: Stock }, { name: "desk" })
 *     const desk = yield* Actor.attach(Desk)({ till: tillId, stock: stockId })
 *     yield* desk["till.pay"]({ amount: 3 })        // Till's pay, at tillId
 *
 * Laws: the union's `a.m` behaves as `a`'s `m` at `ids.a`; `Actor.cases(Actor.taggedUnion(r))`
 * is `r`; nesting is associative up to renaming (`{ x: { a, b }, c }` behaves as `{ a, b, c }`,
 * tag `x.a.m` for `a.m`, ids re-nested); the empty record is the unit, a union with no methods.
 */
import { Effect, Schema } from "effect"
import type { ActorDefinitionBase, ActorId } from "./actor.js"
import { idSchema } from "./actor.js"
import type { ActorAvailableOf, Client, ShemProvider } from "./launch.js"
import { attach } from "./launch.js"

/** A part of a union: an actor's definition, or another union. */
export type UnionPart = ActorDefinitionBase<any, any, any> | ActorUnion<string, any>
export type UnionParts = { readonly [k: string]: UnionPart }

/** A virtual union of actors: its parts, and its methods, `part.method`. */
export interface ActorUnion<N extends string, R extends UnionParts> {
  readonly kind: "actorUnion"
  readonly name: N
  readonly parts: R
  readonly methods: UnionMethods<R>
}

type Simplify<T> = { readonly [K in keyof T]: T[K] } & {}
type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never
/** Each part's record, its keys prefixed by the part's, and the records joined (none for no parts). */
type PrefixedRecord<K extends string, T> = { readonly [M in keyof T & string as `${K}.${M}`]: T[M] }
type Join<T> = [T] extends [never] ? {} : UnionToIntersection<T>

type MethodsOf<P> = P extends ActorUnion<any, infer R> ? UnionMethods<R> : P extends ActorDefinitionBase<any, any, any> ? P["methods"] : never
/** A union's methods: each part's, as `part.method`. */
export type UnionMethods<R> = Simplify<Join<{ [K in keyof R & string]: PrefixedRecord<K, MethodsOf<R[K]>> }[keyof R & string]>>
/** A union's id: the record of its parts' ids. */
export type UnionIds<R> = { readonly [K in keyof R]: R[K] extends ActorUnion<any, infer Q> ? UnionIds<Q> : R[K] extends ActorDefinitionBase<infer N, any, any> ? ActorId<N, R[K]> : never }
type ClientOfPart<P> = P extends ActorUnion<any, infer Q> ? UnionClient<Q> : P extends ActorDefinitionBase<any, any, any> ? Client<P> : never
/** A union's client (method form): each part's calls, as `part.method`. */
export type UnionClient<R> = Simplify<Join<{ [K in keyof R & string]: PrefixedRecord<K, ClientOfPart<R[K]>> }[keyof R & string]>>
/** The evidence a union's parts need: each actor available. */
export type UnionAvailable<R> = { [K in keyof R]: R[K] extends ActorUnion<any, infer Q> ? UnionAvailable<Q> : ActorAvailableOf<R[K]> }[keyof R]
/** A part key may not hold the separator. */
type KeysOk<R> = { [K in keyof R]: K extends `${string}.${string}` | "" ? { readonly "a part's key may not be empty or hold \".\"": K } : R[K] }

export const isUnion = (u: unknown): u is ActorUnion<string, UnionParts> =>
  typeof u === "object" && u !== null && (u as { kind?: unknown }).kind === "actorUnion"

/**
 * A virtual union of actors: `Actor.taggedUnion({ a: A, b: B }, { name })` has the methods `a.m`
 * for each part `a` and each of its methods `m`, each routed to its part. Parts may be unions.
 * A part's key may not be empty or hold ".", the separator.
 */
export const taggedUnion = <const R extends UnionParts, const N extends string>(parts: R & KeysOk<R>, options: { readonly name: N }): ActorUnion<N, R> => {
  if (typeof options?.name !== "string") throw new Error(`Actor.taggedUnion: give the union a { name }`)
  if (typeof parts !== "object" || parts === null) throw new Error(`Actor.taggedUnion: parts is a record of actors' definitions`)
  const methods: Record<string, unknown> = {}
  for (const [k, part] of Object.entries(parts as UnionParts)) {
    if (k === "" || k.includes(".")) throw new Error(`Actor.taggedUnion: a part's key may not be empty or hold "." (${JSON.stringify(k)})`)
    if (!isUnion(part) && (part as { kind?: unknown })?.kind !== "actor") throw new Error(`Actor.taggedUnion: ${k} is not an actor's definition or a union`)
    for (const [m, d] of Object.entries(part.methods as Record<string, unknown>)) methods[`${k}.${m}`] = d
  }
  return { kind: "actorUnion", name: options.name, parts: { ...(parts as R) }, methods } as never
}

/** A union's parts, back: `Actor.cases(Actor.taggedUnion(r))` is `r`. */
export const cases = <R extends UnionParts>(u: ActorUnion<string, R>): R => {
  if (!isUnion(u)) throw new Error(`Actor.cases: not a union of actors (Actor.taggedUnion)`)
  return u.parts
}

/** A union's client: each part attached at its id, its calls as `part.method`. */
export const attachUnion = <R extends UnionParts>(u: ActorUnion<string, R>) =>
  (ids: UnionIds<R>): Effect.Effect<UnionClient<R>, never, ShemProvider | UnionAvailable<R>> => Effect.gen(function* () {
    const out: Record<string, unknown> = {}
    for (const [k, part] of Object.entries(u.parts as UnionParts)) {
      const id = (ids as Record<string, unknown>)[k]
      if (id === undefined) return yield* Effect.die(new Error(`Actor.attach(${u.name}): no id for part ${k}`))
      const client = (isUnion(part)
        ? yield* attachUnion(part)(id as never)
        : yield* (attach(part as ActorDefinitionBase<any, any, any>) as unknown as (id: ActorId<string>) => Effect.Effect<Record<string, unknown>>)(id as ActorId<string>)) as Record<string, unknown>
      for (const m of Object.keys(client)) out[`${k}.${m}`] = client[m]
    }
    return out as never
  }) as never

/** The Schema of a union's ids: the record of its parts' id Schemas. */
export const unionIdSchema = <R extends UnionParts>(u: ActorUnion<string, R>): Schema.Codec<UnionIds<R>, unknown> =>
  Schema.Struct(Object.fromEntries(Object.entries(u.parts as UnionParts).map(([k, part]) =>
    [k, isUnion(part) ? unionIdSchema(part) : idSchema(part as ActorDefinitionBase<any, any, any>)]))) as never
