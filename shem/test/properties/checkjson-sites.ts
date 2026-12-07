/**
 * Property suite: `checkJson` at every site a Schema can be given. Decisions
 * 257 and 274–277 each found one place that took a Schema without the JSON
 * check its siblings ran (a state, a decision, a mode's case, an inline
 * result), so a value its JSON cannot carry was garbled on a replay rather
 * than refused when the program was built. This suite enumerates the sites
 * and plugs into each a Schema generated from the JSON grammar (the
 * json-grammar suite's, copied below: that file runs its suite when
 * imported):
 *
 * - definitions: `Fn.define`'s argument, result, error, yields and receives;
 *   `Actor.define`'s constructor (as a Schema and as a named field) and a
 *   method's five parts (a tool's parameters, `Http.handler`'s bodies and
 *   `Mcp.serve`'s tools are these parts);
 * - states: `Actor.implement`, `Child.invocation`, `Child.request`,
 *   `Child.mode`, `Core.invocation`, `Core.request`;
 * - `Core` decisions; `Child.modes` cases given as a Schema;
 * - inline parts: `Child.mode`'s argument, result and emit;
 *   `Child.request`'s and `Core.request`'s emit;
 * - `Harness.structured`.
 *
 * Oracle: each site refuses (throws when built) every Schema `checkJson`
 * refuses, and accepts every Schema it accepts (a site's own documented
 * rule aside: a decision may not admit undefined).
 *
 * A second property covers the one site that makes its Schemas itself:
 * `Mcp.tools` imports a server's JSON Schemas. A JSON Schema generated from
 * each grammar Schema (`Schema.toJsonSchemaDocument`), as an MCP tool's
 * input, must import as an argument Schema `checkJson` accepts (or the tool
 * be refused): its definitions skip `define`, so nothing else checks them,
 * and a native harness, `Fn.toolkit`, `Mcp.serve` and `Http.handler` take
 * them as they come. An imported Schema holds only plain JSON (no class,
 * declaration instance or undefined), so it always crosses exactly: a
 * refusal here is `checkJson` refusing too much.
 *
 * Environment: `SHEM_PROPERTY_RUNS`, `SHEM_PROPERTY_SEED` (./common.ts).
 */
import { Arbitrary, Effect, Schema, SchemaTransformation } from "effect"
import * as Core from "../../src/shem/core.js"
import { Actor, Child, Fn, Harness, Mcp } from "../../src/shem/index.js"
import { checkJson } from "../../src/shem/internal/json.js"
import type { Failure, Known } from "./common.js"
import { elementOf, fail, finish, int, oneOf, property, runs } from "./common.js"

// ---------------------------------------------------------------- the grammar (as test/properties/json-grammar.ts)

type Key = "k0" | "k1" | "_tag" | "value"
type Opt = "required" | "optionalKey" | "optional"
type Field = { readonly k: Key; readonly g: G; readonly opt: Opt }
type Prim = "String" | "Number" | "Finite" | "Int" | "Boolean" | "BigInt" | "Symbol" | "Null" | "Undefined" | "Void" | "Unknown" | "Json"
type Leaf = "Date" | "Duration" | "BigDecimal" | "Uint8Array" | "URL" | "NumberFromString"
type Tag = "A" | "B" | "Some" | "Success"
type G =
  | { readonly t: "Prim"; readonly k: Prim }
  | { readonly t: "Lit"; readonly v: string | number | boolean | bigint }
  | { readonly t: "Lits"; readonly vs: ReadonlyArray<string | number | boolean> }
  | { readonly t: "Leaf"; readonly k: Leaf }
  | { readonly t: "Struct"; readonly fields: ReadonlyArray<Field> }
  | { readonly t: "Record"; readonly key: "String" | "Tpl" | "Lits"; readonly value: G }
  | { readonly t: "Tuple"; readonly elements: ReadonlyArray<G> }
  | { readonly t: "Array"; readonly inner: G }
  | { readonly t: "Union"; readonly members: ReadonlyArray<G> }
  | { readonly t: "Suspend"; readonly inner: G }
  | { readonly t: "Class"; readonly fields: ReadonlyArray<Field>; readonly tag?: Tag }
  | { readonly t: "Option" | "Set"; readonly inner: G }
  | { readonly t: "Map"; readonly a: G; readonly b: G }
  | { readonly t: "EncodeKeys"; readonly fields: ReadonlyArray<Field> }
  | { readonly t: "FromJsonString" | "Wrap" | "NullOr" | "UndefinedOr" | "NullishOr"; readonly inner: G }

const prims: ReadonlyArray<Prim> = ["String", "Finite", "Number", "Int", "Boolean", "BigInt", "Null", "Undefined", "Void", "Unknown", "Json", "Symbol"]
const leafG: Arbitrary.Arbitrary<G> = oneOf<G>(
  Arbitrary.map(elementOf(prims), (k): G => ({ t: "Prim", k })),
  Arbitrary.map(elementOf<string | number | boolean | bigint>(["a", 1, true, "Some", 5n]), (v): G => ({ t: "Lit", v })),
  Arbitrary.map(Arbitrary.array(elementOf<string | number | boolean>(["a", "b", 1, false]), { minLength: 1, maxLength: 3 }), (vs): G => ({ t: "Lits", vs: [...new Set(vs)] })),
  Arbitrary.map(elementOf<Leaf>(["Date", "Duration", "BigDecimal", "Uint8Array", "URL", "NumberFromString"]), (k): G => ({ t: "Leaf", k })))
const fieldsOf = (sub: Arbitrary.Arbitrary<G>): Arbitrary.Arbitrary<ReadonlyArray<Field>> =>
  Arbitrary.map(Arbitrary.array(Arbitrary.all({ k: elementOf<Key>(["k0", "k1", "_tag", "value"]), g: sub, opt: elementOf<Opt>(["required", "optionalKey", "optional"]) }), { minLength: 1, maxLength: 3 }),
    (fs) => [...new Map(fs.map((f) => [f.k, f])).values()])
const grammar = (depth: number): Arbitrary.Arbitrary<G> => {
  if (depth <= 0) return leafG
  const sub = grammar(depth - 1)
  const wrap = (t: "FromJsonString" | "Wrap" | "NullOr" | "UndefinedOr" | "NullishOr" | "Option" | "Set" | "Suspend") => Arbitrary.map(sub, (inner): G => ({ t, inner } as G))
  return oneOf<G>(leafG,
    Arbitrary.map(fieldsOf(sub), (fields): G => ({ t: "Struct", fields })),
    Arbitrary.map(Arbitrary.array(sub, { minLength: 2, maxLength: 3 }), (members): G => ({ t: "Union", members })),
    Arbitrary.map(Arbitrary.array(sub, { minLength: 2, maxLength: 3 }), (members): G => ({ t: "Union", members })),
    Arbitrary.map(Arbitrary.all([elementOf(["String", "Tpl", "Lits"] as const), sub]), ([key, value]): G => ({ t: "Record", key, value })),
    Arbitrary.map(Arbitrary.array(sub, { maxLength: 2 }), (elements): G => ({ t: "Tuple", elements })),
    Arbitrary.map(sub, (inner): G => ({ t: "Array", inner })),
    wrap("Suspend"),
    Arbitrary.map(Arbitrary.all([fieldsOf(sub), elementOf<Tag | undefined>([undefined, "A", "Some"])]), ([fields, tag]): G => ({ t: "Class", fields: fields.filter((f) => f.k !== "_tag"), ...(tag ? { tag } : {}) })),
    wrap("Option"), wrap("Set"), Arbitrary.map(Arbitrary.all([sub, sub]), ([a, b]): G => ({ t: "Map", a, b })),
    Arbitrary.map(fieldsOf(sub), (fields): G => ({ t: "EncodeKeys", fields })),
    wrap("FromJsonString"), wrap("Wrap"), wrap("NullOr"), wrap("UndefinedOr"), wrap("NullishOr"))
}
const showField = (f: Field) => `${f.k}${f.opt === "required" ? "" : f.opt === "optionalKey" ? "?" : "?:undefined|"}: ${showG(f.g)}`
const showG = (g: G): string => {
  switch (g.t) {
    case "Prim": return g.k
    case "Lit": return typeof g.v === "bigint" ? `Literal(${g.v}n)` : `Literal(${JSON.stringify(g.v)})`
    case "Lits": return `Literals(${JSON.stringify(g.vs)})`
    case "Leaf": return g.k
    case "Struct": return `Struct({ ${g.fields.map(showField).join(", ")} })`
    case "Record": return `Record(${g.key === "String" ? "String" : g.key === "Tpl" ? "`k${string}`" : `Literals(["a","b"])`}, ${showG(g.value)})`
    case "Tuple": return `Tuple([${g.elements.map(showG).join(", ")}])`
    case "Array": return `Array(${showG(g.inner)})`
    case "Union": return `Union([${g.members.map(showG).join(", ")}])`
    case "Suspend": return `suspend(${showG(g.inner)})`
    case "Class": return `${g.tag ? `TaggedClass(${g.tag}, ` : "Class("}{ ${g.fields.map(showField).join(", ")} })`
    case "Option": case "Set": return `${g.t === "Set" ? "ReadonlySet" : "Option"}(${showG(g.inner)})`
    case "Map": return `ReadonlyMap(${showG(g.a)}, ${showG(g.b)})`
    case "EncodeKeys": return `Struct({ ${g.fields.map(showField).join(", ")} }).encodeKeys(k0→x0, _tag→t)`
    case "FromJsonString": case "Wrap": case "NullOr": case "UndefinedOr": case "NullishOr": return `${g.t}(${showG(g.inner)})`
  }
}
let classes = 0
const fieldsSchema = (fields: ReadonlyArray<Field>) => Object.fromEntries(fields.map((f) => {
  const s = build(f.g)
  return [f.k, f.opt === "required" ? s : f.opt === "optionalKey" ? Schema.optionalKey(s as never) : Schema.optional(s as never)]
}))
const built = new WeakMap<G, Schema.Top>()
const build = (g: G): Schema.Top => {
  const hit = built.get(g)
  if (hit) return hit
  let out: Schema.Top
  switch (g.t) {
    case "Prim": out = (Schema as unknown as Record<string, Schema.Top>)[g.k]!; break
    case "Lit": out = Schema.Literal(g.v as never); break
    case "Lits": out = Schema.Literals(g.vs as never); break
    case "Leaf": out = g.k === "Date" ? Schema.Date : g.k === "Duration" ? Schema.Duration : g.k === "BigDecimal" ? Schema.BigDecimal : g.k === "Uint8Array" ? Schema.Uint8Array : g.k === "URL" ? Schema.URL : Schema.NumberFromString; break
    case "Struct": out = Schema.Struct(fieldsSchema(g.fields) as never); break
    case "Record": out = Schema.Record((g.key === "String" ? Schema.String : g.key === "Tpl" ? Schema.TemplateLiteral(["k", Schema.String]) : Schema.Literals(["a", "b"])) as never, build(g.value) as never); break
    case "Tuple": out = Schema.Tuple(g.elements.map(build) as never); break
    case "Array": out = Schema.Array(build(g.inner) as never); break
    case "Union": out = Schema.Union(g.members.map(build) as never); break
    case "Suspend": { const inner = build(g.inner); out = Schema.suspend(() => inner as never); break }
    case "Class": {
      const n = ++classes
      out = g.tag ? class extends Schema.TaggedClass<unknown>(`KTagged${n}`)(g.tag, fieldsSchema(g.fields) as any) {} as never
        : class extends Schema.Class<unknown>(`KClass${n}`)(fieldsSchema(g.fields) as any) {} as never
      break
    }
    case "Option": out = Schema.Option(build(g.inner) as never); break
    case "Set": out = Schema.ReadonlySet(build(g.inner) as never); break
    case "Map": out = Schema.ReadonlyMap(build(g.a) as never, build(g.b) as never); break
    case "EncodeKeys": {
      const names = new Set(g.fields.map((f) => f.k))
      const mapping = Object.fromEntries([["k0", "x0"], ["_tag", "t"]].filter(([k]) => names.has(k as Key)))
      out = (Schema.Struct(fieldsSchema(g.fields) as never) as unknown as { pipe: (f: unknown) => Schema.Top }).pipe(Schema.encodeKeys(mapping as never))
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
    case "NullOr": out = Schema.NullOr(build(g.inner) as never); break
    case "UndefinedOr": out = Schema.UndefinedOr(build(g.inner) as never); break
    case "NullishOr": out = Schema.NullishOr(build(g.inner) as never); break
  }
  built.set(g, out)
  return out
}

/**
 * A grammar term, biased towards Schemas `checkJson` refuses: one of the generated terms, or a generated term
 * put beside a shape that makes a refused union with it (null, undefined and a value that may write as
 * `{"$undefined":true}`; a class beside a struct of its fields; a record beside a `Duration`), or inside a
 * JSON string with a declaration.
 */
const refusedShape = (sub: Arbitrary.Arbitrary<G>): Arbitrary.Arbitrary<G> => oneOf<G>(
  Arbitrary.map(sub, (g): G => ({ t: "Union", members: [{ t: "Prim", k: "Null" }, { t: "Prim", k: "Undefined" }, g] })),
  Arbitrary.map(sub, (g): G => ({ t: "NullishOr", inner: { t: "Union", members: [g, { t: "Prim", k: "Unknown" }] } })),
  Arbitrary.map(fieldsOf(sub), (fields): G => ({ t: "Union", members: [{ t: "Struct", fields }, { t: "Class", fields: fields.filter((f) => f.k !== "_tag") }] })),
  Arbitrary.map(sub, (g): G => ({ t: "Union", members: [{ t: "Record", key: "String", value: g }, { t: "Leaf", k: "Duration" }] })),
  Arbitrary.map(sub, (g): G => ({ t: "FromJsonString", inner: { t: "Struct", fields: [{ k: "k0", g: { t: "Leaf", k: "Date" }, opt: "required" }, { k: "k1", g, opt: "required" }] } })),
  Arbitrary.map(sub, (g): G => ({ t: "Struct", fields: [{ k: "k0", g: { t: "Union", members: [{ t: "Prim", k: "Null" }, { t: "Prim", k: "Undefined" }, { t: "Prim", k: "Json" }, g] }, opt: "required" }] })),
  Arbitrary.map(sub, (g): G => ({ t: "Array", inner: { t: "Union", members: [{ t: "Prim", k: "Null" }, { t: "Prim", k: "Void" }, { t: "Record", key: "String", value: g }] } })))
const terms: Arbitrary.Arbitrary<G> = oneOf<G>(grammar(2), refusedShape(grammar(1)), grammar(2), refusedShape(grammar(1)))

// ---------------------------------------------------------------- the sites

let made = 0
const nm = (p: string) => `k${p}${++made}`
const Host = Actor.define("ksiteshost", { methods: { m: { argument: Schema.String, result: Schema.String } } })
const F0 = Fn.define("ksitesf", { argument: Schema.String, result: Schema.String })
/** A site: given a Schema, build what takes it there (throwing if it is refused). */
interface Site { readonly name: string; readonly build: (s: Schema.Top) => unknown; readonly ownRule?: (s: Schema.Top) => boolean }
const any = (x: unknown) => x as never
const admitsUndefined = (s: Schema.Top) => { try { return Schema.is(s as never)(undefined) } catch { return false } }
const SITES: ReadonlyArray<Site> = [
  ...(["argument", "result", "error", "yields", "receives"] as const).map((part): Site => ({ name: `Fn.define: the ${part}`, build: (s) => Fn.define(nm("f"), any({ [part]: s })) })),
  { name: "Actor.define: the constructor (a Schema)", build: (s) => Actor.define(nm("a"), any({ make: s, methods: {} })) },
  { name: "Actor.define: a constructor field", build: (s) => Actor.define(nm("a"), any({ make: { f: s }, methods: {} })) },
  ...(["argument", "result", "error", "yields", "receives"] as const).map((part): Site => ({ name: `Actor.define: a method's ${part}`, build: (s) => Actor.define(nm("a"), any({ methods: { m: { [part]: s } } })) })),
  { name: "Actor.implement: the state", build: (s) => Actor.implement(Host)(any({ state: s, init: () => null, methods: { m: ({ succeed }: any) => [succeed("x")] } })) },
  { name: "Child.invocation: the state", build: (s) => Child.invocation(Host.methods.m, any({ state: s, init: () => null })) },
  { name: "Child.request: the state", build: (s) => Child.request(F0, any({ state: s, init: () => null })) },
  { name: "Child.request: the emit", build: (s) => Child.request(F0, any({ emit: s })) },
  { name: "Child.mode: the state", build: (s) => Child.mode(any({ state: s, init: () => null })) },
  { name: "Child.mode: the argument", build: (s) => Child.mode(any({ argument: s })) },
  { name: "Child.mode: the result", build: (s) => Child.mode(any({ result: s })) },
  { name: "Child.mode: the emit", build: (s) => Child.mode(any({ emit: s })) },
  { name: "Child.modes: a case given as a Schema", build: (s) => Child.modes(any({ idle: Schema.Null, c: s })) },
  { name: "Core.invocation: the state", build: (s) => Core.invocation(Host.methods.m, any({ state: s, init: () => null })) },
  { name: "Core.invocation: the decision", build: (s) => Core.invocation(Host.methods.m, any({ decision: s })), ownRule: admitsUndefined },
  { name: "Core.request: the state", build: (s) => Core.request(F0, any({ state: s, init: () => null })) },
  { name: "Core.request: the decision", build: (s) => Core.request(F0, any({ decision: s })), ownRule: admitsUndefined },
  { name: "Core.request: the emit", build: (s) => Core.request(F0, any({ emit: s })) },
  { name: "Harness.structured: the schema", build: (s) => Harness.structured(any({}), s as never) }
]

// ---------------------------------------------------------------- the properties

const firstLine = (e: unknown) => String(e instanceof Error ? e.message : e).split("\n")[0]!.slice(0, 220)
const outcome = (f: () => unknown): string | undefined => { try { f(); return undefined } catch (e) { return firstLine(e) } }
const stats = { schemas: 0, refused: 0, perSite: new Map<string, { refused: number; accepted: number }>(), mcp: 0, mcpNoDoc: 0, mcpRefusedSource: 0, mcpImported: 0 }

/** Known causes, each bucketed by its site's name. */
// (the cause pass 102 found, Child.mode's argument unchecked, is fixed: none is known)
const KNOWN: ReadonlyArray<Known> = []
const sitesAgree = (g: G): Failure | undefined => {
  let s: Schema.Top
  try { s = build(g) } catch (e) { return fail(`the Schema could not be built: ${firstLine(e)}`) }
  stats.schemas++
  const refusal = outcome(() => checkJson("the property", s))
  if (refusal !== undefined) stats.refused++
  const failures: Array<Failure> = []
  for (const site of SITES) {
    const r = outcome(() => site.build(s))
    const tally = stats.perSite.get(site.name) ?? { refused: 0, accepted: 0 }
    if (r === undefined) tally.accepted++; else tally.refused++
    stats.perSite.set(site.name, tally)
    if (refusal !== undefined && r === undefined) failures.push(fail(`${site.name} accepts a Schema checkJson refuses (${refusal})`, KNOWN.find((k) => k.bucket === site.name)?.bucket))
    if (refusal === undefined && r !== undefined && !(site.ownRule?.(s) ?? false)) failures.push(fail(`${site.name} refuses a Schema checkJson accepts: ${r}`))
  }
  // (every site checked, so each site's tally is whole; an unknown cause first)
  return failures.find((f) => f.bucket === undefined) ?? failures[0]
}

/** An MCP server (protocol level, as McpTest's client is) listing one tool whose input is this JSON Schema. */
const sourceOf = (name: string, inputSchema: unknown) => ({
  listTools: () => Effect.succeed({ tools: [{ name, inputSchema }] }),
  callTool: () => Effect.succeed({ content: [{ type: "text", text: "null" }] })
})
// (the cause pass 102 found, checkJson counting a JSON-valued declaration as one decoding otherwise, is fixed)
const MCP_KNOWN: ReadonlyArray<Known> = []
const mcpImports = (g: G) => Effect.gen(function* () {
  let s: Schema.Top
  try { s = build(g) } catch (e) { return fail(`the Schema could not be built: ${firstLine(e)}`) }
  let doc: { readonly schema: unknown; readonly definitions: Record<string, unknown> }
  try { doc = Schema.toJsonSchemaDocument(s as never) as never } catch { stats.mcpNoDoc++; return undefined }
  stats.mcp++
  const input = { type: "object", properties: { a: doc.schema }, required: ["a"], ...(Object.keys(doc.definitions ?? {}).length > 0 ? { $defs: doc.definitions } : {}) }
  const imported = yield* Effect.exit(Mcp.tools(sourceOf(nm("tool"), input) as never))
  if (imported._tag === "Failure") { stats.mcpRefusedSource++; return undefined }
  stats.mcpImported++
  const def = imported.value.definitions[0] as unknown as { readonly schemas: { readonly argument: Schema.Top } }
  const r = outcome(() => checkJson("the imported argument", def.schemas.argument))
  return r === undefined ? undefined : fail(`the tool's input ${JSON.stringify(input).slice(0, 400)} imports as an argument Schema checkJson refuses: ${r}`)
})

const RUNS = runs(400)
const started = Date.now()
finish(Effect.gen(function* () {
  yield* property("every site a Schema can be given refuses exactly the Schemas checkJson refuses (a site's own documented rule aside)", terms, sitesAgree,
    { runs: RUNS, size: 10, display: showG, limit: "600 seconds", known: KNOWN })
  console.log(`# ${stats.schemas} Schemas at ${SITES.length} sites in ${Date.now() - started} ms; checkJson refused ${stats.refused}`)
  for (const [k, t] of stats.perSite) console.log(`#   ${k}: refused ${t.refused}, accepted ${t.accepted}`)
  const mcpStarted = Date.now()
  yield* property("Mcp.tools imports a tool's JSON Schema as an argument Schema checkJson accepts (or refuses the tool)", terms, mcpImports,
    { runs: RUNS, size: 10, display: showG, limit: "600 seconds", known: MCP_KNOWN })
  console.log(`# ${stats.mcp} JSON Schemas offered over MCP in ${Date.now() - mcpStarted} ms (${stats.mcpNoDoc} Schemas had none): ${stats.mcpImported} imported, ${stats.mcpRefusedSource} refused`)
}) as Effect.Effect<void>)
