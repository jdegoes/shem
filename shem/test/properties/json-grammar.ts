/**
 * Property suite: a grammar-wide JSON round trip. Passes 95–98 each found a
 * union-over-JSON bug in a Schema shape the other generators did not make;
 * decision 281 made every encode check its own round trip
 * (`JsonRoundTripError`) and `checkJson` refuse what cannot cross. This
 * suite generates Schemas from a grammar of every Effect Schema AST node
 * kind Shem's JSON handles, bounded in depth and size:
 *
 * - primitives (String, Number, Finite, Int, Boolean, BigInt, Symbol),
 *   literals (string, number, boolean, bigint), template literals, enums;
 * - structs (required, `optionalKey` and `optional` keys), records (string,
 *   template and literal keys), tuples (optional elements, a rest, elements
 *   after it), arrays and non-empty arrays;
 * - unions (nested, through `Schema.suspend`, recursive trees of structs
 *   and of classes);
 * - `Schema.Class` and `Schema.TaggedClass` (tags shared with Effect's own
 *   JSON: `Some`, `Success`);
 * - declarations: `Date`, `Option`, `Result`, `Exit`, `ReadonlyMap`,
 *   `ReadonlySet`, `Duration`, `BigDecimal`, `Uint8Array`, `URL`;
 * - encodings: `encodeKeys`, `fromJsonString`, `NumberFromString`, a
 *   transformation (a value carried as `{ wrapped }`);
 * - checks (`isMinLength` on strings and arrays, `isGreaterThan`) and
 *   brands;
 * - `Null`, `Undefined`, `Void`, `Unknown`, `Json`, `NullOr`,
 *   `UndefinedOr`, `NullishOr`.
 *
 * For each Schema S, either `checkJson` refuses it (counted by reason), or
 * for values v from S's own arbitrary, `fromJson(S, JSON text of
 * toJson(S, v))` is v under decision 281's equality (prototype, own keys,
 * dates, maps, sets, `Equal`; -0 as 0, an undefined key as one left out),
 * and the value read back writes again to JSON that reads back as v too.
 * The guarantee is that equality, not the same text: two values equal under
 * it (`{ value: undefined }` and `{}`) may be written differently, so the
 * JSON written again may be spelled otherwise (a union whose earlier member
 * takes any value, `Wrap(Unknown)`, writes `{}` as `{"wrapped":{}}`, where
 * `{ value: undefined }` went as `{}` through a struct member; adversarial
 * pass 101). Such respellings are counted. A `JsonRoundTripError`
 * at encode is a refusal, counted apart; where Effect's own JSON codec
 * (`Schema.toCodecJson`) carries the same value exactly, it is counted as a
 * possible over-refusal and listed for checking by hand. An encode that
 * Effect's own codec refuses too (a non-JSON `Unknown`, an unregistered
 * symbol) is Effect's refusal, counted apart. Anything else is a failure.
 *
 * A second property takes a sample of accepted Schemas and values through
 * every provider path, as the arrivals suite does: memory, SQLite (a state
 * read back after a restart), TestRuntime (the state replayed from its
 * log), `Http.handler`, `Http.provider`, a native harness's tool,
 * `Fn.toolkit` and `Mcp.serve` → `Mcp.tools`: each path gives the value
 * back, or refuses it (never garbles it).
 *
 * Node v26.0.0's `JSON.parse` misreads a one-character escaped key after
 * parsing `{"\\":…}` (decision 280): a case whose JSON value reads back
 * through `fromJson` exactly but not through JSON text, where the text
 * itself does not parse back to the JSON value, is that and is dropped
 * (counted).
 *
 * Environment: `SHEM_PROPERTY_RUNS`, `SHEM_PROPERTY_SEED` (./common.ts);
 * `SHEM_PROPERTY_DEBUG` prints each refusal on stderr.
 */
import { Arbitrary, Effect, Equal, Exit, Layer, Schema, SchemaTransformation, Stream } from "effect"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpTest from "effect/ai/McpTest"
import * as Ch from "effect/Channel"
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { Actor, Fn, Harness, Http, Mcp, Model, ShemProvider, TestRuntime } from "../../src/shem/index.js"
import { checkJson, fromJson, JsonRoundTripError, toJson } from "../../src/shem/internal/json.js"
import { takesNothingOf, wrapsValue } from "../../src/shem/internal/tools.js"
import type { Failure, Known } from "./common.js"
import { elementOf, fail, finish, int, oneOf, property, runs, seed, show } from "./common.js"

// ---------------------------------------------------------------- the grammar

type Key = "k0" | "k1" | "_tag" | "value"
type Opt = "required" | "optionalKey" | "optional"
type Field = { readonly k: Key; readonly g: G; readonly opt: Opt }
type Prim = "String" | "Number" | "Finite" | "Int" | "Boolean" | "BigInt" | "Symbol" | "Null" | "Undefined" | "Void" | "Unknown" | "Json"
type Leaf = "Date" | "Duration" | "BigDecimal" | "Uint8Array" | "URL" | "NumberFromString"
type Tag = "A" | "B" | "Some" | "Success"
export type G =
  | { readonly t: "Prim"; readonly k: Prim }
  | { readonly t: "Lit"; readonly v: string | number | boolean | bigint }
  | { readonly t: "Lits"; readonly vs: ReadonlyArray<string | number | boolean> }
  | { readonly t: "Tpl"; readonly which: 0 | 1 | 2 }
  | { readonly t: "Enum"; readonly which: 0 | 1 }
  | { readonly t: "Leaf"; readonly k: Leaf }
  | { readonly t: "Struct"; readonly fields: ReadonlyArray<Field> }
  | { readonly t: "Record"; readonly key: "String" | "Tpl" | "Lits"; readonly value: G }
  | { readonly t: "Tuple"; readonly elements: ReadonlyArray<G>; readonly optional: ReadonlyArray<G>; readonly rest?: { readonly rest: G; readonly post: ReadonlyArray<G> } }
  | { readonly t: "Array"; readonly inner: G; readonly nonEmpty: boolean }
  | { readonly t: "Union"; readonly members: ReadonlyArray<G> }
  | { readonly t: "Suspend"; readonly inner: G }
  | { readonly t: "Tree"; readonly base: G; readonly kind: "Struct" | "Class" }
  | { readonly t: "Class"; readonly fields: ReadonlyArray<Field>; readonly tag?: Tag }
  | { readonly t: "Option" | "Set"; readonly inner: G }
  | { readonly t: "Result" | "Exit" | "Map"; readonly a: G; readonly b: G }
  | { readonly t: "EncodeKeys"; readonly fields: ReadonlyArray<Field> }
  | { readonly t: "FromJsonString" | "Wrap" | "Brand" | "NullOr" | "UndefinedOr" | "NullishOr"; readonly inner: G }
  | { readonly t: "MinLength"; readonly inner?: G }
  | { readonly t: "GreaterThan" }

/** A client whose calls run in a context: each call, and each trigger, provided with it (decision 340). */
const calledIn = (within: <A, E>(e: Effect.Effect<A, E, any>) => Effect.Effect<A, E>, client: any) =>
  Object.assign((...a: Array<unknown>) => within(client(...a)), client.trigger ? { trigger: (...a: Array<unknown>) => within(client.trigger(...a)) } : {})
const prims: ReadonlyArray<Prim> = ["String", "Finite", "Number", "Int", "Boolean", "BigInt", "Null", "Undefined", "Void", "Unknown", "Json", "Symbol"]
const leafG: Arbitrary.Arbitrary<G> = oneOf<G>(
  Arbitrary.map(elementOf(prims), (k): G => ({ t: "Prim", k })),
  Arbitrary.map(elementOf<string | number | boolean | bigint>(["a", 1, true, "Some", 0, 5n]), (v): G => ({ t: "Lit", v })),
  Arbitrary.map(Arbitrary.array(elementOf<string | number | boolean>(["a", "b", 1, false]), { minLength: 1, maxLength: 3 }), (vs): G => ({ t: "Lits", vs: [...new Set(vs)] })),
  Arbitrary.map(elementOf([0, 1, 2] as const), (which): G => ({ t: "Tpl", which })),
  Arbitrary.map(elementOf([0, 1] as const), (which): G => ({ t: "Enum", which })),
  Arbitrary.map(elementOf<Leaf>(["Date", "Duration", "BigDecimal", "Uint8Array", "URL", "NumberFromString"]), (k): G => ({ t: "Leaf", k })),
  Arbitrary.Constant<G>({ t: "GreaterThan" }),
  Arbitrary.Constant<G>({ t: "MinLength" }))
const fieldsOf = (sub: Arbitrary.Arbitrary<G>): Arbitrary.Arbitrary<ReadonlyArray<Field>> =>
  Arbitrary.map(Arbitrary.array(Arbitrary.all({ k: elementOf<Key>(["k0", "k1", "_tag", "value"]), g: sub, opt: elementOf<Opt>(["required", "optionalKey", "optional"]) }), { minLength: 1, maxLength: 3 }),
    (fs) => [...new Map(fs.map((f) => [f.k, f])).values()])

/** Generated grammar terms, at most `depth` constructors deep. */
export const grammar = (depth: number): Arbitrary.Arbitrary<G> => {
  if (depth <= 0) return leafG
  const sub = grammar(depth - 1)
  const wrap = (t: "FromJsonString" | "Wrap" | "Brand" | "NullOr" | "UndefinedOr" | "NullishOr" | "Option" | "Set" | "Suspend") => Arbitrary.map(sub, (inner): G => ({ t, inner } as G))
  const pair = (t: "Result" | "Exit" | "Map") => Arbitrary.map(Arbitrary.all([sub, sub]), ([a, b]): G => ({ t, a, b }))
  return oneOf<G>(leafG, leafG,
    Arbitrary.map(fieldsOf(sub), (fields): G => ({ t: "Struct", fields })),
    Arbitrary.map(Arbitrary.array(sub, { minLength: 2, maxLength: 3 }), (members): G => ({ t: "Union", members })),
    Arbitrary.map(Arbitrary.array(sub, { minLength: 2, maxLength: 3 }), (members): G => ({ t: "Union", members })),
    Arbitrary.map(Arbitrary.all([elementOf(["String", "Tpl", "Lits"] as const), sub]), ([key, value]): G => ({ t: "Record", key, value })),
    Arbitrary.map(Arbitrary.all([Arbitrary.array(sub, { maxLength: 2 }), Arbitrary.array(sub, { maxLength: 1 }), int(0, 2), sub, Arbitrary.array(sub, { maxLength: 1 })]),
      ([elements, optional, r, rest, post]): G => ({ t: "Tuple", elements, optional, ...(r === 0 ? {} : { rest: { rest, post: optional.length > 0 || r === 1 ? [] : post } }) })),
    Arbitrary.map(Arbitrary.all([sub, elementOf([false, true])]), ([inner, nonEmpty]): G => ({ t: "Array", inner, nonEmpty })),
    wrap("Suspend"),
    Arbitrary.map(Arbitrary.all([sub, elementOf(["Struct", "Class"] as const)]), ([base, kind]): G => ({ t: "Tree", base, kind })),
    Arbitrary.map(fieldsOf(sub), (fields): G => ({ t: "Class", fields: fields.filter((f) => f.k !== "_tag") })),
    Arbitrary.map(Arbitrary.all([fieldsOf(sub), elementOf<Tag>(["A", "B", "Some", "Success"])]), ([fields, tag]): G => ({ t: "Class", fields: fields.filter((f) => f.k !== "_tag"), tag })),
    wrap("Option"), wrap("Set"), pair("Result"), pair("Exit"), pair("Map"),
    Arbitrary.map(fieldsOf(sub), (fields): G => ({ t: "EncodeKeys", fields })),
    wrap("FromJsonString"), wrap("Wrap"), wrap("Brand"), wrap("NullOr"), wrap("UndefinedOr"), wrap("NullishOr"),
    Arbitrary.map(sub, (inner): G => ({ t: "MinLength", inner })))
}

// ---------------------------------------------------------------- showing and building

const showField = (f: Field) => `${f.k}${f.opt === "required" ? "" : f.opt === "optionalKey" ? "?" : "?:undefined|"}: ${showG(f.g)}`
const tpls = ["`a${string}`", "`${number}-x`", "`${\"a\"|\"b\"}${number}`"]
export const showG = (g: G): string => {
  switch (g.t) {
    case "Prim": return g.k
    case "Lit": return typeof g.v === "bigint" ? `Literal(${g.v}n)` : `Literal(${JSON.stringify(g.v)})`
    case "Lits": return `Literals(${JSON.stringify(g.vs)})`
    case "Tpl": return `TemplateLiteral(${tpls[g.which]})`
    case "Enum": return g.which === 0 ? `Enum({A:"a",B:1})` : `Enum({X:"x"})`
    case "Leaf": return g.k
    case "Struct": return `Struct({ ${g.fields.map(showField).join(", ")} })`
    case "Record": return `Record(${g.key === "String" ? "String" : g.key === "Tpl" ? "`k${string}`" : `Literals(["a","b"])`}, ${showG(g.value)})`
    case "Tuple": return `Tuple([${[...g.elements.map(showG), ...g.optional.map((x) => `${showG(x)}?`)].join(", ")}]${g.rest ? `, rest [...${showG(g.rest.rest)}${g.rest.post.map((x) => `, ${showG(x)}`).join("")}]` : ""})`
    case "Array": return `${g.nonEmpty ? "NonEmptyArray" : "Array"}(${showG(g.inner)})`
    case "Union": return `Union([${g.members.map(showG).join(", ")}])`
    case "Suspend": return `suspend(${showG(g.inner)})`
    case "Tree": return `Tree${g.kind}(R = ${g.kind === "Struct" ? `Union([${showG(g.base)}, Struct({ kids: Array(suspend(R)) })])` : `Class({ v: ${showG(g.base)}, kids: Array(Union([suspend(R), ${showG(g.base)}])) })`})`
    case "Class": return `${g.tag ? `TaggedClass(${g.tag}, ` : "Class("}{ ${g.fields.map(showField).join(", ")} })`
    case "Option": case "Set": return `${g.t === "Set" ? "ReadonlySet" : "Option"}(${showG(g.inner)})`
    case "Result": case "Exit": case "Map": return `${g.t === "Map" ? "ReadonlyMap" : g.t}(${showG(g.a)}, ${showG(g.b)}${g.t === "Exit" ? ", String" : ""})`
    case "EncodeKeys": return `Struct({ ${g.fields.map(showField).join(", ")} }).encodeKeys(k0→x0, _tag→t)`
    case "FromJsonString": case "Wrap": case "NullOr": case "UndefinedOr": case "NullishOr": return `${g.t}(${showG(g.inner)})`
    case "Brand": return `${showG(g.inner)}.brand`
    case "MinLength": return g.inner === undefined ? "String.minLength(2)" : `Array(${showG(g.inner)}).minLength(2)`
    case "GreaterThan": return "Finite.greaterThan(3)"
  }
}

let classes = 0
const built = new WeakMap<G, Schema.Top>()
const fieldsSchema = (fields: ReadonlyArray<Field>) => Object.fromEntries(fields.map((f) => {
  const s = build(f.g)
  return [f.k, f.opt === "required" ? s : f.opt === "optionalKey" ? Schema.optionalKey(s as never) : Schema.optional(s as never)]
}))
/** The Schema of a grammar term (one per term object: a class is made once, so its values are its instances). */
export const build = (g: G): Schema.Top => {
  const hit = built.get(g)
  if (hit) return hit
  const S = Schema as unknown as Record<string, (...a: Array<any>) => any>
  let out: Schema.Top
  switch (g.t) {
    case "Prim": out = (Schema as unknown as Record<string, Schema.Top>)[g.k]!; break
    case "Lit": out = Schema.Literal(g.v as never); break
    case "Lits": out = Schema.Literals(g.vs as never); break
    case "Tpl": out = g.which === 0 ? Schema.TemplateLiteral(["a", Schema.String]) : g.which === 1 ? Schema.TemplateLiteral([Schema.Number, "-x"]) : Schema.TemplateLiteral([Schema.Literals(["a", "b"]), Schema.Number]); break
    case "Enum": out = g.which === 0 ? Schema.Enum({ A: "a", B: 1 } as const) : Schema.Enum({ X: "x" } as const); break
    case "Leaf": out = g.k === "Date" ? Schema.Date : g.k === "Duration" ? Schema.Duration : g.k === "BigDecimal" ? Schema.BigDecimal : g.k === "Uint8Array" ? Schema.Uint8Array : g.k === "URL" ? Schema.URL : Schema.NumberFromString; break
    case "Struct": out = Schema.Struct(fieldsSchema(g.fields) as never); break
    case "Record": out = Schema.Record((g.key === "String" ? Schema.String : g.key === "Tpl" ? Schema.TemplateLiteral(["k", Schema.String]) : Schema.Literals(["a", "b"])) as never, build(g.value) as never); break
    case "Tuple": {
      const t = Schema.Tuple([...g.elements.map(build), ...g.optional.map((x) => Schema.optionalKey(build(x) as never))] as never)
      out = g.rest ? Schema.TupleWithRest(t as never, [build(g.rest.rest), ...g.rest.post.map(build)] as never) : t
      break
    }
    case "Array": out = g.nonEmpty ? Schema.NonEmptyArray(build(g.inner) as never) : Schema.Array(build(g.inner) as never); break
    case "Union": out = Schema.Union(g.members.map(build) as never); break
    case "Suspend": { const inner = build(g.inner); out = Schema.suspend(() => inner as never); break }
    case "Tree": {
      let self: Schema.Top | undefined
      const base = build(g.base)
      if (g.kind === "Struct") {
        self = Schema.Union([base, Schema.Struct({ kids: Schema.Array(Schema.suspend((): Schema.Codec<unknown> => self as never)) })] as never)
      } else {
        const n = ++classes
        self = class extends Schema.Class<unknown>(`GTree${n}`)({ v: base as never, kids: Schema.Array(Schema.Union([Schema.suspend((): Schema.Codec<unknown> => self as never), base] as never)) }) {} as never
      }
      out = self!
      break
    }
    case "Class": {
      const n = ++classes
      out = g.tag ? class extends Schema.TaggedClass<unknown>(`GTagged${n}`)(g.tag, fieldsSchema(g.fields) as any) {} as never
        : class extends Schema.Class<unknown>(`GClass${n}`)(fieldsSchema(g.fields) as any) {} as never
      break
    }
    case "Option": out = Schema.Option(build(g.inner) as never); break
    case "Set": out = Schema.ReadonlySet(build(g.inner) as never); break
    case "Result": out = Schema.Result(build(g.a) as never, build(g.b) as never); break
    case "Exit": out = Schema.Exit(build(g.a) as never, build(g.b) as never, Schema.String); break
    case "Map": out = Schema.ReadonlyMap(build(g.a) as never, build(g.b) as never); break
    case "EncodeKeys": {
      const names = new Set(g.fields.map((f) => f.k))
      const mapping = Object.fromEntries([["k0", "x0"], ["_tag", "t"]].filter(([k]) => names.has(k as Key)))
      out = S.Struct!(fieldsSchema(g.fields)).pipe(Schema.encodeKeys(mapping as never))
      break
    }
    case "FromJsonString": out = Schema.fromJsonString(build(g.inner) as never); break
    case "Wrap": {
      const inner = build(g.inner)
      out = Schema.Struct({ wrapped: inner as never }).pipe(Schema.decodeTo(Schema.toType(inner as never) as never, SchemaTransformation.transform({
        decode: (o: { readonly wrapped: unknown }) => o.wrapped, encode: (x: unknown) => ({ wrapped: x })
      }) as never)) as never
      break
    }
    case "Brand": out = (build(g.inner) as unknown as { pipe: (f: unknown) => Schema.Top }).pipe(Schema.brand("B")); break
    case "NullOr": out = Schema.NullOr(build(g.inner) as never); break
    case "UndefinedOr": out = Schema.UndefinedOr(build(g.inner) as never); break
    case "NullishOr": out = Schema.NullishOr(build(g.inner) as never); break
    case "MinLength": out = g.inner === undefined ? Schema.String.check(Schema.isMinLength(2)) : Schema.Array(build(g.inner) as never).check(Schema.isMinLength(2)) as never; break
    case "GreaterThan": out = Schema.Finite.check(Schema.isGreaterThan(3)); break
  }
  built.set(g, out)
  return out
}

// ---------------------------------------------------------------- decision 281's equality (copied from json.ts, where it is not exported)

const takenAsObject = (v: unknown): boolean => {
  const p = Object.getPrototypeOf(v)
  if (p === Object.prototype || p === null) return true
  if (Object.prototype.toString.call(v) !== "[object Object]" || Equal.isEqual(v)) return false
  const ctor = (p as { readonly constructor?: unknown }).constructor
  return !(typeof ctor === "function" && Schema.isSchema(ctor))
}
const tagOf = (v: object): string => Object.prototype.toString.call(v)
const definiteKeys = (v: object): ReadonlyArray<string> => Object.keys(v).filter((k) => (v as Record<string, unknown>)[k] !== undefined)
/** Where `b` (read back) differs from `a` (written), as json.ts's `differs` reads it. */
export const differs = (a: unknown, b: unknown, path = "", seen: WeakMap<object, unknown> = new WeakMap()): { readonly path: string; readonly a: unknown; readonly b: unknown } | undefined => {
  const here = { path, a, b }
  if (Object.is(a, b) || (typeof a === "number" && typeof b === "number" && (a === b || (Number.isNaN(a) && Number.isNaN(b))))) return undefined
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return here
  if (seen.get(a) === b) return undefined
  seen.set(a, b)
  const at = (k: string | number) => `${path}${typeof k === "number" ? `[${k}]` : /^[A-Za-z_$][\w$]*$/.test(k) ? `.${k}` : `[${JSON.stringify(k)}]`}`
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return here
    for (let i = 0; i < a.length; i++) { const d = differs(a[i], b[i], at(i), seen); if (d) return d }
    return undefined
  }
  const ta = tagOf(a), pa = Object.getPrototypeOf(a), pb = Object.getPrototypeOf(b)
  const plainB = pb === null || pb === Object.prototype
  if (pa !== pb && !(plainB && takenAsObject(a) && (pa === null || pa === Object.prototype || tagOf(b) === "[object Object]"))) return here
  if (ta !== tagOf(b)) return here
  switch (ta) {
    case "[object Date]": { const x = (a as Date).getTime(), y = (b as Date).getTime(); return x === y || (Number.isNaN(x) && Number.isNaN(y)) ? undefined : here }
    case "[object RegExp]": return (a as RegExp).source === (b as RegExp).source && (a as RegExp).flags === (b as RegExp).flags ? undefined : here
    case "[object URL]": return String(a) === String(b) ? undefined : here
    case "[object Map]": case "[object Set]": {
      const xs = [...(a as Map<unknown, unknown>).entries()], ys = [...(b as Map<unknown, unknown>).entries()]
      if (xs.length !== ys.length) return here
      for (let i = 0; i < xs.length; i++) {
        const d = differs(xs[i]![0], ys[i]![0], `${path}<entry ${i} key>`, seen) ?? differs(xs[i]![1], ys[i]![1], `${path}<entry ${i}>`, seen)
        if (d) return d
      }
      return undefined
    }
    case "[object Error]": if ((a as Error).name !== (b as Error).name || (a as Error).message !== (b as Error).message) return here; break
  }
  if (ArrayBuffer.isView(a)) {
    const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength), y = ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : undefined
    return y !== undefined && x.length === y.length && x.every((n, i) => n === y[i]) ? undefined : here
  }
  if (Equal.isEqual(a) && Equal.isEqual(b) && Equal.equals(a, b)) return undefined
  const ka = definiteKeys(a), kb = definiteKeys(b)
  if (ka.length !== kb.length || !ka.every((k) => Object.hasOwn(b, k) && (b as Record<string, unknown>)[k] !== undefined)) return here
  for (const k of ka) { const d = differs((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], at(k), seen); if (d) return d }
  return undefined
}

// ---------------------------------------------------------------- one round trip

/** A value as one line (bigints, symbols, maps, classes as `show` gives them). */
const showV = (v: unknown) => show(v).split("\n").join(" ").slice(0, 600)
const viaText = (j: unknown): unknown => { const t = JSON.stringify(j); return t === undefined ? undefined : JSON.parse(t) }

/** What the property met, for the report. */
export const stats = {
  schemas: 0, accepted: 0, noValue: 0, values: 0, exact: 0,
  checkRefused: new Map<string, number>(),
  encodeRefused: 0, effectRefused: new Map<string, number>(), nodeParse: 0,
  overRefusals: [] as Array<string>, overRefusalCount: 0, respelled: 0
}
const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1)
/** A refusal's reason, as a short bucket. */
const reasonOf = (message: string): string =>
  /decodes from it otherwise/.test(message) ? "object members may share a JSON object, one decoding otherwise (a class, a declaration inside)"
  : /may have the same JSON object \(/.test(message) ? "an object member takes a declaration's JSON object"
  : /inside a JSON string/.test(message) ? "a declaration inside a JSON string (Schema.fromJsonString)"
  : /\$undefined/.test(message) ? "null, undefined and a member whose JSON may be {\"$undefined\":true}"
  : message.replace(/^[^:]*: /, "").slice(0, 120)
/** Effect's own JSON codec's round trip of a value: whether it carries it exactly. */
const effectCarries = (s: Schema.Top, v: unknown): boolean => {
  try {
    const c = Schema.toCodecJson(s as never) as unknown as Schema.Codec<unknown, unknown>
    const back = Schema.decodeUnknownSync(c)(viaText(Schema.encodeSync(c)(v)))
    return differs(v, back) === undefined
  } catch { return false }
}
const effectEncodes = (s: Schema.Top, v: unknown): boolean => { try { Schema.encodeSync(Schema.toCodecJson(s as never) as never)(v as never); return true } catch { return false } }

export type Trip = { readonly kind: "exact"; readonly json: unknown } | { readonly kind: "refused" | "effect"; readonly why: string }
/** One value's round trip: exact, refused (by Shem's check or Effect's own codec), or a failure. */
export const trip = (g: G, s: Schema.Top, v: unknown): Trip | Failure => {
  let json: unknown
  try { json = toJson(s, v) } catch (e) {
    if (e instanceof JsonRoundTripError) {
      if (effectCarries(s, v)) {
        stats.overRefusalCount++
        if (stats.overRefusals.length < 12) stats.overRefusals.push(`${showG(g)} with the value ${showV(v)}: ${String(e.message).slice(0, 300)}`)
      }
      if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# refused at encode: ${showG(g)} with the value ${showV(v)}: ${e.message}`)
      return { kind: "refused", why: e.message }
    }
    // (Effect's own codec refusing it too: a non-JSON Unknown, an unregistered symbol; Effect's refusal, not Shem's)
    if (!effectEncodes(s, v)) return { kind: "effect", why: String(e).split("\n")[0]!.slice(0, 100) }
    return fail(`toJson threw where Effect's own codec encodes it: ${String(e).split("\n").slice(0, 3).join(" ")}`)
  }
  let back: unknown
  try { back = fromJson(s, viaText(json)) } catch (e) {
    return fail(`its JSON ${JSON.stringify(json)?.slice(0, 300)} does not read back: ${String(e).split("\n").slice(0, 3).join(" ")}`)
  }
  const d = differs(v, back)
  if (d) {
    // (Node v26.0.0's JSON.parse, decision 280: the JSON value reads back exactly, its text does not parse back to it)
    let direct: unknown
    try { direct = fromJson(s, json) } catch { direct = undefined }
    if (differs(v, direct) === undefined && !isDeepStrictEqual(viaText(json), json)) { stats.nodeParse++; return { kind: "exact", json } }
    return fail(`at ${d.path === "" ? "its top" : `the value${d.path}`}, ${showV(d.a)} read back as ${showV(d.b)} (JSON ${JSON.stringify(json)?.slice(0, 300)})`)
  }
  // written back: JSON that reads back as v again (the guarantee is equality, decision 281's, not the same text: a
  // respelling is counted; a map's entries, which differs reads in order, as a whole)
  let again: unknown
  try { again = toJson(s, back) } catch (e) { return fail(`the value read back does not write again: ${String(e).split("\n")[0]}`) }
  if (!isDeepStrictEqual(viaText(again), viaText(json))) {
    let twice: unknown
    try { twice = fromJson(s, viaText(again)) } catch (e) { return fail(`read back and written again, its JSON ${JSON.stringify(json)?.slice(0, 200)} became ${JSON.stringify(again)?.slice(0, 200)}, which does not read back: ${String(e).split("\n")[0]}`) }
    const d2 = differs(v, twice)
    if (d2) return fail(`read back and written again, its JSON ${JSON.stringify(json)?.slice(0, 200)} became ${JSON.stringify(again)?.slice(0, 200)}, which reads back as another value: at ${d2.path === "" ? "its top" : `the value${d2.path}`}, ${showV(d2.a)} read back as ${showV(d2.b)}`)
    stats.respelled++
  }
  return { kind: "exact", json }
}
const isFailure = (x: Trip | Failure | undefined): x is Failure => x !== undefined && "reason" in x

// ---------------------------------------------------------------- the grammar-wide property

/** A stable number of a string (a seed per Schema, so its values are the same however it is reached). */
const hash = (s: string): number => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0 }
/** Values of a Schema from its own arbitrary (none: it has none, or its arbitrary cannot make one). */
const valuesOf = (g: G, s: Schema.Top, count: number): ReadonlyArray<unknown> | undefined => {
  try { return Effect.runSync(Arbitrary.sampleEffect(Arbitrary.schema(s as never), { count, seed: `${seed}:${hash(showG(g))}`, size: 6 })) as ReadonlyArray<unknown> } catch { return undefined }
}
/** Whether `checkJson` refuses a Schema, and why. */
const refusal = (s: Schema.Top): string | undefined => { try { checkJson("the property", s); return undefined } catch (e) { return String((e as Error).message ?? e) } }

const VALUES = 4
const roundTrips = (g: G): Failure | undefined => {
  let s: Schema.Top
  try { s = build(g) } catch (e) { return fail(`the Schema could not be built: ${String(e).split("\n")[0]}`) }
  stats.schemas++
  const why = refusal(s)
  if (why !== undefined) { bump(stats.checkRefused, reasonOf(why)); return undefined }
  stats.accepted++
  const vs = valuesOf(g, s, VALUES)
  if (vs === undefined) { stats.noValue++; return undefined }
  for (const v of vs) {
    stats.values++
    const r = trip(g, s, v)
    if (isFailure(r)) return fail(`with the value ${showV(v)}: ${r.reason}`)
    if (r.kind === "exact") stats.exact++
    else if (r.kind === "refused") stats.encodeRefused++
    else bump(stats.effectRefused, r.why)
  }
  return undefined
}

// ---------------------------------------------------------------- provider paths, on a sample

const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
/** A path's outcome: the value the implementation received, and what the caller got (a value, a JSON value, or a failure). */
type Seen = { readonly received?: unknown; readonly hasReceived: boolean; readonly got?: unknown; readonly failed?: string }
let serial = 0
const runPaths = (s: Schema.Top, v: unknown): Effect.Effect<Record<string, Seen>> => Effect.gen(function* () {
  const n = `jg${serial++}`
  const F = Fn.define(`${n}f`, { argument: s as never, result: s as never })
  const D = Actor.define(`${n}a`, { methods: { put: { argument: s as never, result: s as never }, get: { result: s as never } } })
  const received = new Map<string, unknown>()
  let label = ""
  const fnLayer = Fn.implement(F)(((x: unknown) => Effect.sync(() => { received.set(label, x); return x })) as never)
  const impl = Actor.implement(D)({
    state: Schema.Array(s as never),
    init: () => [],
    methods: {
      put: (({ argument, succeed }: { argument: unknown; succeed: (r: unknown) => unknown }) => { received.set(label, argument); return { state: [argument], do: [succeed(argument)] } }) as never,
      get: (({ state, succeed }: { state: ReadonlyArray<unknown>; succeed: (r: unknown) => unknown }) => [succeed(state[0])]) as never
    }
  } as never)
  const out: Record<string, Seen> = {}
  const path = (name: string, make: Effect.Effect<unknown, unknown> | (() => Effect.Effect<unknown, unknown>)) => Effect.gen(function* () {
    label = name
    // (a call made lazily: one that throws when made, not when run, is recorded as such)
    const call = typeof make === "function" ? Effect.suspend(() => { try { return make() } catch (e) { return Effect.die(new Error(`the call threw when made, not when run: ${String(e).split("\n")[0]}`)) } }) : make
    const exit = yield* Effect.exit(Effect.timeout(call, "5 seconds"))
    const r = received.has(name) ? { received: received.get(name), hasReceived: true } : { hasReceived: false }
    out[name] = Exit.isSuccess(exit) ? { ...r, got: exit.value } : { ...r, failed: String(exit.cause).split("\n")[0]!.slice(0, 200) }
  })
  /** The params a model or MCP client sends: `{ value }` for an argument whose JSON is no object, its JSON otherwise. */
  const params = () => { const j = viaText(toJson(s, v)); return takesNothingOf(s) ? {} : wrapsValue(s) ? { value: j } : j }

  // memory: a client's calls (the wire), and a stored state read back
  const app = Layer.mergeAll(ShemProvider.host(impl as never), fnLayer).pipe(Layer.provideMerge(ShemProvider.memory))
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(app as Layer.Layer<never>)
    const inApp = <A, E>(e: Effect.Effect<A, E, any>) => Effect.provide(e, ctx) as Effect.Effect<A, E>
    const fc = calledIn(inApp, Fn.client(F)) as unknown as (a: unknown) => Effect.Effect<unknown>
    const ac = (yield* inApp(Actor.client(D)())) as unknown as Record<string, (a?: unknown) => Effect.Effect<unknown>>
    yield* path("memory fn call", () => inApp(fc(v)))
    yield* path("memory method call", () => inApp(ac.put!(v)))
    yield* path("memory state", () => inApp(ac.get!()))

    // HTTP: Http.handler (the encoded body), then Http.provider in front of it
    const handle = yield* inApp(Http.handler(D, F) as Effect.Effect<(r: Request) => Promise<Response>>)
    const post = (to: string) => Effect.tryPromise(async () => {
      const body = JSON.stringify(viaText(toJson(s, v)))
      const res = await handle(new Request(`http://shem.test${to}`, { method: "POST", body }))
      const text = await res.text()
      if (res.status !== 200) throw new Error(`status ${res.status}: ${text}`)
      return text === "" ? null : JSON.parse(text) as unknown
    })
    yield* path("Http.handler fn", post(`/fn/${F.name}`))
    yield* path("Http.handler method", post(`/${D.name}/${encodeURIComponent("upsert:")}/put`))
    const remote = ShemProvider.remote({ actors: [D], functions: [F] } as never).pipe(Layer.provideMerge(Http.provider("http://shem.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never })))
    yield* Effect.scoped(Effect.gen(function* () {
      const rctx = yield* Layer.build(remote as unknown as Layer.Layer<never>)
      const inRemote = <A, E>(e: Effect.Effect<A, E, any>) => Effect.provide(e, rctx) as Effect.Effect<A, E>
      const rf = calledIn(inRemote, Fn.client(F)) as unknown as (a: unknown) => Effect.Effect<unknown>
      const rc = (yield* inRemote(Actor.client(D)())) as unknown as Record<string, (a?: unknown) => Effect.Effect<unknown>>
      yield* path("Http.provider fn", () => inRemote(rf(v)))
      yield* path("Http.provider method", () => inRemote(rc.put!(v)))
    }))

    // tools: Fn.toolkit's handlers
    const tk = Fn.toolkit(F as never, Actor.tool(D.methods.put as never, { to: Actor.upsert(D)() as never, name: "put" }) as never)
    yield* Effect.scoped(Effect.gen(function* () {
      const hctx = yield* Layer.build(Layer.provide(tk.handlers as Layer.Layer<never, never, never>, Layer.succeedContext(ctx)) as Layer.Layer<never>)
      const kit = (yield* Effect.provide(tk.toolkit as never as Effect.Effect<{ handle: (n: string, p: unknown) => Effect.Effect<Stream.Stream<{ encodedResult: unknown; isFailure?: boolean }>> }>, hctx))
      const heard = (name: string) => Effect.provide(Effect.flatMap(Effect.suspend(() => kit.handle(name, params())), (st) => Effect.map(Stream.runCollect(st), (all) => {
        const last = Array.from(all).at(-1)
        if (!last) throw new Error("no result")
        if (last.isFailure) throw new Error(`a failure: ${JSON.stringify(last.encodedResult)}`)
        return last.encodedResult
      })), Layer.mergeAll(Layer.succeedContext(hctx), Layer.succeedContext(ctx))) as Effect.Effect<unknown>
      yield* path("Fn.toolkit fn tool", heard(F.name))
      yield* path("Fn.toolkit method tool", heard("put"))
    }))

    // tools: Mcp.serve, then Mcp.tools importing them
    yield* Effect.scoped(Effect.gen(function* () {
      const mcp = yield* Effect.provide(McpTest.makeClient(Mcp.serve(F as never).pipe(Layer.provide(fnLayer)) as never, { protocols: [McpProtocol.v2025_11_25] }), ctx)
      const tools = yield* Mcp.tools(mcp)
      const def = tools.definitions.find((d) => d.name === F.name)!
      yield* path("MCP fn tool", Effect.suspend(() => Effect.provide((Fn.client(def as never) as any)(params()) as Effect.Effect<unknown, unknown, any>, tools.layer) as Effect.Effect<unknown, unknown>))
    }).pipe(Effect.catchCause((cause) => Effect.sync(() => { out["MCP fn tool"] = { hasReceived: false, failed: `the MCP round trip could not be set up: ${String(cause).split("\n")[0]}` } }))))
  }))

  // SQLite: the state, read back after a restart
  const file = join(mkdtempSync(join(scratch, "shem-json-grammar-")), "shem.db")
  const env = () => ShemProvider.host(impl as never).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(file))) as Layer.Layer<never>
  yield* path("SQLite method call", Effect.provide(Effect.flatMap(Actor.client(D)() as unknown as Effect.Effect<Record<string, (a?: unknown) => Effect.Effect<unknown>>>, (c) => Effect.suspend(() => c.put!(v))), env()))
  yield* path("SQLite state after a restart", Effect.provide(Effect.flatMap(Actor.client(D)() as unknown as Effect.Effect<Record<string, (a?: unknown) => Effect.Effect<unknown>>>, (c) => c.get!()), env()))

  // TestRuntime: the argument as received, the state, and the state replayed from its log
  label = "TestRuntime"
  try {
    const rt = new TestRuntime().register(impl as never)
    const id = Actor.upsert(D)()
    rt.invoke(id as never, D.methods.put as never, v as never)
    rt.run()
    const r = received.has(label) ? { received: received.get(label), hasReceived: true } : { hasReceived: false }
    const state = (rt.state(id as never).state as ReadonlyArray<unknown>)[0]
    out["TestRuntime"] = { ...r, got: state }
    const replayed = (rt.replay(id as never).state as ReadonlyArray<unknown>)[0]
    out["TestRuntime replay"] = { ...r, got: replayed }
  } catch (e) { out["TestRuntime"] = { hasReceived: false, failed: String(e).split("\n")[0]!.slice(0, 200) } }

  // a native harness's tools (its model scripted to call both)
  label = "harness"
  const scripted = Model.scripted((t) => t.messages.some((m) => m.role === "tool") ? { text: "done" }
    : { text: "", calls: [{ id: "f", name: F.name, params: params() as never }] })
  const henv = ShemProvider.host(Harness.native({ tools: [F as never], workspaceTools: false }) as never).pipe(Layer.provide(Layer.merge(scripted, fnLayer)), Layer.provideMerge(ShemProvider.memory))
  const hexit = yield* Effect.exit(Effect.timeout(Effect.gen(function* () {
    const h = (yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })) as unknown as { prompt: (a: unknown) => Ch.Channel<unknown, unknown, { transcript: ReadonlyArray<{ role: string; id?: string; result?: unknown; failed?: boolean }> }> }
    return yield* Ch.runDrain(h.prompt({ text: "go" }))
  }).pipe(Effect.provide(henv as Layer.Layer<never>)) as Effect.Effect<{ transcript: ReadonlyArray<{ role: string; id?: string; result?: unknown; failed?: boolean }> }, unknown>, "5 seconds"))
  const hr = received.has("harness") ? { received: received.get("harness"), hasReceived: true } : { hasReceived: false }
  const entry = Exit.isSuccess(hexit) ? hexit.value.transcript.find((e) => e.role === "tool" && e.id === "f") : undefined
  out["harness fn tool"] = !Exit.isSuccess(hexit) ? { ...hr, failed: String(hexit.cause).split("\n")[0] } : !entry ? { ...hr, failed: "the model heard no answer" } : entry.failed ? { ...hr, failed: `the model heard a failure: ${JSON.stringify(entry.result)}` } : { ...hr, got: entry.result }
  return out
})

/** Paths whose caller hears the result's JSON (a tool's model, an MCP client, an HTTP caller). */
const jsonPaths = new Set(["Http.handler fn", "Http.handler method", "Fn.toolkit fn tool", "Fn.toolkit method tool", "MCP fn tool", "harness fn tool"])
/** Paths whose argument is the value's JSON, sent by the caller (no value to send when the value is refused). */
const sentAsJson = new Set(["Http.handler fn", "Http.handler method", "Fn.toolkit fn tool", "Fn.toolkit method tool", "MCP fn tool", "harness fn tool"])

/** Every path gives the value back (or its JSON), or, for a value refused at encode, refuses it: never garbles it. */
const pathsAgree = (g: G) => Effect.catchDefect(pathsAgreeOf(g), (e) => Effect.succeed(fail(`an unexpected defect: ${String(e).split("\n").slice(0, 4).join(" ")}${e instanceof Error && e.stack ? ` ${e.stack.split("\n").slice(1, 8).join(" ")}` : ""}`)))
const pathsAgreeOf = (g: G) => Effect.gen(function* () {
  const s = build(g)
  if (refusal(s) !== undefined) return undefined
  // (no undefined at the top: an argument left out is the arrivals suite's)
  const vs = (valuesOf(g, s, 1) ?? []).filter((v) => v !== undefined)
  if (vs.length === 0) return undefined
  const v = vs[0]
  const t = trip(g, s, v)
  if (isFailure(t)) return fail(`the value ${showV(v)}: ${t.reason}`)
  if (t.kind === "effect") return undefined
  const seen = yield* runPaths(s, v)
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${showG(g)} = ${showV(v)} (${t.kind})\n${Object.entries(seen).map(([k, x]) => `#   ${k}: ${showV(x)}`).join("\n")}`)
  for (const [name, x] of Object.entries(seen)) {
    if (t.kind === "refused") {
      // refused: the path fails, or carries the value exactly where it never encodes it
      if (sentAsJson.has(name)) continue
      // (a state read back after a put that was refused holds no value: nothing to compare)
      if (name === "memory state" || name === "SQLite state after a restart" || name === "TestRuntime replay") continue
      if (x.failed !== undefined) continue
      if (x.hasReceived && differs(v, x.received) !== undefined) return fail(`${name}: a value refused at encode was received garbled: ${showV(x.received)}, not ${showV(v)}`)
      if (jsonPaths.has(name) || differs(v, x.got) !== undefined) return fail(`${name}: a value refused at encode arrived as ${showV(x.got)}, not refused`)
      continue
    }
    if (x.failed !== undefined) return fail(`${name}: failed: ${x.failed}`)
    if (name !== "memory state" && name !== "SQLite state after a restart" && !x.hasReceived) return fail(`${name}: the implementation received nothing`)
    if (x.hasReceived) { const d = differs(v, x.received); if (d) return fail(`${name}: received ${showV(x.received)}, not ${showV(v)} (at ${d.path || "its top"})`) }
    if (jsonPaths.has(name)) {
      const want = viaText((t as { readonly json: unknown }).json) ?? null
      if (!isDeepStrictEqual(viaText(x.got) ?? null, want)) return fail(`${name}: the caller got JSON ${showV(x.got)}, the value's JSON is ${showV(want)}`)
    } else { const d = differs(v, x.got); if (d) return fail(`${name}: the caller got ${showV(x.got)}, not ${showV(v)} (at ${d.path || "its top"})`) }
  }
  return undefined
})

// ---------------------------------------------------------------- the suite

/** Root causes this suite has found (adversarial pass 99): each checked on its own, marked TODO. */
// (the causes adversarial pass 99 found are fixed: none is known)
const KNOWN: ReadonlyArray<Known> = []
const PATHS_KNOWN: ReadonlyArray<Known> = []
const RUNS = runs(600)
const started = Date.now()
finish(Effect.gen(function* () {
  yield* property("for every Schema of the grammar, checkJson refuses it, or each value of it crosses JSON text as an equal value (or is refused at encode)", grammar(3), roundTrips,
    { runs: RUNS, size: 10, display: showG, limit: "600 seconds", known: KNOWN })
  const ms = Date.now() - started
  const pct = (n: number, of: number) => of === 0 ? "0%" : `${(100 * n / of).toFixed(1)}%`
  console.log(`# ${stats.schemas} Schemas in ${ms} ms: ${stats.accepted} accepted by checkJson, ${stats.schemas - stats.accepted} refused (${pct(stats.schemas - stats.accepted, stats.schemas)}); ${stats.noValue} accepted with no value from their arbitrary`)
  for (const [k, c] of [...stats.checkRefused].sort((a, b) => b[1] - a[1])) console.log(`#   checkJson refused ${c}: ${k}`)
  console.log(`# ${stats.values} values: ${stats.exact} exact (${pct(stats.exact, stats.values)}), ${stats.encodeRefused} refused at encode, JsonRoundTripError (${pct(stats.encodeRefused, stats.values)}), ${[...stats.effectRefused.values()].reduce((a, b) => a + b, 0)} refused by Effect's own codec; ${stats.nodeParse} dropped as Node's JSON.parse (decision 280); ${stats.respelled} written again in another spelling of an equal value`)
  for (const [k, c] of [...stats.effectRefused].sort((a, b) => b[1] - a[1]).slice(0, 6)) console.log(`#   Effect refused ${c}: ${k}`)
  console.log(`# possible over-refusals (refused at encode, carried exactly by Effect's own codec): ${stats.overRefusalCount}`)
  for (const o of stats.overRefusals) console.log(`#   ${o}`)
  yield* property("on a sample, every provider path (memory, SQLite after a restart, TestRuntime and its replay, Http.handler, Http.provider, Fn.toolkit, Mcp.serve → Mcp.tools, a native harness's tool) carries the value as toJson does, or refuses it", grammar(3), pathsAgree,
    { runs: Math.max(20, Math.floor(runs(400) / 10)), size: 10, display: showG, limit: "900 seconds", known: PATHS_KNOWN })
  console.log(`# json-grammar ran in ${Date.now() - started} ms`)
}))
