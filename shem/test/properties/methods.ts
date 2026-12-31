/**
 * Property suite: the method list (ticket 459) agrees with `Http.openApi` (`shem schema --openapi`, ticket 61). Each
 * case is a document of two actor types: `a`, whose method set is none, one or many, and `b`, with one method, both of
 * the row's shapes. What `GET /<actor>?methods` serves (`methodsBody`, the body every router answers) must name the
 * methods the document's call paths name (`/<actor>/{key}/<method>`), in order, and give each part the Schema the
 * document gives it: the argument (the JSON request body, or an NDJSON body's `argument` line), the result (the 200,
 * or its `result` line), the elements emitted and received (the `element` lines) and the error (the 422, or its
 * `error` line), compared through their references (the served `#/$defs/...` and the document's
 * `#/components/schemas/...`), and none where the document has none. The body also survives JSON text unchanged.
 *
 * Shapes (decision 289): every combination of the dimensions to a bounded depth (every pair: the product is large),
 * each declared shape generated, with coverage. The argument's and result's shapes are the Schema shapes of
 * ./desc.ts's descriptions (every constructor), their inner part a leaf, a struct, or a struct within an array within
 * a union (depth 3); the method's kind (a plain call, one that emits, one that receives) and whether it declares an
 * error. `npm test` runs it fast (each shape once).
 */
import { Effect } from "effect"
import { Actor, Http } from "../../src/shem/index.js"
import { methodsBody } from "../../src/shem/internal/openapi.js"
import type { Failure } from "./common.js"
import { fail, finish, markFailed, show } from "./common.js"
import type { Desc } from "./desc.js"
import { build, showDesc } from "./desc.js"
import { combinations, Coverage, dimension, shapePass, type Row } from "./shapes.js"

type J = Record<string, any>

// ---------------------------------------------------------------- the shapes

/** Every constructor of ./desc.ts's descriptions: the argument's and result's shapes. */
const CLASSES = ["Void", "Undefined", "Never", "Null", "Number", "String", "Boolean", "Literal", "Literals", "Enum", "Template",
  "Union", "Reuse", "Suspend", "SelfRec", "Brand", "Struct", "Array", "UndefinedOr", "NullOr"] as const
type Class = typeof CLASSES[number]
/** What a composite shape holds: a leaf, a struct, or a struct within an array within a union (depth 3). */
const INNERS = ["leaf", "struct", "nested"] as const
type Inner = typeof INNERS[number]
const innerOf = (i: Inner): Desc =>
  i === "leaf" ? { t: "Number" }
  : i === "struct" ? { t: "Struct", fields: [{ d: { t: "String" }, opt: "required" }, { d: { t: "Boolean" }, opt: "optionalKey" }] }
  : { t: "Union", members: [{ t: "Array", inner: { t: "Struct", fields: [{ d: { t: "NullOr", inner: { t: "Number" } }, opt: "optional" }] } }, { t: "Literal", v: "x" }] }
/** A description of a shape, its composite parts holding `inner`. */
const descOf = (c: Class, inner: Inner): Desc => {
  const d = innerOf(inner)
  switch (c) {
    case "Void": case "Undefined": case "Never": case "Null": case "Number": case "String": case "Boolean": return { t: c }
    case "Literal": return { t: "Literal", v: "a" }
    case "Literals": return { t: "Literals", vs: ["a", 1, true] }
    case "Enum": return { t: "Enum", entries: [["A", "a"], ["B", 1]] }
    case "Template": return { t: "Template", parts: [{ t: "Lit", v: "id-" }, { t: "Number" }] }
    case "Union": return { t: "Union", members: [d, { t: "String" }] }
    case "Reuse": return { t: "Reuse", member: d, times: 2 }
    case "Suspend": return { t: "Suspend", inner: d }
    case "SelfRec": return { t: "SelfRec", inner: d, via: "array" }
    case "Brand": return { t: "Brand", inner: { t: "Number" } }
    case "Struct": return { t: "Struct", fields: [{ d, opt: "required" }, { d: { t: "String" }, opt: "optionalKey" }] }
    case "Array": return { t: "Array", inner: d }
    case "UndefinedOr": case "NullOr": return { t: c, inner: d }
  }
}

const counts = dimension("methods", ["none", "one", "many"] as const)
const argument = dimension("argument", CLASSES)
const result = dimension("result", CLASSES)
const inner = dimension("inner", INNERS)
const kind = dimension("kind", ["plain", "emits", "receives"] as const)
const error = dimension("error", ["none", "declared"] as const)
const dims = [counts, argument, result, inner, kind, error]

interface Case { readonly row: Row; readonly argument: Desc; readonly result: Desc }
const caseOf = (row: Row): Case => ({ row, argument: descOf(row["argument"] as Class, row["inner"] as Inner), result: descOf(row["result"] as Class, row["inner"] as Inner) })
const shown = (c: Case) => `${JSON.stringify(c.row)}\n    argument: ${showDesc(c.argument)}\n    result: ${showDesc(c.result)}`

/** The row's method: its argument, and its result as what it answers, emits or receives (by its kind), and its error. */
const methodOf = (c: Case) => {
  const a = build(c.argument), r = build(c.result)
  const k = c.row["kind"], withError = c.row["error"] === "declared" ? { error: build({ t: "Literal", v: "nope" }) } : {}
  return k === "plain" ? { argument: a, result: r, ...withError }
    : k === "emits" ? { argument: a, emits: r, result: build({ t: "String" }), ...withError }
    : { argument: a, receives: r, result: build({ t: "Number" }), ...withError }
}
/** The case's definitions: `a` with none, one or many methods, `b` with one, each of the row's shapes. */
const definitionsOf = (c: Case) => {
  const m = methodOf(c)
  const others = { other: { argument: build({ t: "Struct", fields: [{ d: { t: "Number" }, opt: "required" }] }), result: build({ t: "String" }) }, last: { result: build({ t: "Void" }) } }
  const methods = c.row["methods"] === "none" ? {} : c.row["methods"] === "one" ? { m: m } : { first: m, ...others, again: m }
  return [Actor.define("a", { methods } as never), Actor.define("b", { methods: { m } } as never)] as const
}

// ---------------------------------------------------------------- the comparison

/**
 * Whether a served JSON Schema (its references into its own `$defs`) and the document's (into
 * `components.schemas`) are the same schema: the same keys and values at every place, a reference on one side
 * exactly where the other has one, and the schemas they reach the same in turn (each pair compared once, so
 * recursive schemas end). Why not, if they are not.
 */
const sameSchema = (served: unknown, doc: J, given: unknown): string | undefined => {
  const defs = (typeof served === "object" && served !== null ? (served as J).$defs : undefined) ?? {}
  const seen = new Set<string>()
  const go = (a: unknown, b: unknown, at: string): string | undefined => {
    if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return Object.is(a, b) ? undefined : `${at}: ${show(a)} served, ${show(b)} in the document`
    if (Array.isArray(a) !== Array.isArray(b)) return `${at}: an array on one side only`
    if (Array.isArray(a)) {
      if (a.length !== (b as Array<unknown>).length) return `${at}: ${a.length} items served, ${(b as Array<unknown>).length} in the document`
      for (let i = 0; i < a.length; i++) { const w = go(a[i], (b as Array<unknown>)[i], `${at}[${i}]`); if (w !== undefined) return w }
      return undefined
    }
    const ra = (a as J).$ref, rb = (b as J).$ref
    if (typeof ra === "string" || typeof rb === "string") {
      if (typeof ra !== "string" || typeof rb !== "string") return `${at}: a reference on one side only (${ra ?? rb})`
      if (!ra.startsWith("#/$defs/") || !rb.startsWith("#/components/schemas/")) return `${at}: references ${ra} and ${rb}`
      const pair = `${ra}\u0000${rb}`
      if (seen.has(pair)) return undefined
      seen.add(pair)
      const ta = defs[decodeURIComponent(ra.slice(8))], tb = doc.components?.schemas?.[decodeURIComponent(rb.slice(21))]
      if (ta === undefined || tb === undefined) return `${at}: ${ta === undefined ? ra : rb} reaches nothing`
      const rest = (o: J) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== "$ref"))
      return go(ta, tb, `${at} -> ${ra}`) ?? go(rest(a as J), rest(b as J), at)
    }
    const ka = Object.keys(a).sort(), kb = Object.keys(b).sort()
    if (JSON.stringify(ka) !== JSON.stringify(kb)) return `${at}: keys ${JSON.stringify(ka)} served, ${JSON.stringify(kb)} in the document`
    for (const k of ka) { const w = go((a as J)[k], (b as J)[k], `${at}.${k}`); if (w !== undefined) return w }
    return undefined
  }
  // (the served schema's definitions sit at its root, beside it: the document's, in its components)
  const root = typeof served === "object" && served !== null && !Array.isArray(served) ? Object.fromEntries(Object.entries(served).filter(([k]) => k !== "$defs")) : served
  return go(root, given, "")
}

/** What is wrong with the method list of `d` against the document (none, if they agree). */
const agree = (d: ReturnType<typeof definitionsOf>[number], doc: J): Failure | undefined => {
  const body = methodsBody(d as never)
  const actor = d.name as string
  if (JSON.stringify(JSON.parse(JSON.stringify(body))) !== JSON.stringify(body)) return fail(`${actor}: the body does not survive JSON text`)
  if (body.actor !== actor) return fail(`${actor}: the body names ${body.actor}`)
  const prefix = `/${encodeURIComponent(actor)}/{key}/`
  const paths = Object.keys(doc.paths).filter((p) => p.startsWith(prefix) && !p.includes("/receipts")).map((p) => decodeURIComponent(p.slice(prefix.length)))
  const names = body.methods.map((m) => m.name)
  if (JSON.stringify(paths) !== JSON.stringify(names)) return fail(`${actor}: the document's call paths name ${JSON.stringify(paths)}, the method list ${JSON.stringify(names)}`)
  for (const m of body.methods) {
    const op = doc.paths[`${prefix}${encodeURIComponent(m.name)}`].post as J
    const json = op.requestBody?.content?.["application/json"]?.schema
    const lines = op.requestBody?.content?.["application/x-ndjson"]?.schema?.anyOf as ReadonlyArray<J> | undefined
    const ok200 = op.responses["200"].content as J
    const answer = ok200["application/json"]?.schema
    const answerLines = ok200["application/x-ndjson"]?.schema?.anyOf as ReadonlyArray<J> | undefined
    const line = (ls: ReadonlyArray<J> | undefined, key: string) => ls?.find((l) => l.required?.[0] === key)?.properties?.[key]
    const parts: ReadonlyArray<readonly [string, unknown, unknown]> = [
      ["argument", (m as J).argument, lines !== undefined ? line(lines, "argument") : json],
      ["result", m.result, answerLines !== undefined ? line(answerLines, "result") : answer],
      ["emits", (m as J).emits, line(answerLines, "element")],
      ["receives", (m as J).receives, line(lines, "element")],
      ["error", (m as J).error, answerLines !== undefined ? line(answerLines, "error") : op.responses["422"]?.content?.["application/json"]?.schema?.properties?.error]
    ]
    for (const [part, served, documented] of parts) {
      if (served === undefined && documented === undefined) continue
      if (served === undefined || documented === undefined) return fail(`${actor}.${m.name}.${part}: ${served === undefined ? "not served, but in the document" : "served, but not in the document"}`)
      const why = sameSchema(served, doc, documented)
      if (why !== undefined) return fail(`${actor}.${m.name}.${part}${why}`)
    }
  }
  return undefined
}

const check = (c: Case): Failure | undefined => {
  let defs: ReturnType<typeof definitionsOf>
  try { defs = definitionsOf(c) } catch (e) { return fail(`the definitions were refused: ${(e as Error).message.split("\n")[0]}`) }
  const doc = Http.openApi(defs) as J
  for (const d of defs) { const f = agree(d, doc); if (f !== undefined) return f }
  return undefined
}

// ---------------------------------------------------------------- the suite

/** The comparison's own planted mistakes: each must be refused, or the suite proves nothing. */
const mutantsCaught = (): Failure | undefined => {
  const c = caseOf({ methods: "many", argument: "SelfRec", result: "Struct", inner: "nested", kind: "receives", error: "declared" })
  const defs = definitionsOf(c)
  const doc = Http.openApi(defs) as J
  const twins: ReadonlyArray<readonly [string, J]> = [
    ["a path dropped", { ...doc, paths: Object.fromEntries(Object.entries(doc.paths).filter(([p]) => !p.startsWith("/a/{key}/other"))) }],
    ["a component changed", { ...doc, components: { ...doc.components, schemas: Object.fromEntries(Object.entries(doc.components.schemas ?? {}).map(([k, v]) => [k, { ...(v as J), description: "x" }])) } }],
    ["an error dropped", JSON.parse(JSON.stringify(doc).replaceAll('{"type":"object","properties":{"error":', '{"type":"object","properties":{"error_":'))]
  ]
  for (const [how, twin] of twins) if (defs.every((d) => agree(d, twin) === undefined)) return fail(`a document with ${how} agrees with the method list`)
  return undefined
}

finish(Effect.gen(function* () {
  const coverage = new Coverage("methods: the method list and the OpenAPI document", dims)
  yield* shapePass("the method list names the OpenAPI document's call paths, in order, with the document's Schema for each part (argument, result, emits, receives, error) and none where it has none", coverage,
    combinations(dims), caseOf, check, shown)
  coverage.report()
  const caught = mutantsCaught()
  console.log(caught === undefined ? "ok - the comparison refuses a document with a path dropped, a component changed or an error dropped" : `not ok - the comparison's mutants: ${caught.reason}`)
  if (caught !== undefined) markFailed()
}) as Effect.Effect<void>)
