/**
 * Property suite: a Schema as the model is shown it. A loop harness gives
 * the model each tool's argument, and a structured prompt's result, as a
 * representation of its JSON as Shem writes it (`jsonRepresentation`, over
 * Effect's `SchemaRepresentation`),
 * which `Model.languageModel` rebuilds (`Harness.fromRepresentation`) and turns
 * into the JSON Schema a provider sends the model; `ClaudeAgent.harness` turns
 * a result's representation into the SDK's `outputFormat` JSON Schema. The
 * model's JSON is then read through the rebuilt Schema (a finish call) or the
 * tool's own (a tool call), and `Harness.structured` decodes the result through
 * the caller's Schema. None of the other suites look at what the model is
 * shown: their scripted models send `toJson`'s output without reading a spec.
 *
 * For a Schema S from json-grammar.ts's grammar (copied here: that file runs
 * its suite when imported) accepted by `checkJson` (as `structured` and every
 * definition check it), and values v from S's arbitrary that cross JSON, the
 * JSON j of v must be something a model obeying what it is shown may send, and
 * must come back as v:
 *
 * - S's representation is JSON, and rebuilds (`fromRepresentation`);
 * - as a tool's argument: the JSON Schema `Model.languageModel` gives the
 *   model (from the rebuilt spec) accepts the params (`{ value: j }` where the
 *   argument is wrapped, j otherwise);
 * - as a structured result: the finish tool's JSON Schema accepts its params,
 *   the harness's check through the rebuilt Schema accepts them, and
 *   `jsonCodec(S)` reads them back as v; `ClaudeAgent`'s `outputFormat` JSON
 *   Schema accepts j;
 * - the other way: JSON a model obeying the finish tool may send (values of
 *   the rebuilt Schema's JSON form) that the harness's check accepts must
 *   decode through `jsonCodec(S)`, else the prompt ends with a result
 *   `Harness.structured` cannot read.
 *
 * Its findings (adversarial pass 100, test/adversarial100.ts) are fixed: a
 * `fromJsonString` part rebuilt as any string; a result Schema's JSON spelled
 * one way for S and another for its rebuilt Schema (now both are S's JSON,
 * `jsonRepresentation`, `{"$undefined":true}` included); a result taking
 * nothing. Node v26.0.0's `JSON.parse` (decision 280): a value whose JSON
 * text does not parse back to its JSON is dropped (counted).
 *
 * A second property runs a sample end to end: `Harness.structured` over a
 * loop harness whose scripted model reads the finish tool from its request
 * (and checks its params against that tool's JSON Schema, as a provider
 * would), and over `ClaudeAgent.harness` with a scripted SDK answering j as
 * its structured output (checked against the `outputFormat` it was given).
 *
 * JSON Schemas are checked with Ajv (draft 2020-12, formats not checked).
 *
 * Environment: `SHEM_PROPERTY_RUNS`, `SHEM_PROPERTY_SEED` (./common.ts);
 * `SHEM_PROPERTY_DEBUG` prints each case on stderr.
 */
import { Arbitrary, Effect, Equal, Exit, Layer, Schema, SchemaTransformation } from "effect"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpTest from "effect/ai/McpTest"
import * as Tool from "effect/ai/Tool"
import * as Ch from "effect/Channel"
import { createRequire } from "node:module"
import { isDeepStrictEqual } from "node:util"
import { Actor, ClaudeAgent, Fn, Harness, Mcp, Model, ShemProvider } from "../../src/shem/index.js"
import { checkJson, fromJson, jsonCodec, JsonRoundTripError, toJson } from "../../src/shem/internal/json.js"
import { fromRepresentation, jsonRepresentation, representation } from "../../src/shem/internal/representation.js"
import { mayBeLeftOut, takesNothingOf, wrapsValue } from "../../src/shem/internal/tools.js"
import type { Failure, Known } from "./common.js"
import { elementOf, fail, finish, int, oneOf, property, runs, seed, show } from "./common.js"
import { combinations, Coverage, dimension, shapePass } from "./shapes.js"

// (Ajv's 2020-12 build, a CommonJS module)
const Ajv2020 = createRequire(import.meta.url)("ajv/dist/2020.js") as { default: new (o: object) => { compile: (s: object) => ((d: unknown) => boolean) & { errors?: unknown } } }
const ajv = () => new Ajv2020.default({ strict: false, logger: false, allErrors: false, validateFormats: false })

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
  | { readonly t: "EncodeKeys"; readonly fields: ReadonlyArray<Field>; readonly mapping?: Readonly<Partial<Record<Key, string>>> }
  | { readonly t: "FromJsonString" | "Wrap" | "Brand" | "NullOr" | "UndefinedOr" | "NullishOr"; readonly inner: G }
  | { readonly t: "MinLength"; readonly inner?: G }
  | { readonly t: "GreaterThan" }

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
    case "EncodeKeys": return `Struct({ ${g.fields.map(showField).join(", ")} }).encodeKeys(${g.mapping ? Object.entries(g.mapping).map(([k, v]) => `${k}→${v}`).join(", ") : "k0→x0, _tag→t"})`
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
      const mapping = g.mapping ?? Object.fromEntries([["k0", "x0"], ["_tag", "t"]].filter(([k]) => names.has(k as Key)))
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

// ---------------------------------------------------------------- what the model is shown

const showV = (v: unknown) => show(v).split("\n").join(" ").slice(0, 400)
const viaText = (j: unknown): unknown => { const t = JSON.stringify(j); return t === undefined ? undefined : JSON.parse(t) }
const first = (e: unknown) => String(e).split("\n").slice(0, 3).join(" ").slice(0, 400)
const hash = (s: string): number => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0 }
const valuesOf = (g: G, s: Schema.Top, count: number): ReadonlyArray<unknown> | undefined => {
  try { return Effect.runSync(Arbitrary.sampleEffect(Arbitrary.schema(s as never), { count, seed: `${seed}:${hash(showG(g))}`, size: 6 })) as ReadonlyArray<unknown> } catch { return undefined }
}
const refused = (s: Schema.Top): boolean => { try { checkJson("the property", s); return false } catch { return true } }

/** A tool's parameters Schema as `Harness.loop`'s `spec` builds it (an argument whose JSON is no object as `{ value }`). */
const paramsSchema = (argument: Schema.Top): Schema.Top =>
  wrapsValue(argument) ? Schema.Struct({ value: mayBeLeftOut(argument) ? Schema.optionalKey(argument as never) : argument as never }) as never : argument
/** A tool's spec parameters, as `Harness.loop`'s `spec` builds them: its JSON's Schema (`jsonRepresentation`), or,
 *  taking nothing, itself. */
const toolSpecOf = (argument: Schema.Top, json = false): unknown => takesNothingOf(argument) || json ? representation(paramsSchema(argument)) : jsonRepresentation(paramsSchema(argument))
/** A result Schema's representation, as `Harness.structured` sends it. */
const resultOf = (s: Schema.Top): unknown => takesNothingOf(s) ? representation(s) : jsonRepresentation(s)
/** The params a model sends for an argument's JSON j, as the spec asks (`{ value }` where it wraps). */
// (Shem's JSON of the wrapper, `{ value }`: a value that may be left out, undefined, as the key left out, which the
// harness reads as the argument left out)
const paramsFor = (argument: Schema.Top, v: unknown, j: unknown): unknown => takesNothingOf(argument) ? {}
  : wrapsValue(argument) ? viaText(toJson(paramsSchema(argument), v === undefined && mayBeLeftOut(argument) ? {} : { value: v })) : j
/** The JSON Schema `Model.languageModel` gives a provider for a spec's parameters (a representation). */
const llmJsonSchema = (parameters: unknown): object => {
  const p = fromRepresentation(parameters as never) as Schema.Top
  return Tool.getJsonSchema(Tool.dynamic("t", { description: "t", parameters: (takesNothingOf(p) ? Tool.EmptyParams : Schema.toCodecJson(p as never)) as never }) as never) as object
}
/** `ClaudeAgent`'s `outputFormat` schema for a result representation (ClaudeAgent.ts `outputFormat`). */
const outputSchema = (repr: unknown): object => {
  const doc = Schema.toJsonSchemaDocument(fromRepresentation(repr as never) as never) as { schema: object; definitions: Record<string, unknown> }
  return Object.keys(doc.definitions).length === 0 ? doc.schema : { ...doc.schema, $defs: doc.definitions }
}
const validates = (schema: object, data: unknown): string | undefined => {
  let v: ((d: unknown) => boolean) & { errors?: unknown }
  try { v = ajv().compile(schema) } catch (e) { return `Ajv cannot compile it: ${first(e)}` }
  return v(data) ? undefined : JSON.stringify(v.errors).slice(0, 300)
}

export const stats = { schemas: 0, accepted: 0, values: 0, encodeRefused: 0, checked: 0, sent: 0, nodeParse: 0, toolkitSent: 0, mcp: 0 }

// (adversarial pass 101: `Fn.toolkit`'s Effect AI tools, and `Mcp.serve`'s published tools, against Shem's JSON)
/** A function taking S, as a tool (its result null), one per Schema. */
const fnOf = new WeakMap<Schema.Top, Fn.Fn<any>>()
const toolFn = (s: Schema.Top): Fn.Fn<any> => {
  let f = fnOf.get(s)
  if (!f) { f = Fn.define("st", { argument: s as never, result: Schema.Null }) as unknown as Fn.Fn<any>; fnOf.set(s, f) }
  return f
}
/** `Fn.toolkit`'s Effect AI tool for a function taking S. */
const effectTool = (s: Schema.Top): { readonly parametersSchema: Schema.Top } =>
  ((Fn.toolkit(toolFn(s) as never).toolkit as unknown as { tools: Record<string, { readonly parametersSchema: Schema.Top }> }).tools.st)!
/** The argument a toolkit handler passes on, from the decoded params (Fn.toolkit's handlers: `undefined` for none,
 *  `value` where wrapped). */
const argumentOf = (s: Schema.Top, decoded: unknown): unknown => takesNothingOf(s) ? undefined : wrapsValue(s) ? (decoded as { value?: unknown }).value : decoded

/** Every check of one value: undefined, or what failed. */
const shown = (g: G, s: Schema.Top, v: unknown): Failure | undefined => {
  let j: unknown
  let raw: unknown
  try { raw = toJson(s, v); j = viaText(raw) } catch { stats.encodeRefused++; return undefined }
  // (Node v26.0.0's JSON.parse, decision 280: JSON text that does not parse back to the JSON value written is dropped)
  if (!isDeepStrictEqual(j, raw)) { stats.nodeParse++; return undefined }
  stats.checked++
  const at = (what: string, why: string) => fail(`with the value ${showV(v)} (JSON ${JSON.stringify(j)?.slice(0, 200)}): ${what}: ${why}`)
  // as a tool's argument
  if (!takesNothingOf(s)) {
    let spec: unknown
    try { spec = viaText(toolSpecOf(s)) } catch (e) { return at("the tool's spec (its representation) throws", first(e)) }
    let js: object
    try { js = llmJsonSchema(spec) } catch (e) { return at("the tool's JSON Schema, as Model.languageModel builds it, throws", first(e)) }
    const no = validates(js, paramsFor(s, v, j))
    if (no !== undefined) return at(`the tool's JSON Schema ${JSON.stringify(js).slice(0, 300)} refuses the params ${JSON.stringify(paramsFor(s, v, j))?.slice(0, 200)}`, no)
    // as an Effect AI tool (`Fn.toolkit`): the JSON Schema a provider is given accepts the params, and the toolkit's
    // decode of them hands the function v
    let tool: { readonly parametersSchema: Schema.Top }
    try { tool = effectTool(s) } catch (e) { return at("Fn.toolkit throws", first(e)) }
    let tjs: object
    try { tjs = Tool.getJsonSchema(tool as never) as object } catch (e) { return at("Fn.toolkit's tool JSON Schema throws", first(e)) }
    const params = paramsFor(s, v, j)
    const nt = validates(tjs, params)
    if (nt !== undefined) return at(`Fn.toolkit's tool JSON Schema ${JSON.stringify(tjs).slice(0, 300)} refuses the params ${JSON.stringify(params)?.slice(0, 200)}`, nt)
    let decoded: unknown
    try { decoded = Schema.decodeUnknownSync(tool.parametersSchema as never)(params) } catch (e) { return at("Fn.toolkit's tool does not decode the params", first(e)) }
    const td = differs(v, argumentOf(s, decoded))
    if (td) return at("Fn.toolkit's tool hands the function another value", `at ${td.path || "its top"}, ${showV(td.a)} came as ${showV(td.b)}`)
    // the other way: params its JSON Schema allows that its decode accepts must re-encode through S (the call's
    // argument is written to the function's wire through S's JSON)
    const tf = toolkitSends(s, tool, tjs)
    if (tf) return tf
  }
  // as a structured result
  let repr: unknown
  try { repr = resultOf(s) } catch (e) { return at("the result's representation throws", first(e)) }
  const text = viaText(repr)
  if (JSON.stringify(text) !== JSON.stringify(repr)) return at("the result's representation is not JSON", JSON.stringify(repr)?.slice(0, 200) ?? "undefined")
  let rebuilt: Schema.Top
  try { rebuilt = fromRepresentation(text as never) as Schema.Top } catch (e) { return at("the result's representation does not rebuild", first(e)) }
  let finishSpec: unknown
  try { finishSpec = viaText(toolSpecOf(rebuilt, true)) } catch (e) { return at("the finish tool's spec throws", first(e)) }
  // (a result taking nothing: the finish tool's parameters are the empty object, as for any tool taking nothing)
  const finishParams = takesNothingOf(rebuilt) ? {} : wrapsValue(rebuilt) ? { value: j } : j
  let fjs: object
  try { fjs = llmJsonSchema(finishSpec) } catch (e) { return at("the finish tool's JSON Schema throws", first(e)) }
  const nf = validates(fjs, finishParams)
  if (nf !== undefined) return at(`the finish tool's JSON Schema ${JSON.stringify(fjs).slice(0, 300)} refuses the params ${JSON.stringify(finishParams)?.slice(0, 200)}`, nf)
  // the harness: `paramsOf`, then the rebuilt Schema's check (Harness.ts `onModel`)
  const data = takesNothingOf(rebuilt) ? null : wrapsValue(rebuilt) ? (finishParams as { value?: unknown } | null)?.value ?? null : finishParams
  try { fromJson(rebuilt, data) } catch (e) { return at("the harness's check (through the rebuilt Schema) refuses the model's finish params", first(e)) }
  // `structured`: the data decoded through the caller's Schema
  let back: unknown
  try { back = Schema.decodeUnknownSync(jsonCodec(s) as never)(data) } catch (e) { return at("Harness.structured does not decode the data", first(e)) }
  const d = differs(v, back)
  if (d) return at("Harness.structured answers another value", `at ${d.path || "its top"}, ${showV(d.a)} came back as ${showV(d.b)}`)
  // ClaudeAgent's outputFormat
  let ojs: object
  try { ojs = outputSchema(text) } catch (e) { return at("ClaudeAgent's outputFormat throws", first(e)) }
  const no = validates(ojs, j)
  if (no !== undefined) return at(`ClaudeAgent's outputFormat ${JSON.stringify(ojs).slice(0, 300)} refuses the JSON`, no)
  return modelSends(s, rebuilt)
}
/**
 * The other way: JSON a model obeying the finish tool may send (values of the rebuilt Schema's JSON form, from its
 * arbitrary) that the harness accepts (its check through the rebuilt Schema) must decode through the caller's Schema:
 * else the prompt ends with a result `Harness.structured` then fails to decode (a SchemaError after the model was
 * told it had finished), where the harness should have answered the model that its result does not match.
 */
const modelSends = (s: Schema.Top, rebuilt: Schema.Top): Failure | undefined => {
  let ws: ReadonlyArray<unknown>
  try { ws = Effect.runSync(Arbitrary.sampleEffect(Arbitrary.schema(Schema.toEncoded(Schema.toCodecJson(rebuilt as never)) as never), { count: 4, seed: `${seed}:sends`, size: 6 })) as ReadonlyArray<unknown> } catch { return undefined }
  for (const w0 of ws) {
    const w = viaText(w0)
    try { fromJson(rebuilt, w) } catch { continue }
    stats.sent++
    try { Schema.decodeUnknownSync(jsonCodec(s) as never)(w) } catch (e) {
      return fail(`the model sends ${JSON.stringify(w)?.slice(0, 200)} (its finish tool allows it), the harness's check accepts it, and Harness.structured fails to decode it: ${first(e)}`)
    }
  }
  return undefined
}
/** Params a model obeying the toolkit's JSON Schema may send (values of the parameters' encoded side) that its decode
 *  accepts: the argument they decode to must be one S writes (the function client encodes it), and come back alike. */
const toolkitSends = (s: Schema.Top, tool: { readonly parametersSchema: Schema.Top }, tjs: object): Failure | undefined => {
  let ws: ReadonlyArray<unknown>
  try { ws = Effect.runSync(Arbitrary.sampleEffect(Arbitrary.schema(Schema.toEncoded(tool.parametersSchema as never) as never), { count: 4, seed: `${seed}:toolkit`, size: 6 })) as ReadonlyArray<unknown> } catch { return undefined }
  for (const w0 of ws) {
    let w: unknown
    try { w = viaText(w0) } catch { continue }
    if (validates(tjs, w) !== undefined) continue
    let decoded: unknown
    try { decoded = Schema.decodeUnknownSync(tool.parametersSchema as never)(w) } catch { continue }
    stats.toolkitSent++
    const a = argumentOf(s, decoded)
    if (a === undefined && mayBeLeftOut(s)) continue
    let back: unknown
    try { back = fromJson(s, viaText(toJson(s, a))) } catch (e) {
      // (a value S's JSON cannot carry exactly is refused at encode, loudly, decision 281: as the first check counts it)
      if (e instanceof JsonRoundTripError) { stats.encodeRefused++; continue }
      return fail(`a model sends ${JSON.stringify(w)?.slice(0, 200)} (Fn.toolkit's JSON Schema allows it, and its decode accepts it, as ${showV(a)}), and the function's argument does not cross Shem's JSON: ${first(e)}`)
    }
    const d = differs(a, back)
    if (d) return fail(`a model sends ${JSON.stringify(w)?.slice(0, 200)} (Fn.toolkit allows it), decoded as ${showV(a)}, and the function hears another value: at ${d.path || "its top"}, ${showV(d.a)} came as ${showV(d.b)}`)
  }
  return undefined
}
const specs = (g: G): Failure | undefined => {
  let s: Schema.Top
  try { s = build(g) } catch (e) { return fail(`the Schema could not be built: ${first(e)}`) }
  stats.schemas++
  if (refused(s)) return undefined
  stats.accepted++
  const vs = valuesOf(g, s, 4)
  if (vs === undefined) return undefined
  for (const v of vs) {
    stats.values++
    const f = shown(g, s, v)
    if (f) return f
  }
  return undefined
}

// ---------------------------------------------------------------- end to end, on a sample

const endToEnd = (g: G) => Effect.catchDefect(endToEndOf(g), (e) => Effect.succeed(fail(`an unexpected defect: ${first(e)}`)))
const endToEndOf = (g: G) => Effect.gen(function* () {
  let s: Schema.Top
  try { s = build(g) } catch (e) { return fail(`the Schema could not be built: ${first(e)}`) }
  if (refused(s)) return undefined
  const vs = valuesOf(g, s, 1)
  if (vs === undefined || vs.length === 0) return undefined
  const v = vs[0]
  let j: unknown
  try { j = viaText(toJson(s, v)) } catch { return undefined }
  // (a value the first property fails on fails here for the same cause)
  const before = shown(g, s, v)
  if (before) return before
  const at = (what: string, why: string) => fail(`with the value ${showV(v)} (JSON ${JSON.stringify(j)?.slice(0, 200)}): ${what}: ${why}`)
  // the loop harness: the model reads the finish tool it is given, and sends what its JSON Schema allows
  let shownWrong: string | undefined
  const model = Model.scripted((a) => {
    const spec = a.tools.find((t) => t.name === "finish")
    if (!spec) { shownWrong = "no finish tool"; return { text: "" } }
    const p = fromRepresentation(spec.parameters as never) as Schema.Top
    // the spec's own shape: an object with only `value` where the harness wrapped it
    const wrapped = p.ast._tag === "Objects" && (p.ast as unknown as { propertySignatures: ReadonlyArray<{ name: PropertyKey }> }).propertySignatures.length === 1 &&
      (p.ast as unknown as { propertySignatures: ReadonlyArray<{ name: PropertyKey }> }).propertySignatures[0]!.name === "value" && wrapsValue(fromRepresentation(viaText(resultOf(s)) as never) as Schema.Top)
    const params = takesNothingOf(p) ? {} : wrapped ? { value: j } : j
    try { const no = validates(llmJsonSchema(spec.parameters), params); if (no !== undefined) shownWrong = `its JSON Schema refuses ${JSON.stringify(params)?.slice(0, 200)}: ${no}` } catch (e) { shownWrong = `its JSON Schema throws: ${first(e)}` }
    return { text: "done", calls: [{ id: "f", name: "finish", params }] }
  })
  const loop = ShemProvider.host(Harness.loop({ workspaceTools: false, maxSteps: 2 })).pipe(Layer.provide(model), Layer.provideMerge(ShemProvider.memory))
  const nexit = yield* Effect.exit(Effect.timeout(Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    return yield* (Harness.structured(h, s as never)("go") as unknown as Effect.Effect<{ data: unknown }, unknown>)
  }).pipe(Effect.provide(loop as Layer.Layer<any>), Effect.scoped) as Effect.Effect<{ data: unknown }, unknown>, "10 seconds"))
  if (shownWrong) return at("loop harness: the finish tool the model is given", shownWrong)
  if (Exit.isFailure(nexit)) return at("loop harness: Harness.structured failed", first(nexit.cause))
  const nd = differs(v, nexit.value.data)
  if (nd) return at("loop harness: Harness.structured answers another value", `at ${nd.path || "its top"}, ${showV(nd.a)} came back as ${showV(nd.b)}`)
  // ClaudeAgent: the SDK answers j as its structured output, checked against the outputFormat it was given
  let formatWrong: string | undefined
  const query: ClaudeAgent.QueryFunction = ({ prompt, options = {} }) => {
    const input = prompt[Symbol.asyncIterator]()
    async function* run(): AsyncGenerator<ClaudeAgent.SdkMessage> {
      const m = await input.next()
      if (m.done) return
      const format = (options as { outputFormat?: { schema: object } }).outputFormat
      if (!format) formatWrong = "no outputFormat"
      else { const no = validates(format.schema, j); if (no !== undefined) formatWrong = `it refuses the JSON: ${no}` }
      yield { type: "result", subtype: "success", session_id: "s", num_turns: 1, user_message_uuids: [m.value.uuid], result: "", structured_output: j } as ClaudeAgent.SdkMessage
    }
    return Object.assign(run(), { interrupt: async () => {} })
  }
  const claude = ShemProvider.host(ClaudeAgent.harness()).pipe(Layer.provide(ClaudeAgent.run),
    Layer.provide(Layer.merge(ClaudeAgent.layer(query), ClaudeAgent.memorySessions)), Layer.provideMerge(ShemProvider.memory))
  const cexit = yield* Effect.exit(Effect.timeout(Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    return yield* (Harness.structured(h, s as never)("go") as unknown as Effect.Effect<{ data: unknown }, unknown>)
  }).pipe(Effect.provide(claude as Layer.Layer<any>), Effect.scoped) as Effect.Effect<{ data: unknown }, unknown>, "10 seconds"))
  if (formatWrong) return at("ClaudeAgent: the outputFormat the SDK is given", formatWrong)
  if (Exit.isFailure(cexit)) return at("ClaudeAgent: Harness.structured failed", first(cexit.cause))
  const cd = differs(v, cexit.value.data)
  if (cd) return at("ClaudeAgent: Harness.structured answers another value", `at ${cd.path || "its top"}, ${showV(cd.a)} came back as ${showV(cd.b)}`)
  // MCP: the function served (`Mcp.serve`), its listed input schema accepting the params, called with them it hears v;
  // and imported again (`Mcp.tools`), a loop harness's model, given the imported tool, calls it with the params it
  // is shown it may send, and the function hears v
  return yield* mcpEndToEnd(s, v, j, at)
})
const mcpEndToEnd = (s: Schema.Top, v: unknown, j: unknown, at: (what: string, why: string) => Failure) => Effect.gen(function* () {
  if (takesNothingOf(s)) return undefined
  const F = toolFn(s)
  const heard: Array<unknown> = []
  const impl = (Fn.implement as unknown as (f: unknown) => (run: unknown) => unknown)(F)(((a: unknown) => Effect.sync(() => { heard.push(a); return null })) as never) as unknown as Layer.Layer<never>
  const params = paramsFor(s, v, j) as Record<string, unknown>
  const r = yield* Effect.exit(Effect.timeout(Effect.scoped(Effect.gen(function* () {
    const client = yield* McpTest.makeClient(Mcp.serve(F as never).pipe(Layer.provide(impl)) as never, { protocols: [McpProtocol.v2025_11_25] })
    const { tools } = yield* client.listTools()
    const listed = tools.find((t) => t.name === "st")
    if (!listed) return at("Mcp.serve", "the tool is not listed")
    const no = validates(listed.inputSchema as object, params)
    if (no !== undefined) return at(`Mcp.serve's listed input schema ${JSON.stringify(listed.inputSchema).slice(0, 300)} refuses the params ${JSON.stringify(params)?.slice(0, 200)}`, no)
    heard.length = 0
    const res = (yield* client.callTool({ name: "st", arguments: params })) as unknown as { isError?: boolean; content?: unknown }
    if (res.isError) return at("Mcp.serve: the call failed", JSON.stringify(res.content).slice(0, 300))
    if (heard.length !== 1) return at("Mcp.serve: the function was not called once", `${heard.length} calls`)
    const d = differs(v, heard[0])
    if (d) return at("Mcp.serve: the function hears another value", `at ${d.path || "its top"}, ${showV(d.a)} came as ${showV(d.b)}`)
    // imported: a loop harness shows the model the imported tool, the model sends the params
    const mcp = yield* Mcp.tools(client as never)
    let wrong: string | undefined
    const model = Model.scripted((a) => {
      if (a.messages.some((m) => m.role === "tool")) return { text: "done" }
      const spec = a.tools.find((t) => t.name === "st")
      if (!spec) { wrong = "no tool st"; return { text: "" } }
      // (the imported argument is an object: never wrapped)
      try { const no = validates(llmJsonSchema(spec.parameters), params); if (no !== undefined) wrong = `the imported tool's JSON Schema ${JSON.stringify(llmJsonSchema(spec.parameters)).slice(0, 300)} refuses ${JSON.stringify(params)?.slice(0, 200)}: ${no}` } catch (e) { wrong = `its JSON Schema throws: ${first(e)}` }
      return { text: "", calls: [{ id: "c", name: "st", params: params as never }] }
    })
    heard.length = 0
    const env = ShemProvider.host(Harness.loop({ tools: mcp.definitions as never, workspaceTools: false, maxSteps: 3 })).pipe(Layer.provide(Layer.merge(model, mcp.layer)), Layer.provideMerge(ShemProvider.memory))
    const reply = yield* Effect.exit(Effect.gen(function* () {
      const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
      return yield* Ch.runDrain((h as unknown as { prompt: (a: unknown) => Ch.Channel<unknown, unknown, { transcript: ReadonlyArray<{ role: string; result?: unknown; failed?: boolean }> }> }).prompt({ text: "go" }))
    }).pipe(Effect.provide(env as Layer.Layer<any>), Effect.scoped) as Effect.Effect<{ transcript: ReadonlyArray<{ role: string; result?: unknown; failed?: boolean }> }, unknown>)
    if (wrong) return at("Mcp.tools: the tool the model is given", wrong)
    if (Exit.isFailure(reply)) return at("Mcp.tools: the prompt failed", first(reply.cause))
    const toolTurn = reply.value.transcript.find((e) => e.role === "tool")
    if (toolTurn?.failed) return at("Mcp.tools: the harness answered the model's call as failed", JSON.stringify(toolTurn.result)?.slice(0, 300) ?? "")
    if (heard.length !== 1) return at("Mcp.tools: the function was not called once", `${heard.length} calls; the transcript ${JSON.stringify(reply.value.transcript).slice(0, 300)}`)
    const d2 = differs(v, heard[0])
    if (d2) return at("Mcp.tools: the function hears another value", `at ${d2.path || "its top"}, ${showV(d2.a)} came as ${showV(d2.b)}`)
    stats.mcp++
    return undefined
  })), "20 seconds"))
  return Exit.isSuccess(r) ? r.value : at("MCP: the round trip failed", first(r.cause))
})

// ---------------------------------------------------------------- the suite

// ---------------------------------------------------------------- renamed keys beside JSON strings (pass 127)
//
// A struct with renamed keys (`encodeKeys`) whose fields include several JSON strings (`fromJsonString`) of different
// contents: each JSON string must be shown to the model, and checked, with its own content. Every JSON string is one
// AST in Effect's encoded side, so `withContents` paired every one with the first such field: the model was shown the
// wrong content and its finish params refused for good ("step limit"). Every shape: how the keys are renamed, how
// many JSON strings, which contents, and where a plain field sits.
const RENAMINGS = ["absent keys only", "one JSON field renamed", "every field renamed", "two JSON fields swapped", "a JSON field to an integer key"] as const
const JSON_COUNTS = ["2", "3"] as const
const CONTENTS = ["struct and string", "number and enum", "record and suspended enum"] as const
const PLAIN = ["none", "first", "between"] as const
const renamingDims = [dimension("renaming", RENAMINGS), dimension("JSON fields", JSON_COUNTS), dimension("contents", CONTENTS), dimension("plain field", PLAIN)]
const renamingCase = (row: Record<string, string>): G => {
  const pair: ReadonlyArray<G> = row["contents"] === "struct and string" ? [{ t: "Struct", fields: [{ k: "k0", g: { t: "Prim", k: "Number" }, opt: "required" }] }, { t: "Prim", k: "String" }]
    : row["contents"] === "number and enum" ? [{ t: "Prim", k: "Number" }, { t: "Enum", which: 0 }]
    : [{ t: "Record", key: "Lits", value: { t: "Tpl", which: 0 } }, { t: "Suspend", inner: { t: "Enum", which: 1 } }]
  const contents: ReadonlyArray<G> = row["JSON fields"] === "3" ? [...pair, { t: "Array", inner: { t: "Prim", k: "Boolean" }, nonEmpty: false }] : pair
  const jsonKeys: ReadonlyArray<Key> = ["k0", "k1", "value"].slice(0, contents.length) as ReadonlyArray<Key>
  const jsonFields: Array<Field> = contents.map((c, i) => ({ k: jsonKeys[i]!, g: { t: "FromJsonString", inner: c }, opt: "required" }))
  const plain: Field = { k: "_tag", g: { t: "Prim", k: "String" }, opt: "required" }
  const fields = row["plain field"] === "first" ? [plain, ...jsonFields] : row["plain field"] === "between" ? [jsonFields[0]!, plain, ...jsonFields.slice(1)] : jsonFields
  const mapping: Partial<Record<Key, string>> = row["renaming"] === "absent keys only" ? (row["plain field"] === "none" ? { _tag: "t" } : {})
    : row["renaming"] === "one JSON field renamed" ? { k1: "x1" }
    : row["renaming"] === "every field renamed" ? Object.fromEntries(fields.map((f, i) => [f.k, `x${i}`]))
    : row["renaming"] === "two JSON fields swapped" ? { k0: "k1", k1: "k0" }
    : { k1: "7" }
  return { t: "EncodeKeys", fields, mapping }
}

// (the causes adversarial pass 100 found are fixed: none is known)
const KNOWN: ReadonlyArray<Known> = []
const started = Date.now()
finish(Effect.gen(function* () {
  const renamingCoverage = new Coverage("structured: renamed keys beside JSON strings", renamingDims)
  yield* shapePass<G, never>("a struct with renamed keys and several JSON strings: each JSON string is shown and checked with its own content, and Harness.structured reads the model's JSON back exactly", renamingCoverage,
    combinations(renamingDims), renamingCase, specs, showG)
  renamingCoverage.report()
  yield* property("for every Schema of the grammar checkJson accepts, a value's JSON is what the model is shown it may send (a tool's JSON Schema, the finish tool's, ClaudeAgent's outputFormat), the harness accepts it, and Harness.structured reads it back exactly", grammar(3), specs,
    { runs: runs(200), size: 10, display: showG, limit: "900 seconds", known: KNOWN })
  console.log(`# ${stats.schemas} Schemas, ${stats.accepted} accepted by checkJson; ${stats.values} values, ${stats.checked} checked, ${stats.encodeRefused} refused at encode; ${stats.sent} model-sent JSON values the harness accepted; ${stats.toolkitSent} model-sent params Fn.toolkit accepted; ${stats.nodeParse} dropped as Node's JSON.parse (decision 280) (${Date.now() - started} ms)`)
  yield* property("on a sample, Harness.structured over a loop harness (its model reading the finish tool it is given) and over ClaudeAgent.harness (its SDK the outputFormat) answers the value the model gave", grammar(3), endToEnd,
    { runs: Math.max(20, Math.floor(runs(200) / 10)), size: 10, display: showG, limit: "900 seconds", known: KNOWN })
  console.log(`# ${stats.mcp} sampled values crossed Mcp.serve and Mcp.tools end to end; structured ran in ${Date.now() - started} ms`)
}))
