/**
 * Property suite: the Schema-shape oracle. Shem reads a Schema's AST at run
 * time to decide what its types decide from `Schema.Type`: whether a part has
 * no values (`emptyAst`), takes nothing (`nothingAst`, `takesNothingOf`), has
 * a void member (`voidMember`), may be left out (`mayBeLeftOut`); and it
 * carries values as JSON (`toJson`/`fromJson`). Generated Schemas
 * (./desc.ts) are checked against three oracles:
 *
 * - the compiler: a batch of Schemas is written out as TypeScript in a
 *   scratch folder (never `src/`), with conditional types recording what
 *   `tsc` reads for each type (never, Shem's `Voidish` and `TakesAny`,
 *   `undefined extends T`) and a call `f()` per case recording whether a
 *   parameter of that type may be left out; one `tsc --noEmit` reads them
 *   all, as compile errors;
 * - a reference model of those types (`model` in ./desc.ts), itself checked
 *   against the compiler here, so properties over it can run many cases and
 *   shrink them;
 * - values: `Schema.is` on probes, and whether `Arbitrary.schema` can
 *   produce a value (Effect's arbitrary throws for a Schema with none).
 *
 * The scratch folder is `SHEM_PROPERTY_SCRATCH`, or a fresh one under the
 * system's temporary folder.
 */
import { Arbitrary, Effect, Schema } from "effect"
import { spawnSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { emptyAst, voidMember } from "../../src/shem/internal/function.js"
import { nothingAst } from "../../src/shem/internal/actor.js"
import { checkJson, fromJson, JsonRoundTripError, toJson } from "../../src/shem/internal/json.js"
import { mayBeLeftOut, takesNothingOf } from "../../src/shem/internal/tools.js"
import { brandMarked } from "../../src/shem/internal/function.js"
import type { Failure, Known } from "./common.js"
import { elementOf, fail, finish, oneOf, property, runs, same, seed, show, viaText } from "./common.js"
import type { Desc, Verdicts } from "./desc.js"
import { build, code, desc, holds, model, omitted, parts, showDesc, shrinkDesc, sizeOf, verdictsOf } from "./desc.js"
import { tempDir } from "../temp.js"

const here = dirname(fileURLToPath(import.meta.url))
/** The shem package folder (this file runs from dist/test/properties). */
const shem = resolve(here, "../../..")

// ---------------------------------------------------------------- the run-time readings

/** What Shem's run time reads of a Schema. */
interface Readings {
  readonly emptyAst: boolean
  readonly nothingAst: boolean
  readonly takesNothingOf: boolean
  readonly voidMember: boolean
  readonly mayBeLeftOut: boolean
}
const readings = (s: Schema.Top): Readings => ({
  emptyAst: emptyAst(s.ast as never),
  nothingAst: nothingAst(s.ast as never),
  takesNothingOf: takesNothingOf(s),
  voidMember: voidMember(s.ast as never),
  mayBeLeftOut: mayBeLeftOut(s)
})
/** What the run time should read, given what the types read. */
const expected = (v: Verdicts): Readings => ({
  emptyAst: v.never,
  nothingAst: v.voidish,
  takesNothingOf: v.voidish,
  voidMember: v.omittable,
  // (Shem's types let an argument be left out when it is voidish, `ArgsOf`, or when TypeScript lets the
  // parameter be, a void member, decision 255)
  mayBeLeftOut: v.voidish || v.omittable
})

// ---------------------------------------------------------------- known root causes

/**
 * The root causes this suite has found (see the report). A failing case is
 * put in a cause's bucket only when a rewrite that removes just that cause
 * makes the case pass (or, for JSON, when the values agree once that cause's
 * difference is ignored), so a failure of another cause is not swallowed.
 */
/**
 * Brands: `Schema.brand` keeps the AST it brands (the brand lives on the Schema object), so Shem reads a part
 * branded at its top as TypeScript reads it (`define` marks it, `brandMarked`), and a brand inside a part as if it
 * were not there: the guide's limit (src/shem/README.md, "Definitions": "a brand inside a part (a union's member)
 * as if it were not there"). Cases with a brand anywhere but a part's top are left out of the type properties.
 */
const nestedBrand = (d: Desc): boolean => {
  let top = d
  while (top.t === "Brand") top = top.inner
  return parts(top).some((p) => p.t === "Brand")
}
/** A generated Schema as `define` takes it (a part branded at its top marked). */
const defined = (d: Desc): Schema.Top => brandMarked(build(d))

/** The predicates' disagreements with the verdicts (no buckets). */
const disagreementsOf = (d: Desc, v: Verdicts): ReadonlyArray<{ readonly key: keyof Readings; readonly reason: string }> => {
  const got = readings(defined(d)), want = expected(v)
  return (Object.keys(want) as Array<keyof Readings>).filter((k) => got[k] !== want[k])
    .map((key) => ({ key, reason: `${key} is ${got[key]}, but the type reads ${key === "emptyAst" ? "never" : key === "voidMember" ? "omittable" : key === "mayBeLeftOut" ? "voidish or omittable" : "voidish"}: ${want[key]} (verdicts ${JSON.stringify(v)})` }))
}
/** The predicates' disagreements with the verdicts `verdicts` gives (none for a case with a brand inside a part). */
const disagreements = (d: Desc, verdicts: (d: Desc) => Verdicts, keys?: ReadonlyArray<keyof Readings>): ReadonlyArray<Failure> =>
  nestedBrand(d) ? [] : disagreementsOf(d, verdicts(d)).filter((x) => keys === undefined || keys.includes(x.key)).map(({ reason }) => fail(reason))
/** One failure for a case: the first of no known cause, else the first. */
const firstOf = (fs: ReadonlyArray<Failure>): Failure | undefined => fs.find((f) => f.bucket === undefined) ?? fs[0]

// ---------------------------------------------------------------- the value oracle

const probes: ReadonlyArray<unknown> = [undefined, null, 0, 1, -1, 0.5, "", "a", "b", "c", "a1", "1", true, false, [], [undefined], [null], [1], {}, { f0: undefined }, { f0: 1 }, { f0: "a" }, { f0: null }]
/** Whether a Schema accepts a value (a Schema that recurses for ever accepts nothing). */
const accepts = (s: Schema.Top, v: unknown): boolean => { try { return Schema.is(s as never)(v) } catch { return false } }
/**
 * Whether a description recurses on itself with nothing else of values (`R = Union([A, suspend(() => R)])`, A with
 * none): Effect's arbitrary and `Schema.is` run out of stack or memory on these, so the value oracle skips them
 * (their emptiness is checked against the types above).
 */
const degenerate = (d: Desc): boolean => parts(d).some((p) => p.t === "SelfRec" && p.via === "direct" && model(p.inner).size === 0)
/** Whether Effect's arbitrary can produce a value of the Schema (it throws for one with none). */
const producible = (s: Schema.Top): boolean => {
  try { Effect.runSync(Arbitrary.sampleEffect(Arbitrary.schema(s as never), { count: 2, seed: 1, size: 4 })); return true } catch { return false }
}
/** Whether a Schema has no values, by the value oracle. */
const valueEmpty = (s: Schema.Top): boolean => !producible(s) && !probes.some((p) => accepts(s, p))

// ---------------------------------------------------------------- JSON

/** Values `toJson` refused (`JsonRoundTripError`: their JSON would read back as another value), by property: a
 *  refusal is not garbling, so it is not a failure; an encode that succeeds wrongly still is (adversarial pass 98). */
export const refusals = { values: 0, objects: 0 }
/** Whether `toJson` refused a value because it cannot cross JSON exactly (not another error). */
const refusedAtEncode = (s: Schema.Top, v: unknown): boolean => { try { toJson(s, v); return false } catch (e) { return e instanceof JsonRoundTripError } }
const roundTripOf = (s: Schema.Top, v: unknown): { readonly back?: unknown; readonly threw?: string; readonly json?: unknown; readonly refused?: true } => {
  if (refusedAtEncode(s, v)) return { refused: true }
  try { const json = viaText(toJson(s, v)); return { json, back: fromJson(s, json) } } catch (e) { return { threw: String(e).split("\n")[0]! } }
}
/**
 * A value as JSON gives it back: an optional key whose type has null and undefined left out where it held undefined
 * (there undefined is the key left out: json.ts), and -0 as 0 (JSON text writes -0 as 0: the guide's limit,
 * src/shem/README.md, "Definitions").
 */
export const roundTrip = (d: Desc, v: unknown): Failure | undefined => {
  const r = roundTripOf(build(d), v)
  if (r.refused) { refusals.values++; return undefined }
  if (r.threw !== undefined) return fail(`the round trip threw: ${r.threw}`)
  const want = omitted(d, v)
  return same(r.back, want, { zero: true }) ? undefined : fail(`${show(v)} came back as ${show(r.back)} (JSON ${show(r.json)}), not as ${show(want)}`)
}
/** Simpler cases of a description and a value of it: a simpler description the value is still of, as its type
 *  reads it (undefined where it is void: `Schema.Void` accepts anything at run time). */
const shrinkCase = (x: { readonly d: Desc; readonly v: unknown }) =>
  shrinkDesc(x.d).filter((d) => holds(d, x.v)).map((d) => ({ d, v: x.v }))

// ---------------------------------------------------------------- the compiler oracle

/** Fixed cases, the shapes past fixes named, beside the generated ones. */
const regressions: ReadonlyArray<Desc> = [
  { t: "Union", members: [{ t: "Null" }, { t: "Void" }] },
  { t: "NullOr", inner: { t: "Undefined" } },
  { t: "Union", members: [{ t: "String" }, { t: "Null" }, { t: "Undefined" }] },
  { t: "Union", members: [{ t: "Void" }, { t: "Never" }] },
  { t: "Union", members: [{ t: "Void" }, { t: "Undefined" }] },
  { t: "Union", members: [{ t: "Number" }, { t: "Void" }] },
  { t: "Suspend", inner: { t: "Void" } },
  { t: "Union", members: [] },
  { t: "Reuse", member: { t: "Never" }, times: 2 },
  { t: "Enum", entries: [] },
  { t: "Template", parts: [{ t: "Lit", v: "a" }, { t: "TUnion", parts: [] }] },
  { t: "Brand", inner: { t: "String" } },
  { t: "Struct", fields: [{ d: { t: "Never" }, opt: "required" }] },
  { t: "SelfRec", inner: { t: "Never" }, via: "direct" }
]

/** Write the cases as TypeScript, compile them once, and read back each case's verdicts. */
const compile = (cases: ReadonlyArray<Desc>): { readonly verdicts: ReadonlyArray<Verdicts>; readonly ms: number } => {
  const dir = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), tempDir(join(process.env.SHEM_PROPERTY_SCRATCH, "types-"))) : tempDir(join(tmpdir(), "shem-props-"))
  const lines: Array<string> = [
    `import { Schema } from "effect"`,
    `import type { TakesAny, Voidish } from ${JSON.stringify(join(shem, "dist/src/shem/internal/actor.js"))}`,
    // (one digit per verdict: never, Voidish, TakesAny, undefined extends T)
    "type V<T> = `${[T] extends [never] ? 1 : 0}${Voidish<T> extends true ? 1 : 0}${TakesAny<T> extends true ? 1 : 0}${undefined extends T ? 1 : 0}`"
  ]
  const at: Array<{ verdict: number; call: number }> = []
  cases.forEach((d, i) => {
    const c = code(d, true, `c${i}`)
    lines.push(`// case ${i}: ${showDesc(d)}`, "{", ...c.decls, `const S = ${c.expr}`, `type T = (typeof S)["Type"]`)
    lines.push(`const v: V<T> = "verdict"`)
    const verdict = lines.length
    lines.push(`const f = (_x: T): void => {}`, `f()`)
    at.push({ verdict, call: lines.length })
    lines.push("}")
  })
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }))
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      strict: true, target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", skipLibCheck: true, noEmit: true, types: [],
      paths: { effect: [join(shem, "node_modules/effect/dist/index.d.ts")] }
    },
    files: ["oracle.ts"]
  }, null, 2))
  writeFileSync(join(dir, "oracle.ts"), lines.join("\n") + "\n")
  const started = Date.now()
  const r = spawnSync(join(shem, "node_modules/.bin/tsc"), ["-p", ".", "--pretty", "false"], { encoding: "utf8", cwd: dir })
  const ms = Date.now() - started
  const errors = new Map<number, string>()
  for (const m of r.stdout.matchAll(/^oracle\.ts\((\d+),\d+\): error (TS\d+: .*)$/gm)) errors.set(Number(m[1]), (errors.get(Number(m[1])) ?? "") + m[2])
  const verdicts = at.map(({ verdict, call }, i) => {
    const e = errors.get(verdict)
    const digits = e && /is not assignable to type '"(\d{4})"'/.exec(e)
    if (!digits) throw new Error(`the type oracle could not read case ${i} (${showDesc(cases[i]!)}): ${e ?? "no error at its verdict line"}\n(in ${dir})`)
    errors.delete(verdict)
    const omittable = !errors.has(call)
    errors.delete(call)
    const [n, v, a, u] = [...digits[1]!].map((x) => x === "1")
    return { never: n!, voidish: v!, takesAny: a!, acceptsUndefined: u!, omittable }
  })
  if (errors.size > 0) throw new Error(`the type oracle's file has other errors (in ${dir}):\n${[...errors].slice(0, 10).map(([l, e]) => `  line ${l}: ${e}`).join("\n")}`)
  return { verdicts, ms }
}

/** Report a batch check (no shrinking): the smallest failing case per bucket, as `property` does. */
const batch = (name: string, cases: ReadonlyArray<Desc>, check: (d: Desc, i: number) => Failure | undefined, known: ReadonlyArray<Known>) => {
  const failing = cases.map((d, i) => ({ d, f: check(d, i) })).filter((x): x is { d: Desc; f: Failure } => x.f !== undefined)
  const report = (label: string, of: ReadonlyArray<{ d: Desc; f: Failure }>, mark: string, k?: Known) => {
    if (of.length === 0) { console.log(`ok - ${label}${k ? ` # TODO marked known-failing (${k.bucket}), but passed: remove the mark` : ""}`); return false }
    const smallest = [...of].sort((x, y) => sizeOf(x.d) - sizeOf(y.d))[0]!
    console.log(`not ok - ${label}${mark}\n  counterexample (the smallest of ${of.length} of ${cases.length} cases): ${showDesc(smallest.d)}\n  why: ${smallest.f.reason}`)
    return true
  }
  const unknown = report(name, failing.filter((x) => x.f.bucket === undefined), "")
  for (const k of known) report(`${name} [${k.bucket}]`, failing.filter((x) => x.f.bucket === k.bucket), ` # TODO known: ${k.note}`, k)
  return unknown
}

// ---------------------------------------------------------------- the suite

const RUNS = runs(1000)
/** (values small: a sweep of thousands of cases grows them otherwise) */
const SIZE = 12
const descs = desc(3)
/** Generated descriptions whose Schemas have values (by Effect's arbitrary), with one value each. */
const withValue: Arbitrary.Arbitrary<{ readonly d: Desc; readonly v: unknown }> = Arbitrary.flatMap(
  // (no direct self-recursion, `R = Union([A, suspend(() => R)])`: Effect's own codecs recurse on it without end,
  // out of stack or memory, for a value not of A; Effect's limit, not Shem's)
  Arbitrary.filter(descs, (d) => !parts(d).some((p) => p.t === "SelfRec" && p.via === "direct") && producible(build(d))), (d) => Arbitrary.map(Arbitrary.schema(build(d) as never), (v) => ({ d, v })))
const showCase = (x: { readonly d: Desc; readonly v?: unknown }) => "v" in x ? `${showDesc(x.d)} with the value ${show(x.v)}` : showDesc(x.d)

// ---------------------------------------------------------------- unions of objects (adversarial pass 96)

/** A union of object members, as plain data: structs, records, structs with a rest, classes and tagged classes,
 *  through nested unions and suspensions, whose JSON objects may coincide (no literal key telling them apart). */
type ObjField = { readonly k: "k0" | "k1" | "k2"; readonly ty: "String" | "Number" | "a" | "b"; readonly opt: boolean }
type ObjMember =
  | { readonly t: "Struct" | "Class"; readonly fields: ReadonlyArray<ObjField> }
  | { readonly t: "Tagged"; readonly tag: "A" | "B"; readonly fields: ReadonlyArray<ObjField> }
  | { readonly t: "Record" } | { readonly t: "Rest"; readonly fields: ReadonlyArray<ObjField> }
  | { readonly t: "Nested"; readonly members: ReadonlyArray<ObjMember> } | { readonly t: "Suspend"; readonly member: ObjMember }
  // (adversarial pass 97: a struct of optional keys only, which takes any object; Effect's declarations, whose
  // instances it took; and a recursive class or struct, its union holding itself through a suspension, in an array
  // or a record)
  | { readonly t: "OptStruct"; readonly fields: ReadonlyArray<ObjField> }
  | { readonly t: "Decl"; readonly kind: "Date" | "Option" | "Map" | "Duration" }
  | { readonly t: "Rec"; readonly kind: "Class" | "Struct"; readonly via: "Array" | "Record"; readonly members: ReadonlyArray<ObjMember> }
type ObjUnion = { readonly members: ReadonlyArray<ObjMember> }
const objField: Arbitrary.Arbitrary<ObjField> = Arbitrary.all({ k: elementOf(["k0", "k1", "k2"] as const), ty: elementOf(["String", "Number", "a", "b"] as const), opt: elementOf([true, false]) })
const objFields = Arbitrary.map(Arbitrary.array(objField, { minLength: 1, maxLength: 3 }), (fs) => [...new Map(fs.map((f) => [f.k, f])).values()])
const objMember = (depth: number): Arbitrary.Arbitrary<ObjMember> => {
  const leaf = oneOf<ObjMember>(
    Arbitrary.map(objFields, (fields): ObjMember => ({ t: "Struct", fields })),
    Arbitrary.map(objFields, (fields): ObjMember => ({ t: "Class", fields })),
    Arbitrary.map(Arbitrary.all([elementOf(["A", "B"] as const), objFields]), ([tag, fields]): ObjMember => ({ t: "Tagged", tag, fields })),
    Arbitrary.Constant<ObjMember>({ t: "Record" }),
    Arbitrary.map(objFields, (fields): ObjMember => ({ t: "Rest", fields })),
    Arbitrary.map(objFields, (fields): ObjMember => ({ t: "OptStruct", fields: fields.map((f) => ({ ...f, opt: true })) })),
    Arbitrary.map(elementOf(["Date", "Option", "Map", "Duration"] as const), (kind): ObjMember => ({ t: "Decl", kind })))
  if (depth <= 0) return leaf
  return oneOf<ObjMember>(leaf, leaf,
    Arbitrary.map(Arbitrary.array(objMember(depth - 1), { minLength: 1, maxLength: 3 }), (members): ObjMember => ({ t: "Nested", members })),
    Arbitrary.map(objMember(depth - 1), (member): ObjMember => ({ t: "Suspend", member })),
    Arbitrary.map(Arbitrary.all([elementOf(["Class", "Struct"] as const), elementOf(["Array", "Record"] as const), Arbitrary.array(objMember(0), { minLength: 0, maxLength: 2 })]),
      ([kind, via, members]): ObjMember => ({ t: "Rec", kind, via, members })))
}
const objUnion: Arbitrary.Arbitrary<ObjUnion> = Arbitrary.map(Arbitrary.array(objMember(2), { minLength: 2, maxLength: 4 }), (members) => ({ members }))
const showObj = (m: ObjMember): string => {
  const fs = (fields: ReadonlyArray<ObjField>) => `{ ${fields.map((f) => `${f.k}${f.opt ? "?" : ""}: ${f.ty}`).join(", ")} }`
  switch (m.t) {
    case "Struct": case "Class": return `${m.t}(${fs(m.fields)})`
    case "Tagged": return `TaggedClass(${m.tag}, ${fs(m.fields)})`
    case "Record": return "Record(String, String | Number)"
    case "Rest": return `StructWithRest(${fs(m.fields)}, Record(String, String | Number))`
    case "Nested": return `Union([${m.members.map(showObj).join(", ")}])`
    case "Suspend": return `suspend(${showObj(m.member)})`
    case "OptStruct": return `Struct(${fs(m.fields)})`
    case "Decl": return m.kind === "Option" ? "Option(Finite)" : m.kind === "Map" ? "ReadonlyMap(String, Finite)" : m.kind
    case "Rec": return `Rec${m.kind}({ rk: Finite, kids: ${m.via}(Union([${[...m.members.map(showObj), "suspend(self)"].join(", ")}])) })`
  }
}
const showObjUnion = (u: ObjUnion) => `Union([${u.members.map(showObj).join(", ")}])`
let classes = 0
const builtObj = new WeakMap<object, Schema.Top>()
/** The Schema of a description (one per description: a class is made once, so its values are its instances). */
const buildObj = (m: ObjMember | ObjUnion): Schema.Top => {
  const hit = builtObj.get(m)
  if (hit) return hit
  const fs = (fields: ReadonlyArray<ObjField>) => Object.fromEntries(fields.map((f) => {
    // (finite numbers: a non-finite one's JSON is a string, which `String | Number` reads as a string, primitives'
    // shared JSON, not objects')
    const ty = f.ty === "String" ? Schema.String : f.ty === "Number" ? Schema.Finite : Schema.Literal(f.ty)
    return [f.k, f.opt ? Schema.optionalKey(ty) : ty]
  }))
  const rest = Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite]))
  let out: Schema.Top
  if (!("t" in m)) out = Schema.Union(m.members.map(buildObj) as never)
  else switch (m.t) {
    case "Struct": out = Schema.Struct(fs(m.fields)); break
    case "Class": { const n = ++classes; out = class extends Schema.Class<unknown>(`ObjClass${n}`)(fs(m.fields)) {} as never; break }
    case "Tagged": { const n = ++classes; out = class extends Schema.TaggedClass<unknown>(`ObjTagged${n}`)(m.tag, fs(m.fields)) {} as never; break }
    case "Record": out = rest; break
    case "Rest": out = Schema.StructWithRest(Schema.Struct(fs(m.fields)), [rest]); break
    case "Nested": out = Schema.Union(m.members.map(buildObj) as never); break
    case "Suspend": { const inner = buildObj(m.member); out = Schema.suspend(() => inner as never); break }
    case "OptStruct": out = Schema.Struct(fs(m.fields)); break
    case "Decl": out = m.kind === "Date" ? Schema.Date : m.kind === "Option" ? Schema.Option(Schema.Finite) : m.kind === "Map" ? Schema.ReadonlyMap(Schema.String, Schema.Finite) : Schema.Duration; break
    case "Rec": {
      // (itself through a suspension, in its own union: a tree of classes or structs)
      let self: Schema.Top | undefined
      const kid = Schema.Union([...m.members.map(buildObj), Schema.suspend((): Schema.Codec<unknown> => self as never)] as never)
      const fields = { rk: Schema.Finite, kids: m.via === "Array" ? Schema.Array(kid) : Schema.Record(Schema.String, kid) }
      const n = ++classes
      self = m.kind === "Class" ? class extends Schema.Class<unknown>(`ObjRec${n}`)(fields) {} as never : Schema.Struct(fields)
      out = self
      break
    }
  }
  builtObj.set(m, out)
  return out
}
/** Whether `define` refuses the union (`checkJson`): what it cannot carry exactly. */
const refused = (u: ObjUnion): boolean => { try { checkJson("the property", buildObj(u)); return false } catch { return true } }
const objCases: Arbitrary.Arbitrary<{ readonly u: ObjUnion; readonly v: unknown }> = Arbitrary.flatMap(
  Arbitrary.filter(objUnion, (u) => !refused(u)), (u) => Arbitrary.map(Arbitrary.schema(buildObj(u) as never) as Arbitrary.Arbitrary<unknown>, (v) => ({ u, v })))
/** A value through JSON text and back: the same value, class and all, or the reason it is not. */
const objRoundTrip = ({ u, v }: { readonly u: ObjUnion; readonly v: unknown }): Failure | undefined => {
  const s = buildObj(u)
  let json: unknown, back: unknown
  if (refusedAtEncode(s, v)) {
    refusals.objects++
    // (SHEM_PROPERTY_DEBUG: each refusal, on stderr)
    if (process.env.SHEM_PROPERTY_DEBUG) { try { toJson(s, v) } catch (e) { console.error(`# refused: ${showObjUnion(u)} with the value ${show(v)}: ${String(e)}`) } }
    return undefined
  }
  try { json = viaText(toJson(s, v)); back = fromJson(s, json) } catch (e) { return fail(`it threw: ${String(e)}`) }
  // (key by key, -0 as 0, the guide's limit; and of the same class: a record's value from Effect's arbitrary has no
  // prototype, read as a plain object's)
  const classOf = (x: unknown) => x !== null && typeof x === "object" ? (Object.getPrototypeOf(x) ?? Object.prototype) : undefined
  // (and its JSON again the same: a Map's entries, which `same` does not read)
  let again: unknown
  // (written back: a refusal here is the value read back failing its own round trip, a failure)
  try { again = viaText(toJson(s, back)) } catch (e) { return fail(`it threw writing it back: ${String(e)}`) }
  const [sameValue, sameClass, sameJson] = [same(back, v, { zero: true }), classOf(back) === classOf(v), isDeepStrictEqual(again, json)]
  return sameValue && sameClass && sameJson ? undefined
    : fail(`its JSON ${JSON.stringify(json)} read back as ${show(back)} (${(back as object)?.constructor?.name})${sameValue ? "" : `, not ${show(v)}`}${sameClass ? "" : ", of another class"}${sameJson ? "" : `, written back as ${JSON.stringify(again)}`}`)
}

let typeOracleFailed = false
const program = Effect.gen(function* () {
  // the compiler oracle, on a batch of generated cases and the regressions
  const sampled = yield* Arbitrary.sampleEffect(descs, { count: runs(300), seed, size: 30 })
  const cases = [...regressions, ...sampled]
  const { verdicts, ms } = compile(cases)
  console.log(`# the type oracle compiled ${cases.length} cases in ${ms} ms`)
  typeOracleFailed = batch("the reference model reads each Schema's type as tsc does", cases, (d, i) => {
    const m = verdictsOf(model(d)), t = verdicts[i]!
    return isDeepStrictEqual(m, t) ? undefined : fail(`the model reads ${JSON.stringify(m)}, tsc ${JSON.stringify(t)}`)
  }, [])
  batch("Shem's run-time predicates (emptyAst, nothingAst, takesNothingOf, voidMember, mayBeLeftOut) read each Schema as tsc reads its type",
    cases, (d, i) => firstOf(disagreements(d, (x) => x === d ? verdicts[i]! : verdictsOf(model(x)))), [])

  // the same, over the model (checked above against tsc): many cases, shrunk
  const byModel = (d: Desc) => verdictsOf(model(d))
  const against = (keys: ReadonlyArray<keyof Readings>) => (d: Desc) => firstOf(disagreements(d, byModel, keys))
  const over = { runs: RUNS, size: SIZE, display: showDesc, shrink: shrinkDesc }
  yield* property("emptyAst(s) iff the type of s is never", descs, against(["emptyAst"]), over)
  yield* property("nothingAst(s) and takesNothingOf(s) iff the type of s is voidish (void, undefined, or a union of them, beside never)", descs, against(["nothingAst", "takesNothingOf"]), over)
  yield* property("voidMember(s) iff a parameter typed by s may be left out (a void member)", descs, against(["voidMember"]), over)
  yield* property("mayBeLeftOut(s) iff Shem's types let the argument be left out (voidish, or a void member)", descs, against(["mayBeLeftOut"]), over)

  // (argumentOf reads a key with no input as a singleton's when the constructor's Schema accepts undefined)
  // (no direct self-recursion: Schema.is recurses on it without end for a value not of its base, Effect's limit)
  // (no brand: `Schema.is` is Effect's, and a brand is TypeScript's alone, the guide's limit, src/shem/README.md, "Definitions")
  const undefinedDisagrees = (d: Desc) => !parts(d).some((p) => (p.t === "SelfRec" && p.via === "direct") || p.t === "Brand") && accepts(build(d), undefined) !== verdictsOf(model(d)).acceptsUndefined
  yield* property("Schema.is(s)(undefined) iff undefined extends the type of s (argumentOf's test for a singleton's key)", descs,
    (d) => undefinedDisagrees(d) ? fail(`Schema.is(s)(undefined) is ${accepts(build(d), undefined)}, undefined extends its type: ${verdictsOf(model(d)).acceptsUndefined}`) : undefined,
    { runs: RUNS, size: SIZE, display: showDesc, shrink: shrinkDesc })

  // against values
  yield* property("emptyAst(s) implies s accepts no value (probes, Effect's arbitrary)", descs, (d) => {
    const s = build(d)
    if (degenerate(d) || !emptyAst(s.ast as never)) return undefined
    const accepted = probes.find((p) => accepts(s, p))
    return accepted !== undefined || producible(s) ? fail(`emptyAst is true, but ${accepted !== undefined ? `it accepts ${show(accepted)}` : "Effect's arbitrary produces values"}`) : undefined
  }, { runs: RUNS, size: SIZE, display: showDesc, shrink: shrinkDesc })
  const noValueButNotEmpty = (d: Desc) => {
    const s = build(d)
    // (excluded: a type that is not never, as for `{ a: never }`, which TypeScript keeps as a struct, decision 252)
    return !degenerate(d) && verdictsOf(model(d)).never && valueEmpty(s) && !emptyAst(s.ast as never)
  }
  yield* property("s accepting no value implies emptyAst(s), where its type is never (decision 252: a struct with a field that has none is typed as a struct)", descs,
    (d) => noValueButNotEmpty(d) ? fail("it accepts no value and its type is never, but emptyAst is false") : undefined,
    { runs: RUNS, size: SIZE, display: showDesc, shrink: shrinkDesc })

  // JSON
  yield* property("fromJson(s, JSON text of toJson(s, v)) deep-equals v, for every value v of s", withValue, ({ d, v }) => roundTrip(d, v),
    { runs: RUNS, size: SIZE, display: showCase, shrink: shrinkCase })
  // (unions of objects that `define` takes: each value back as itself, a class's instance as one, adversarial pass 96)
  yield* property("fromJson(s, JSON text of toJson(s, v)) deep-equals v for unions of structs, records, classes (nested, suspended) that checkJson takes, beside Effect's declarations, and recursive", objCases, objRoundTrip,
    { runs: RUNS, size: SIZE, display: ({ u, v }) => `${showObjUnion(u)} with the value ${show(v)}` })
})

finish(Effect.map(program, () => {
  console.log(`# refused at encode (JsonRoundTripError, not counted as failures): ${refusals.values} generated values, ${refusals.objects} values of object unions`)
  if (typeOracleFailed) console.log("# the reference model disagrees with tsc: fix the model in desc.ts before trusting the shrunk properties") }))
