/**
 * Functions and invocations.
 *
 * A **function** is a named computation outside any actor: `input -> result`,
 * with a Schema for each, an optional error Schema (default: it cannot
 * fail), and optionally streams: zero or more elements it `emits` before its
 * result, and zero or more it `receives` from its caller while it runs.
 * A function is declared here (its definition) and executed elsewhere (its
 * implementation, supplied to the runtime).
 *
 * An actor's **methods** have the same shape; a method is a signature owned
 * by an actor definition (see actor.ts). Calling a function or a method
 * opens an **invocation**, which ends exactly once: with a result, an error,
 * or an interruption.
 */
import { Schema } from "effect"
import type * as Meta from "../Meta.js"
import { checkJson } from "./json.js"

/** Everything about a function or method, as types. */
export interface Signature {
  readonly name: string
  /** "" for a function; the actor definition's name for a method. */
  readonly owner: string
  readonly argument: unknown
  readonly result: unknown
  readonly error: unknown
  readonly emits: unknown
  readonly receives: unknown
}

/** The Schemas of a signature, kept at runtime for codecs and validation. */
export interface Schemas {
  readonly argument: Schema.Top
  readonly result: Schema.Top
  readonly error: Schema.Top
  readonly emits: Schema.Top
  readonly receives: Schema.Top
}

declare const SIG: unique symbol
declare const END: unique symbol
/** The caller's handle on an invocation: send it what it receives; hear what it emits.
 *  (Its signature is a declared-only part: an `{ id }` alone is not a handle, and the
 *  operations refuse one widened to `Signature`; keep one in
 *  state with `Fn.outgoingSchema(d)`.) */
export interface Outgoing<Sg extends Signature> { readonly id: string; readonly [SIG]: (signature: Sg) => Sg; readonly [END]: "outgoing" }
/** The callee's handle on an invocation: emit what it emits; hear what it receives.
 *  (Keep one in state with `Fn.incomingSchema(m)`.) */
export interface Incoming<Sg extends Signature> { readonly id: string; readonly [SIG]: (signature: Sg) => Sg; readonly [END]: "incoming" }
/** The Schema of handles on invocations of `d` its callee holds (a waiting caller kept in state). */
export const incomingSchema = <Sg extends Signature>(_d: Definition<Sg>): Schema.Codec<Incoming<Sg>, { readonly id: string }> =>
  Schema.Struct({ id: Schema.String }) as never
/** The Schema of handles on invocations of `d` its caller holds. */
export const outgoingSchema = <Sg extends Signature>(_d: Definition<Sg>): Schema.Codec<Outgoing<Sg>, { readonly id: string }> =>
  Schema.Struct({ id: Schema.String }) as never

/** How an invocation ended, as its caller sees it. */
export type Outcome<R, E> =
  | { readonly ok: true; readonly result: R }
  | ([E] extends [never] ? never : { readonly ok: false; readonly error: E; readonly interrupted?: never })
  | { readonly ok: false; readonly interrupted: true; readonly error?: never
      /** (ticket 13) the invocation could not be served by the code now running (a method it no longer has, a state or
       *  a value that does not decode under its Schemas): it ended so, not by an interruption */
      readonly unavailable?: { readonly kind: "actor" | "function" | "shem"; readonly name: string; readonly reason: string } }
/** The same, untyped, on the wire. */
export type Exit =
  | { readonly _tag: "Success"; readonly value: unknown }
  | { readonly _tag: "Failure"; readonly error: unknown }
  | { readonly _tag: "Interrupt" }
  | import("./unavailable.js").UnavailableExit

/** A function or method definition: a value carrying its signature. */
export interface Definition<Sg extends Signature> {
  readonly name: Sg["name"]
  readonly owner: Sg["owner"]
  readonly description?: string
  readonly meta?: Meta.Signature & Meta.Function
  readonly schemas: Schemas
  readonly [SIG]?: Sg
}
/** A function: a definition you can describe calls to. */
export interface Fn<Sg extends Signature> extends Definition<Sg> {
  readonly kind: "function"
  /** Whether a call cut by a crash mid-run may run again (decision 815, provisional name): "safe" (none: the default)
   *  reruns it; "unsafe" answers its retry `Unavailable` `Unconfirmed`, never a second run. */
  readonly replay?: Replay
}
/** A function's retry after a crash mid-run (decision 815, after Durable Pi's tools): "safe" runs it again, "unsafe"
 *  never does (the provider records that its key started before the run begins). */
export type Replay = "safe" | "unsafe"
/** Whether a function's calls are unsafe to repeat (`replay: "unsafe"`). */
export const unsafeToRepeat = (d: { readonly replay?: unknown } | undefined): boolean => d?.replay === "unsafe"
export type SignatureOf<D> = D extends Definition<infer Sg> ? Sg : never

/** An argument, result or constructor is declared as a Schema, as a record of
 *  named fields (shorthand for a Struct), or omitted (none: void). */
// (Schemas that need no services to decode or encode: values cross the wire, the store and the log
// synchronously, so one that reads a service would fail every call)
export type PureSchema = Schema.Top & { readonly DecodingServices: never; readonly EncodingServices: never }
export type SchemaLike = PureSchema | { readonly [x: string]: PureSchema }
export type TypeOfLike<X> = [X] extends [undefined] ? void : X extends Schema.Top ? X["Type"] : X extends Schema.Struct.Fields ? Schema.Struct<X>["Type"] : void
// (a part branded at its top is marked, so the run time reads it as TypeScript reads the brand: `brandMarked`)
export const schemaOfLike = (x: SchemaLike | undefined): Schema.Top => {
  if (x === undefined) return Schema.Void
  // (fields written with a key `__proto__` in an object literal (`{ __proto__: Schema.String, a: … }`) hold no such
  // field: the literal sets the record's prototype, a Schema, so the record read as that Schema, its fields dropped,
  // while the types read a struct; refused, adversarial pass 121)
  // (a Schema itself is a function, a class too: only a plain record is fields)
  if (typeof x === "object" && x !== null && Object.getPrototypeOf(x) !== Object.prototype && Object.getPrototypeOf(x) !== null && Schema.isSchema(Object.getPrototypeOf(x)))
    throw new Error("a record of fields written with a key __proto__ sets the record's prototype (an object literal holds no field under it): give the field another name")
  return Schema.isSchema(x) ? brandMarked(x) : Schema.Struct(x as Schema.Struct.Fields)
}

/** What a signature is declared with: a plain record. Missing parts default
 *  to: no argument (void), result void, error never (cannot fail), no
 *  emits, no receives. */
export interface SignatureSpec {
  readonly description?: string
  /** Provider-specific metadata (extend `Meta.Signature` by declaration merging). */
  readonly meta?: Meta.Signature
  readonly argument?: SchemaLike
  readonly result?: SchemaLike
  readonly error?: PureSchema
  readonly emits?: PureSchema
  readonly receives?: PureSchema
}
/** What a function is declared with: a signature, whose metadata may also be a function's only. */
export interface FunctionSpec extends SignatureSpec {
  /** Provider-specific metadata (extend `Meta.Signature`, or `Meta.Function` for a function's only). */
  readonly meta?: Meta.Signature & Meta.Function
  /** Whether a call cut by a crash mid-run may run again: "safe" (the default) or "unsafe" (decision 815, provisional
   *  name; see `Fn.replay`). */
  readonly replay?: Replay
}
/** Keys a spec may not have: a misspelled key is an error, not ignored. */
/** `S`, with any key `Shape` does not have marked as an error that names it. */
export type Exact<S, Shape> = S & { readonly [K in Exclude<keyof S, keyof Shape>]: `"${K & string}" is not a key here (a misspelling?)` }
type Part<S, K extends string, D> = S extends { readonly [P in K]: infer X extends Schema.Top } ? X["Type"] : D
/** The signature a spec declares. */
/**
 * The signature a spec declares, built from its parts' types: the spec itself (its description,
 * how a part is spelled) is no type argument of the result, so two definitions are compared by
 * what they mean, and TypeScript's variance shortcut on an alias over the spec (which could call
 * two specs differing in their error related) never applies.
 */
export type SigOf<N extends string, O extends string, S> = Sig<N, O, ArgOf<S>, ResultOf<S>, ErrorOf<S>, EmitsOf<S>, ReceivesOf<S>>
// (where a signature is built, write `Sig<…, ArgOf<S>, …>` itself: an alias over the spec would
// keep the spec as its type argument, and TypeScript compares instances of one alias by those)
export type ArgOf<S> = S extends { readonly argument: infer A } ? TypeOfLike<A> : void
export type ResultOf<S> = S extends { readonly result: infer R } ? TypeOfLike<R> : void
export type ErrorOf<S> = Part<S, "error", never>
export type EmitsOf<S> = Part<S, "emits", never>
export type ReceivesOf<S> = Part<S, "receives", never>
/** What a signature is: its kind, or (a signature without one, written by hand or known only at
 *  runtime) a function if its owner may be "", else a method. Decided on a generic name, as the kind is
 *  a literal every definition fixes. */
export type KindOf<Sg> = Sg extends { readonly kind?: infer K; readonly owner: infer O }
  ? (unknown extends K ? ("" extends O ? "function" : "method") : [K] extends [undefined] ? ("" extends O ? "function" : "method") : Exclude<K, undefined>) : never
/** Whether a signature is an actor's method (its requests name their actor). */
export type IsMethod<Sg> = [KindOf<Sg>] extends ["method"] ? true : false
/** The kinds of signatures. */
export type SigKind = "function" | "method" | "create" | "core"
/** A signature from its parts. */
export interface Sig<N extends string, O extends string, A, R, E, Y, Rc, K extends SigKind = "function"> {
  readonly name: N; readonly owner: O
  /** what the signature is, as a type (declared only): a user's function, an actor's method, or one of
   *  Shem's own (a creation, a timer). Requirements are told apart by it, not by names a helper may leave generic. */
  readonly kind?: K
  readonly argument: A; readonly result: R; readonly error: E
  readonly emits: Y; readonly receives: Rc
}
export const schemasOf = (s: SignatureSpec, where = "define"): Schemas => {
  const schemas: Schemas = {
    argument: schemaOfLike(s.argument),
    result: schemaOfLike(s.result),
    error: neverOf(s.error),
    emits: neverOf(s.emits),
    receives: neverOf(s.receives)
  }
  // (a part whose values cannot cross JSON exactly is refused here, not corrupted on the wire: json.ts)
  for (const [part, schema] of Object.entries(schemas)) checkJson(`${where}: the ${part}`, schema)
  return schemas
}
/** A part left out, or typed never by a Schema whose AST says so other than `Never` (an empty union, a union of
 *  empty ones, an empty enum, a suspension of one): `Schema.Never`, which every runtime reads as no error, no
 *  elements, nothing received, as the types read it (decisions 249, 250). */
const neverOf = (x: PureSchema | undefined): PureSchema => {
  if (x === undefined) return Schema.Never
  const marked = brandMarked(x)
  return emptyAst(marked.ast as never) ? Schema.Never : marked
}
type AstLike = { readonly _tag: string; readonly types?: ReadonlyArray<AstLike>; readonly enums?: ReadonlyArray<unknown>; readonly thunk?: () => AstLike; readonly parts?: ReadonlyArray<AstLike>; readonly annotations?: { readonly [k: string]: unknown } | undefined }
/** The annotation `define` puts on a part whose own Schema is branded (`Schema.brand` keeps its AST, so the brand
 *  is otherwise TypeScript's alone): the predicates below read its null and undefined as never and its void as no
 *  void member, as TypeScript reads `null & Brand`, `undefined & Brand` and `void & Brand`. */
export const BRANDED = "~shem/branded"
const brandedAst = (a: AstLike) => a.annotations?.[BRANDED] === true
/** Whether a Schema is branded at its top (`Schema.brand` wraps the very AST it brands, under an identifier). */
export const isBranded = (s: unknown): boolean => {
  for (let x = s as { readonly identifier?: unknown; readonly schema?: unknown; readonly ast?: unknown } | undefined, n = 0; x && n < 32; n++) {
    const inner = x.schema as { readonly ast?: unknown } | undefined
    if (typeof x.identifier === "string" && inner !== undefined && inner !== x && inner.ast === x.ast) return true
    x = inner !== x ? inner as never : undefined
  }
  return false
}
/** A part as the predicates read it: one branded at its top marked so (its AST copied, annotated). */
export const brandMarked = <S extends Schema.Top>(s: S): S =>
  isBranded(s) ? (s as unknown as { annotate: (a: object) => S }).annotate({ [BRANDED]: true }) : s
const forced = (a: AstLike): AstLike | undefined => {
  if (a.thunk === undefined) return undefined
  try { return a.thunk() } catch { return undefined }
}
/** Whether an AST is void as the types read it: `Schema.Void` (with `undefined` too, when `orUndefined`), or a
 *  union of such beside members with no values, or a suspension of one (decision 253). A brand (`branded`, or the
 *  part's mark) makes undefined never and keeps void voidish. A recursion met again on its own path adds nothing
 *  (`R = A | R` reads as A): `emptyAst` reads it as empty, so a union's every-member test passes over it. */
export const voidAst = (a: AstLike, orUndefined: boolean, path: ReadonlyArray<AstLike> = [], branded = false): boolean => {
  if (path.includes(a)) return false
  const on = [...path, a]
  const b = branded || brandedAst(a)
  switch (a._tag) {
    case "Void": return true
    case "Undefined": return orUndefined && !b
    // (some member void, the others void, undefined or empty: `void | undefined` is void as a result too, as
    // `succeed()` takes no argument for it; `undefined` alone is not, decision 254)
    case "Union": return (a.types ?? []).some((t) => voidAst(t, orUndefined, on, b)) && (a.types ?? []).every((t) => voidAst(t, true, on, b) || emptyAst(t, on, b))
    case "Suspend": { const inner = forced(a); return inner !== undefined && voidAst(inner, orUndefined, on, b) }
    default: return false
  }
}
/** Whether an AST has a void member (itself void, a union with one, a suspension of one): where the types let its
 *  value be left out (a parameter whose type has a void member is optional), so a result so typed ends by itself
 *  and an argument so typed may be sent as no body (decision 255). A branded void is none (`void & Brand` is no
 *  void member). */
export const voidMember = (a: AstLike, path: ReadonlyArray<AstLike> = [], branded = false): boolean => {
  if (path.includes(a)) return false
  const on = [...path, a]
  const b = branded || brandedAst(a)
  switch (a._tag) {
    case "Void": return !b
    case "Union": return (a.types ?? []).some((t) => voidMember(t, on, b))
    case "Suspend": { const inner = forced(a); return inner !== undefined && voidMember(inner, on, b) }
    default: return false
  }
}
/** Whether an AST has no values, as the types read it, as far as its shape tells. A recursion met again on its own
 *  path adds no values (`R = Never | R` is never; its siblings are each read whole, decision 251); a suspension
 *  that cannot be forced yet (one over a Schema declared later) has values, and is not forced again later: the
 *  guide's limit. Branded, null and undefined have none (`null & Brand` is never). */
export const emptyAst = (a: AstLike, path: ReadonlyArray<AstLike> = [], branded = false): boolean => {
  if (path.includes(a)) return true
  const on = [...path, a]
  const b = branded || brandedAst(a)
  switch (a._tag) {
    case "Never": return true
    case "Null": case "Undefined": return b
    case "Union": return (a.types ?? []).every((t) => emptyAst(t, on, b))
    case "Enum": return (a.enums ?? []).length === 0
    // (a template with a part that has no values has none: `a${never}` is never, decision 252)
    case "TemplateLiteral": return (a.parts ?? []).some((p) => emptyAst(p, on))
    case "Suspend": { const inner = forced(a); return inner !== undefined && emptyAst(inner, on, b) }
    default: return false
  }
}

/** The closest of `known` to `key`, if it is near (an edit distance of at most 2, or a third of its length). */
const nearest = (key: string, known: ReadonlyArray<string>): string | undefined => {
  const distance = (a: string, b: string): number => {
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
    for (let i = 1; i <= a.length; i++) {
      const row = [i]
      for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = row
    }
    return prev[b.length]!
  }
  let best: string | undefined, d = Infinity
  for (const k of known) { const x = distance(key.toLowerCase(), k.toLowerCase()); if (x < d) { d = x; best = k } }
  return best !== undefined && d <= Math.max(2, Math.floor(key.length / 3)) ? best : undefined
}
/**
 * Refuse an options object's keys that are not among `known`, naming each (and the key it is likely a
 * misspelling of): a misspelled key in a variable passes TypeScript's excess-key check and would be silently
 * ignored, as decision 263 refuses a reaction's (adversarial pass 102).
 */
export const refuseUnknownKeys = (where: string, options: unknown, known: ReadonlyArray<string>): void => {
  if (options === null || typeof options !== "object") return
  const unknown = Object.keys(options).filter((k) => !known.includes(k))
  if (unknown.length === 0) return
  const named = unknown.map((k) => { const n = nearest(k, known); return `"${k}"${n ? ` (did you mean "${n}"?)` : ""}` })
  throw new Error(`${where}: ${named.join(", ")} ${unknown.length > 1 ? "are not options" : "is not an option"}; the options are ${known.map((k) => `"${k}"`).join(", ")}`)
}
/** Whether a name has a URL spelling: a lone surrogate has no UTF-8, so `encodeURIComponent` throws on it, and no
 *  request can name it (adversarial pass 102). */
export const urlSpelled = (name: string): boolean => { try { encodeURIComponent(name); return true } catch { return false } }
/**
 * Declare a function:
 *
 *     const Price = Fn.define("price", { argument: { item: Schema.String }, result: Schema.Number })
 */
export function define<const N extends `shem.${string}` | `create:${string}`, const S extends FunctionSpec>(name: N, spec: Exact<S, FunctionSpec>): ReservedName<N>
export function define<const N extends string, const S extends FunctionSpec>(name: N, spec: Exact<S, FunctionSpec>): Fn<Sig<N, "", ArgOf<S>, ResultOf<S>, ErrorOf<S>, EmitsOf<S>, ReceivesOf<S>>>
export function define(name: string, spec: SignatureSpec): unknown {
  if (/^(shem\.|create:)/.test(name)) throw new Error(`Fn.define: the name ${name} is reserved (shem. names Shem's own functions; create: an actor creation)`)
  if (name === "" || name === "." || name === "..") throw new Error(`Fn.define: a function's name may not be "${name}" (a URL path cannot carry it)`)
  if (!urlSpelled(name)) throw new Error(`Fn.define: a function's name may not hold a lone surrogate (${JSON.stringify(name)}): it has no UTF-8, so a URL path cannot carry it`)
  // (decision 815: whether a call cut by a crash mid-run may run again; anything but its two values is refused by name)
  const replay = (spec as FunctionSpec).replay
  if (replay !== undefined && replay !== "safe" && replay !== "unsafe") throw new Error(`Fn.define("${name}"): replay is ${JSON.stringify(replay)}; it is "safe" (a call cut by a crash runs again, the default) or "unsafe" (it never runs again: its retry is Unconfirmed)`)
  const { replay: _r, ...rest } = spec as FunctionSpec
  void _r
  const d = defineCore(name, rest as never) as object
  return (replay === undefined ? d : { ...d, replay }) as never
}
/** Names Shem keeps: `shem.` for its own functions (timers), `create:` for creations. */
// (an overload for reserved names, which gives no function: a generic helper's name, `price.${string}`
// say, cannot match it, so it gets the function)
export interface ReservedName<N extends string> { readonly "this name is reserved (shem. and create: are Shem's)": N }
/** `define` without the reserved-name check: Shem's own functions (`shem.sleep`). */
export const defineCore = <const N extends string, const S extends SignatureSpec>(name: N, spec: Exact<S, SignatureSpec>): Fn<Sig<N, "", ArgOf<S>, ResultOf<S>, ErrorOf<S>, EmitsOf<S>, ReceivesOf<S>, "core">> => ({
  kind: "function", name, owner: "", schemas: schemasOf(spec, `Fn.define("${name}")`),
  ...(spec.description ? { description: spec.description } : {}),
  ...(spec.meta ? { meta: spec.meta } : {})
}) as never

export const isDefinition = (x: unknown): x is Definition<Signature> =>
  (typeof x === "object" || typeof x === "function") && x !== null && "schemas" in x && "owner" in x && "name" in x

/** A type carried by a value, for declaring what a child actor uses from its ancestors. */
export interface Token<T> { readonly _t?: T }
/** The type of a callee's handle on invocations of `d`. */
export const incoming = <Sg extends Signature>(_d: Definition<Sg>): Token<Incoming<Sg>> => ({})
/** The type of a caller's handle on invocations of `d`. */
export const outgoing = <Sg extends Signature>(_d: Definition<Sg>): Token<Outgoing<Sg>> => ({})

