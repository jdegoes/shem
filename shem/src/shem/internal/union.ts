/**
 * Virtual actor unions (decisions 332, 338 and 346): `Actor.taggedUnion({ a: ca, b: cb })` joins actors' clients
 * into one, the coproduct of their messages, `a.m` for each part `a` and each of its methods `m`, so its method form
 * is the product of theirs. It is virtual and anonymous: no actor of its own, no name, no id of its own; its parts,
 * routed, each at the actor its client names. Each part stays itself (a part that hands out its own id hands out its
 * own), and no message spans two parts, so each turn is as atomic as the part's. Its calls need what its parts'
 * calls need.
 *
 *     const desk = Actor.taggedUnion({ till: Actor.attach(Till)(tillId), stock: Actor.attach(Stock)(stockId) })
 *     yield* desk["till.pay"]({ amount: 3 })        // Till's pay, at tillId
 *
 * Laws: the union's `a.m` behaves as part `a`'s `m`; `Actor.cases(Actor.taggedUnion(r))` is `r`; nesting is
 * associative up to renaming (`{ x: { a, b }, c }` behaves as `{ a, b, c }`, tag `x.a.m` for `a.m`); the empty
 * record is the unit, a union with no methods.
 */
type Simplify<T> = { readonly [K in keyof T]: T[K] } & {}
type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never
/** Each part's record, its keys prefixed by the part's, and the records joined (none for no parts). */
type PrefixedRecord<K extends string, T> = { readonly [M in keyof T & string as `${K}.${M}`]: T[M] }
type Join<T> = [T] extends [never] ? {} : UnionToIntersection<T>

/** A part of a union: an actor's client, or another union's. */
export type UnionPart = object
export type UnionParts = { readonly [k: string]: UnionPart }
const PARTS = Symbol.for("shem/union-parts")
/** A union's client (method form): each part's calls, as `part.method`. */
export type UnionClient<R> = Simplify<Join<{ [K in keyof R & string]: PrefixedRecord<K, CallsOf<R[K]>> }[keyof R & string]>> & { readonly "~parts"?: R }
/** A part's calls: its methods (an actor client's id is no call). */
type CallsOf<P> = { readonly [M in keyof P as M extends string ? (M extends "~parts" ? never : M) : never]: P[M] }
/** A part key may not hold the separator. */
type KeysOk<R> = { [K in keyof R]: K extends `${string}.${string}` | "" ? { readonly "a part's key may not be empty or hold \".\"": K } : R[K] }

/**
 * A virtual union of actors' clients: `Actor.taggedUnion({ a: ca, b: cb })` has the calls `a.m` for each part `a`
 * and each of its methods `m`, each the part's. Parts may be unions. A part's key may not be empty or hold ".".
 */
export const taggedUnion = <const R extends UnionParts>(parts: R & KeysOk<R>): UnionClient<R> => {
  if (typeof parts !== "object" || parts === null) throw new Error(`Actor.taggedUnion: parts is a record of actors' clients`)
  const out: Record<string, unknown> = {}
  for (const [k, part] of Object.entries(parts as UnionParts)) {
    if (k === "" || k.includes(".")) throw new Error(`Actor.taggedUnion: a part's key may not be empty or hold "." (${JSON.stringify(k)})`)
    if (typeof part !== "object" || part === null || (part as { kind?: unknown }).kind !== undefined || Object.values(part).some((c) => typeof c !== "function"))
      throw new Error(`Actor.taggedUnion: ${k} is not an actor's client${(part as { kind?: unknown })?.kind === "actor" ? " (attach it: Actor.attach(D)(id))" : ""}`)
    for (const [m, c] of Object.entries(part)) out[`${k}.${m}`] = c
  }
  return Object.defineProperty(out, PARTS, { value: { ...(parts as R) }, enumerable: false }) as never
}

/** A union's parts, back: `Actor.cases(Actor.taggedUnion(r))` is `r`. */
export const cases = <R extends UnionParts>(u: UnionClient<R>): R => {
  const r = (u as unknown as Record<symbol, R | undefined>)?.[PARTS]
  if (r === undefined) throw new Error(`Actor.cases: not a union of actors (Actor.taggedUnion)`)
  return r
}
