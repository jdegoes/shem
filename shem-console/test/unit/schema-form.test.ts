// Ticket 461, unit: a method's argument as a form (src/core/schema-form.ts), property-style over every JSON Schema
// kind the served schemas use. The schemas are enumerated, not drawn at random: each leaf kind (string, number,
// integer, boolean, null, enum, const, anything), each composite (an object with a required and an optional field,
// an array, `anyOf`, `oneOf`, a `$ref` into `$defs`) over each leaf and over each composite of leaves (depth two),
// beside the Schemas Effect itself writes for an argument (as Shem serves them, ticket 459). Each schema's values are
// enumerated too, every class once: a string empty and not, a list of none, one and two, an optional field given and
// left out, each option of a union. Coverage checks say every kind and every row was reached.
//
// The laws: every value a schema accepts round-trips through its form (`inputsOf`, then `valueOf`, gives it back);
// what the form gives passes the schema; a value of another kind is refused, at its path. A planted twin whose form
// drops optional fields fails the round trip.
import { Schema } from "effect"
import { assert, describe, it } from "vitest"
import { checkedValue, type Field, formOf, formRows, inputsOf, setInput, validate, valueOf } from "../../src/core/schema-form.ts"

type J = Record<string, unknown>

/** The leaf schemas, each with the values of each of its classes. */
const LEAVES: ReadonlyArray<{ readonly schema: J; readonly values: ReadonlyArray<unknown> }> = [
  { schema: { type: "string" }, values: ["", "a b", "ü表"] },
  { schema: { type: "number" }, values: [0, 1.5, -3] },
  { schema: { type: "integer" }, values: [0, 7, -2] },
  { schema: { type: "boolean" }, values: [true, false] },
  { schema: { type: "null" }, values: [null] },
  { schema: { type: "string", enum: ["low", "high"] }, values: ["low", "high"] },
  { schema: { enum: [1, "one", null] }, values: [1, "one", null] },
  { schema: { const: "fixed" }, values: ["fixed"] },
  { schema: {}, values: [{ any: [1, "x"] }, 3] }
]

/** Up to `n` of each list's members, spread over it. */
const some = <A>(xs: ReadonlyArray<A>, n: number): ReadonlyArray<A> => xs.length <= n ? xs : Array.from({ length: n }, (_, i) => xs[Math.floor((i * xs.length) / n)]!)

type Case = { readonly schema: J; readonly values: ReadonlyArray<unknown>; readonly composite: string }

/** Each composite over `inner`, with its values. */
const composites = (inner: Case, other: Case): ReadonlyArray<Case> => {
  const a = some(inner.values, 2), b = some(other.values, 2)
  return [
    { composite: "object", schema: { type: "object", properties: { need: inner.schema, may: other.schema }, required: ["need"] },
      values: [...a.map((v) => ({ need: v })), ...a.flatMap((v) => b.map((w) => ({ need: v, may: w })))] },
    { composite: "array", schema: { type: "array", items: inner.schema }, values: [[], [a[0]], a.length > 1 ? [a[0], a[1]] : [a[0], a[0]]] },
    { composite: "anyOf", schema: { anyOf: [inner.schema, other.schema] }, values: [...a, ...b] },
    // (oneOf over two disjoint kinds: an object holding the inner value, and a list of the other)
    { composite: "oneOf", schema: { oneOf: [{ type: "object", properties: { v: inner.schema }, required: ["v"] }, { type: "array", items: other.schema }] },
      values: [...a.map((v) => ({ v })), [], ...b.map((w) => [w])] },
    { composite: "$ref", schema: { $ref: "#/$defs/Inner", $defs: { Inner: inner.schema } }, values: a }
  ]
}

const leafCases: ReadonlyArray<Case> = LEAVES.map((l) => ({ ...l, composite: "leaf" }))
const depthOne: ReadonlyArray<Case> = leafCases.flatMap((l, i) => composites(l, leafCases[(i + 1) % leafCases.length]!))
// (depth two: each composite over each depth-one composite, a `$ref` kept at the root where its `$defs` are)
const depthTwo: ReadonlyArray<Case> = depthOne.filter((c) => c.composite !== "$ref").flatMap((c, i) =>
  composites(c, depthOne.filter((d) => d.composite !== "$ref")[(i + 3) % (depthOne.length - leafCases.length)]!).filter((d) => d.composite !== "$ref"))

/** The Schemas Effect writes for arguments, as Shem serves them (`toJsonSchemaDocument` of the JSON side). */
const effectCase = (s: Schema.Top, values: ReadonlyArray<unknown>): Case => {
  const doc = Schema.toJsonSchemaDocument(Schema.toCodecJson(s as never) as never) as { schema: J; definitions?: J }
  const defs = doc.definitions ?? {}
  return { composite: "effect", schema: Object.keys(defs).length === 0 ? doc.schema : { ...doc.schema, $defs: defs }, values }
}
const effectCases: ReadonlyArray<Case> = [
  effectCase(Schema.Number, [0, 2.5, "Infinity", "NaN"]),
  effectCase(Schema.Int, [0, -4]),
  effectCase(Schema.Struct({ by: Schema.Number }), [{ by: 1 }]),
  effectCase(Schema.Struct({ sku: Schema.String, qty: Schema.optional(Schema.Int) }), [{ sku: "tea" }, { sku: "tea", qty: 2 }, { sku: "tea", qty: null }]),
  effectCase(Schema.Literals(["x", "y"]), ["x", "y"]),
  effectCase(Schema.NullOr(Schema.String), [null, "s"]),
  effectCase(Schema.Array(Schema.Struct({ id: Schema.String })), [[], [{ id: "a" }]]),
  effectCase(Schema.Union([Schema.Struct({ _tag: Schema.Literal("A"), a: Schema.String }), Schema.Struct({ _tag: Schema.Literal("B"), b: Schema.Boolean })]), [{ _tag: "A", a: "x" }, { _tag: "B", b: true }])
]

const CASES: ReadonlyArray<Case> = [...leafCases, ...depthOne, ...depthTwo, ...effectCases]

/** A value of another kind than any the schema takes at its root, for the refusal law. */
const wrongOf = (schema: J): unknown => {
  const s = (schema["$ref"] !== undefined ? (schema["$defs"] as J)["Inner"] : schema) as J
  if (s["const"] !== undefined) return "not the const"
  if (Array.isArray(s["enum"])) return "not in the enum"
  if (s["type"] === "string") return 1
  if (s["type"] === "null") return 0
  if (s["type"] !== undefined) return "a string"
  if (s["oneOf"] !== undefined) return "neither"
  return undefined
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** What each law breaks over `form` (a `formOf`), named; empty when every law holds. */
const problems = (form: (schema: unknown) => Field): ReadonlyArray<string> => {
  const out: Array<string> = []
  for (const c of CASES) {
    const f = form(c.schema)
    for (const v of c.values) {
      if (validate(c.schema, v).length > 0) { out.push(`${JSON.stringify(c.schema)} refuses its own value ${JSON.stringify(v)}`); continue }
      const inputs = inputsOf(f, v)
      if (inputs === undefined) { out.push(`${c.composite} ${JSON.stringify(c.schema)}: the form cannot hold ${JSON.stringify(v)}`); continue }
      const back = valueOf(f, inputs)
      if (!back.ok || !same(back.value, v)) out.push(`${c.composite} ${JSON.stringify(c.schema)}: ${JSON.stringify(v)} came back as ${JSON.stringify(back)}`)
      else if (validate(c.schema, back.value).length > 0) out.push(`${JSON.stringify(c.schema)}: the form's value ${JSON.stringify(back.value)} is refused`)
    }
    const wrong = wrongOf(c.schema)
    if (wrong !== undefined && c.composite !== "anyOf" && validate(c.schema, wrong).length === 0) out.push(`${JSON.stringify(c.schema)} accepts ${JSON.stringify(wrong)}`)
  }
  return out
}

/** Every field kind and row the cases reach, counted. */
const coverage = () => {
  const kinds = new Map<string, number>(), rows = new Map<string, number>(), composites = new Map<string, number>()
  const walk = (f: Field): void => {
    kinds.set(f.kind, (kinds.get(f.kind) ?? 0) + 1)
    if (f.kind === "Group") f.fields.forEach((x) => walk(x.field))
    if (f.kind === "List") walk(f.item)
    if (f.kind === "Either") f.options.forEach(walk)
  }
  for (const c of CASES) {
    composites.set(c.composite, (composites.get(c.composite) ?? 0) + 1)
    const f = formOf(c.schema)
    walk(f)
    for (const v of c.values) for (const r of formRows(f, inputsOf(f, v) ?? {})) rows.set(r.takes, (rows.get(r.takes) ?? 0) + 1)
  }
  return { kinds, rows, composites }
}

describe("a method's argument as a form (ticket 461)", () => {
  it("every value each schema accepts round-trips through its form, and a value of another kind is refused", () => {
    assert.deepStrictEqual(problems(formOf), [])
  })

  it("covers every kind, every composite at depth one and two, and every row a host draws", () => {
    const { kinds, rows, composites } = coverage()
    for (const k of ["Text", "Number", "Bool", "Null", "Choice", "Fixed", "Group", "List", "Either", "Any"]) assert.isAbove(kinds.get(k) ?? 0, 0, k)
    for (const c of ["leaf", "object", "array", "anyOf", "oneOf", "$ref", "effect"]) assert.isAbove(composites.get(c) ?? 0, 0, c)
    for (const r of ["text", "bool", "choice", "toggle", "count", "option", "fixed"]) assert.isAbove(rows.get(r) ?? 0, 0, r)
    assert.isAbove(depthTwo.length, 100, "depth two is enumerated, not sampled")
  })

  it("planted twin: a form that drops optional fields fails the round trip", () => {
    const drops = (schema: unknown): Field => {
      const strip = (f: Field): Field =>
        f.kind === "Group" ? { kind: "Group", fields: f.fields.filter((x) => x.required).map((x) => ({ ...x, field: strip(x.field) })) }
          : f.kind === "List" ? { kind: "List", item: strip(f.item) } : f.kind === "Either" ? { kind: "Either", options: f.options.map(strip) } : f
      return strip(formOf(schema))
    }
    const found = problems(drops)
    assert.isAbove(found.length, 0)
    assert.isTrue(found.some((p) => p.includes("\"may\"") && p.includes("cannot hold")), found.slice(0, 3).join("\n"))
  })

  it("inputs typed by hand: the value, or the first input that gives none, with its path", () => {
    const schema = { type: "object", properties: { by: { type: "integer" }, note: { type: "string" } }, required: ["by"] }
    const f = formOf(schema)
    assert.deepStrictEqual(checkedValue(schema, { ".by": "2" }), { ok: true, value: { by: 2 } })
    assert.deepStrictEqual(checkedValue(schema, setInput({ ".by": "2" }, ".note#on", "1")), { ok: true, value: { by: 2, note: "" } })
    const notWhole = valueOf(f, { ".by": "2.5" })
    assert.isFalse(notWhole.ok)
    if (!notWhole.ok) assert.strictEqual(notWhole.problem.path, ".by")
    const empty = checkedValue(schema, {})
    assert.isFalse(empty.ok, "an empty number is no number")
    // (the form's leaves check what they can; the schema checks the rest, such as a bound)
    const bounded = { type: "integer", minimum: 1, maximum: 9 }
    assert.isFalse(checkedValue(bounded, { "": "12" }).ok)
    assert.isTrue(checkedValue(bounded, { "": "3" }).ok)
  })

  it("Effect's number is one typed field, which takes Infinity, -Infinity and NaN as their words", () => {
    const n = effectCases[0]!.schema
    assert.deepStrictEqual(formOf(n), { kind: "Number", integer: false, nonFinite: ["Infinity", "-Infinity", "NaN"] })
    assert.deepStrictEqual(formRows(formOf(n), {}).map((r) => r.takes), ["text"], "one row, typed")
    assert.deepStrictEqual(checkedValue(n, { "": "NaN" }), { ok: true, value: "NaN" })
    assert.deepStrictEqual(checkedValue(n, { "": "2.5" }), { ok: true, value: 2.5 })
    assert.isFalse(checkedValue(n, { "": "five" }).ok)
  })
})
