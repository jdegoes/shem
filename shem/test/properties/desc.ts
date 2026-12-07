/**
 * Generated Schemas, as descriptions: plain data a case is shown by, shrunk
 * on, written out as TypeScript (for the type oracle) and built from the very
 * same code at run time (so the run time and the compiler read one Schema).
 *
 * The shapes are the ones where Shem's run time and its types have disagreed
 * (decisions 249-255): void, undefined, never, null, primitives, literals,
 * unions (empty, nested, repeated members, one Schema object reused),
 * suspensions (and self-recursive ones), enums (empty or not), template
 * literals (with a part that has no values), brands, structs with optional
 * keys, arrays, `UndefinedOr` and `NullOr`.
 */
import { Arbitrary, Exit, Schema } from "effect"
import { omits } from "../../src/shem/internal/json.js"
import { int, elementOf, oneOf } from "./common.js"

export type Lit = string | number | boolean
/** A template literal's part. */
export type TPart =
  | { readonly t: "String" } | { readonly t: "Number" } | { readonly t: "Lit"; readonly v: string | number }
  | { readonly t: "TUnion"; readonly parts: ReadonlyArray<TPart> } | { readonly t: "TTemplate"; readonly parts: ReadonlyArray<TPart> }
export type Opt = "required" | "optionalKey" | "optional"
export type Desc =
  | { readonly t: "Void" } | { readonly t: "Undefined" } | { readonly t: "Never" } | { readonly t: "Null" }
  | { readonly t: "Number" } | { readonly t: "String" } | { readonly t: "Boolean" }
  | { readonly t: "Literal"; readonly v: Lit } | { readonly t: "Literals"; readonly vs: ReadonlyArray<Lit> }
  | { readonly t: "Enum"; readonly entries: ReadonlyArray<readonly [string, string | number]> }
  | { readonly t: "Template"; readonly parts: ReadonlyArray<TPart> }
  | { readonly t: "Union"; readonly members: ReadonlyArray<Desc> }
  /** A union of one Schema object, `times` times over. */
  | { readonly t: "Reuse"; readonly member: Desc; readonly times: number }
  | { readonly t: "Suspend"; readonly inner: Desc }
  /** `R = Union([inner, suspend(() => R)])` (direct) or `Union([inner, Array(suspend(() => R))])` (array). */
  | { readonly t: "SelfRec"; readonly inner: Desc; readonly via: "direct" | "array" }
  | { readonly t: "Brand"; readonly inner: Desc }
  | { readonly t: "Struct"; readonly fields: ReadonlyArray<{ readonly d: Desc; readonly opt: Opt }> }
  | { readonly t: "Array"; readonly inner: Desc }
  | { readonly t: "UndefinedOr"; readonly inner: Desc } | { readonly t: "NullOr"; readonly inner: Desc }

// ---------------------------------------------------------------- generation

const lits: ReadonlyArray<Lit> = ["a", 1, true, "b", 0, false]
const tpart = (depth: number): Arbitrary.Arbitrary<TPart> => {
  const leaf = oneOf<TPart>(
    Arbitrary.Constant({ t: "String" }), Arbitrary.Constant({ t: "Number" }),
    Arbitrary.map(elementOf<string | number>(["a", 1, "b"]), (v): TPart => ({ t: "Lit", v })))
  if (depth <= 0) return leaf
  return oneOf<TPart>(leaf, leaf,
    Arbitrary.map(Arbitrary.array(tpart(depth - 1), { maxLength: 2 }), (parts): TPart => ({ t: "TUnion", parts })),
    Arbitrary.map(Arbitrary.array(tpart(depth - 1), { maxLength: 2 }), (parts): TPart => ({ t: "TTemplate", parts })))
}
const leaf: Arbitrary.Arbitrary<Desc> = oneOf<Desc>(
  ...(["Void", "Undefined", "Never", "Null", "Number", "String", "Boolean"] as const).map((t) => Arbitrary.Constant({ t } as Desc)),
  Arbitrary.map(elementOf(lits), (v): Desc => ({ t: "Literal", v })),
  Arbitrary.map(Arbitrary.array(elementOf(lits), { maxLength: 3 }), (vs): Desc => ({ t: "Literals", vs })),
  Arbitrary.map(Arbitrary.array(elementOf<readonly [string, string | number]>([["A", "a"], ["B", 1], ["C", "c"], ["D", 2]]), { maxLength: 3 }),
    (es): Desc => ({ t: "Enum", entries: [...new Map(es.map(([k, v]) => [k, v])).entries()] })),
  Arbitrary.map(Arbitrary.array(tpart(1), { minLength: 1, maxLength: 3 }), (parts): Desc => ({ t: "Template", parts })))

/** Generated descriptions, at most `depth` constructors deep. */
export const desc = (depth: number): Arbitrary.Arbitrary<Desc> => {
  if (depth <= 0) return leaf
  const sub = desc(depth - 1)
  return oneOf<Desc>(leaf, leaf, leaf,
    Arbitrary.map(Arbitrary.array(sub, { maxLength: 3 }), (members): Desc => ({ t: "Union", members })),
    Arbitrary.map(Arbitrary.all([sub, int(2, 3)]), ([member, times]): Desc => ({ t: "Reuse", member, times })),
    Arbitrary.map(sub, (inner): Desc => ({ t: "Suspend", inner })),
    Arbitrary.map(Arbitrary.all([sub, elementOf(["direct", "array"] as const)]), ([inner, via]): Desc => ({ t: "SelfRec", inner, via })),
    Arbitrary.map(sub, (inner): Desc => ({ t: "Brand", inner })),
    // (at least one key: Effect's `Struct({})`, as TypeScript's `{}`, takes arrays too, so in a union it takes another
    // member's arrays, an Effect matter, not Shem's)
    Arbitrary.map(Arbitrary.array(Arbitrary.all({ d: sub, opt: elementOf<Opt>(["required", "optionalKey", "optional"]) }), { minLength: 1, maxLength: 2 }), (fields): Desc => ({ t: "Struct", fields })),
    Arbitrary.map(sub, (inner): Desc => ({ t: "Array", inner })),
    Arbitrary.map(sub, (inner): Desc => ({ t: "UndefinedOr", inner })),
    Arbitrary.map(sub, (inner): Desc => ({ t: "NullOr", inner })))
}

// ---------------------------------------------------------------- code

/** The code of a description: declarations it needs, and its expression. `ts`: with type annotations. */
export const code = (d: Desc, ts: boolean, prefix = "x"): { readonly decls: ReadonlyArray<string>; readonly expr: string } => {
  const decls: Array<string> = []
  let n = 0
  const part = (p: TPart): string =>
    p.t === "String" ? "Schema.String" : p.t === "Number" ? "Schema.Number" : p.t === "Lit" ? `Schema.Literal(${JSON.stringify(p.v)})`
    : p.t === "TUnion" ? `Schema.Union([${p.parts.map(part).join(", ")}])` : `Schema.TemplateLiteral([${p.parts.map(part).join(", ")}])`
  const go = (d: Desc): string => {
    switch (d.t) {
      case "Void": case "Undefined": case "Never": case "Null": case "Number": case "String": case "Boolean": return `Schema.${d.t}`
      case "Literal": return `Schema.Literal(${JSON.stringify(d.v)})`
      case "Literals": return `Schema.Literals([${d.vs.map((v) => JSON.stringify(v)).join(", ")}])`
      case "Enum": return `Schema.Enum({${d.entries.map(([k, v]) => ` ${k}: ${JSON.stringify(v)}`).join(",")} })`
      case "Template": return `Schema.TemplateLiteral([${d.parts.map(part).join(", ")}])`
      case "Union": return `Schema.Union([${d.members.map(go).join(", ")}])`
      case "Reuse": {
        const m = `${prefix}m${n++}`
        decls.push(`const ${m} = ${go(d.member)}`)
        return `Schema.Union([${Array.from({ length: d.times }, () => m).join(", ")}])`
      }
      case "Suspend": {
        const s = `${prefix}s${n++}`
        decls.push(`const ${s} = ${go(d.inner)}`)
        return `Schema.suspend(() => ${s})`
      }
      case "SelfRec": {
        const k = n++, i = `${prefix}i${k}`, r = `${prefix}r${k}`, t = `${prefix.toUpperCase()}T${k}`
        decls.push(`const ${i} = ${go(d.inner)}`)
        if (ts) decls.push(d.via === "direct" ? `type ${t} = (typeof ${i})["Type"]` : `type ${t} = (typeof ${i})["Type"] | ReadonlyArray<${t}>`)
        const ann = ts ? `: Schema.Schema<${t}>` : ""
        const self = `Schema.suspend(()${ann} => ${r})`
        decls.push(`const ${r}${ann} = Schema.Union([${i}, ${d.via === "direct" ? self : `Schema.Array(${self})`}])`)
        return r
      }
      case "Brand": return `${go(d.inner)}.pipe(Schema.brand("B"))`
      case "Struct": return `Schema.Struct({${d.fields.map((f, i) => ` f${i}: ${f.opt === "required" ? go(f.d) : `Schema.${f.opt}(${go(f.d)})`}`).join(",")} })`
      case "Array": return `Schema.Array(${go(d.inner)})`
      case "UndefinedOr": case "NullOr": return `Schema.${d.t}(${go(d.inner)})`
    }
  }
  const expr = go(d)
  return { decls, expr }
}
/** A description as one readable line of code. */
export const showDesc = (d: Desc): string => { const c = code(d, false); return [...c.decls, c.expr].join("; ") }

const cache = new WeakMap<Desc, Schema.Top>()
/** The Schema of a description, built from its code (memoized per description object). */
export const build = (d: Desc): Schema.Top => {
  let s = cache.get(d)
  if (!s) {
    const c = code(d, false)
    s = new Function("Schema", `${c.decls.join("\n")}\nreturn ${c.expr}`)(Schema) as Schema.Top
    cache.set(d, s)
  }
  return s
}

// ---------------------------------------------------------------- a reference model of the types

/**
 * What TypeScript reads for `Schema.Type` of a description, as the members of
 * its union, each one of: `void`, `undefined`, `null`, a branded `void`, or
 * any other value (`other`). A branded null or undefined is never (an
 * intersection of null or undefined with an object type is empty); a struct
 * or array is a value whatever its fields (TypeScript does not reduce
 * `{ a: never }` to never). Checked against the compiler by the type oracle.
 */
export type Atom = "void" | "undefined" | "null" | "brandedVoid" | "other"
export const model = (d: Desc): ReadonlySet<Atom> => {
  const empty = new Set<Atom>()
  const part = (p: TPart): boolean => p.t === "TUnion" ? p.parts.some(part) : p.t === "TTemplate" ? p.parts.every(part) : true   // has values
  switch (d.t) {
    case "Void": return new Set(["void"])
    case "Undefined": return new Set(["undefined"])
    case "Null": return new Set(["null"])
    case "Never": return empty
    case "Number": case "String": case "Boolean": case "Literal": case "Struct": case "Array": return new Set(["other"])
    case "Literals": return d.vs.length === 0 ? empty : new Set(["other"])
    case "Enum": return d.entries.length === 0 ? empty : new Set(["other"])
    case "Template": return d.parts.every(part) ? new Set(["other"]) : empty
    case "Union": return new Set(d.members.flatMap((m) => [...model(m)]))
    case "Reuse": return model(d.member)
    case "Suspend": return model(d.inner)
    case "SelfRec": return d.via === "direct" ? model(d.inner) : new Set([...model(d.inner), "other"])
    case "Brand": return new Set([...model(d.inner)].flatMap((a): Array<Atom> => a === "void" || a === "brandedVoid" ? ["brandedVoid"] : a === "other" ? ["other"] : []))
    case "UndefinedOr": return new Set([...model(d.inner), "undefined"])
    case "NullOr": return new Set([...model(d.inner), "null"])
  }
}
/** The type-level verdicts on a Schema's type, as Shem's types define them. */
export interface Verdicts {
  /** `[T] extends [never]` */
  readonly never: boolean
  /** Shem's `Voidish<T>`: void or undefined, or a union of them (not never) */
  readonly voidish: boolean
  /** Shem's `TakesAny<T>`: voidish, and not only undefined */
  readonly takesAny: boolean
  /** `undefined extends T` */
  readonly acceptsUndefined: boolean
  /** A parameter of type `T` may be left out (`f()` compiles) */
  readonly omittable: boolean
}
export const verdictsOf = (atoms: ReadonlySet<Atom>): Verdicts => {
  const all = [...atoms]
  const voidish = all.length > 0 && all.every((a) => a !== "null" && a !== "other")
  return {
    never: all.length === 0,
    voidish,
    takesAny: voidish && all.some((a) => a === "void" || a === "brandedVoid"),
    acceptsUndefined: atoms.has("undefined") || atoms.has("void"),
    omittable: atoms.has("void")
  }
}

/** Every description nested in this one (itself first). */
export const parts = (d: Desc): ReadonlyArray<Desc> => {
  const kids: ReadonlyArray<Desc> = d.t === "Union" ? d.members : d.t === "Reuse" ? [d.member] : d.t === "Struct" ? d.fields.map((f) => f.d)
    : "inner" in d ? [d.inner] : []
  return [d, ...kids.flatMap(parts)]
}
/** How many constructors a description has (smaller is simpler). */
export const sizeOf = (d: Desc): number => parts(d).length

// ---------------------------------------------------------------- shrinking and rewriting

/** Simpler descriptions than this one (a greedy shrinker keeps any that still fails as it did). */
export const shrinkDesc = (d: Desc): ReadonlyArray<Desc> => {
  const out: Array<Desc> = []
  const kids: ReadonlyArray<Desc> = d.t === "Union" ? d.members : d.t === "Reuse" ? [d.member] : d.t === "Struct" ? d.fields.map((f) => f.d) : "inner" in d ? [d.inner] : []
  out.push(...kids)
  const without = <A>(xs: ReadonlyArray<A>, i: number) => [...xs.slice(0, i), ...xs.slice(i + 1)]
  const replaced = <A>(xs: ReadonlyArray<A>, i: number, x: A) => [...xs.slice(0, i), x, ...xs.slice(i + 1)]
  switch (d.t) {
    case "Literals": d.vs.forEach((_, i) => out.push({ t: "Literals", vs: without(d.vs, i) })); break
    case "Enum": d.entries.forEach((_, i) => out.push({ t: "Enum", entries: without(d.entries, i) })); break
    case "Template": d.parts.forEach((_, i) => { if (d.parts.length > 1) out.push({ t: "Template", parts: without(d.parts, i) }) }); break
    case "Union":
      d.members.forEach((m, i) => { out.push({ t: "Union", members: without(d.members, i) }); for (const s of shrinkDesc(m)) out.push({ t: "Union", members: replaced(d.members, i, s) }) })
      break
    case "Reuse":
      if (d.times > 2) out.push({ ...d, times: 2 })
      out.push({ t: "Union", members: Array.from({ length: d.times }, () => d.member) })
      for (const s of shrinkDesc(d.member)) out.push({ ...d, member: s })
      break
    case "Struct":
      d.fields.forEach((f, i) => {
        if (d.fields.length > 1) out.push({ t: "Struct", fields: without(d.fields, i) })
        if (f.opt !== "required") out.push({ t: "Struct", fields: replaced(d.fields, i, { ...f, opt: "required" as const }) })
        for (const s of shrinkDesc(f.d)) out.push({ t: "Struct", fields: replaced(d.fields, i, { ...f, d: s }) })
      })
      break
    case "SelfRec": if (d.via === "array") out.push({ ...d, via: "direct" }); for (const s of shrinkDesc(d.inner)) out.push({ ...d, inner: s }); break
    case "Suspend": case "Brand": case "Array": case "UndefinedOr": case "NullOr":
      for (const s of shrinkDesc(d.inner)) out.push({ ...d, inner: s } as Desc)
      break
  }
  return out
}
/** A description rewritten bottom-up. */
export const rewrite = (d: Desc, f: (d: Desc) => Desc): Desc => {
  const go = (d: Desc): Desc => {
    switch (d.t) {
      case "Union": return f({ t: "Union", members: d.members.map(go) })
      case "Reuse": return f({ ...d, member: go(d.member) })
      case "Struct": return f({ t: "Struct", fields: d.fields.map((x) => ({ ...x, d: go(x.d) })) })
      case "Suspend": case "SelfRec": case "Brand": case "Array": case "UndefinedOr": case "NullOr": return f({ ...d, inner: go(d.inner) } as Desc)
      default: return f(d)
    }
  }
  return go(d)
}
/** Greedily shrink a failing case: take the first simpler candidate that still fails, until none does. */
export const greedy = <A>(a: A, candidates: (a: A) => ReadonlyArray<A>, fails: (a: A) => boolean, budget = 2000): A => {
  let cur = a
  for (let tries = 0, moved = true; moved && tries < budget;) {
    moved = false
    for (const c of candidates(cur)) { if (++tries >= budget) break; if (fails(c)) { cur = c; moved = true; break } }
  }
  return cur
}

// ---------------------------------------------------------------- values

/** Whether a value is of a description's Schema exactly (no excess keys), as its type reads it (undefined where it is
 *  void: `Schema.Void` accepts anything at run time). */
export const holds = (d: Desc, v: unknown): boolean => {
  // (a struct's value is a plain object: Effect's struct takes an array too, keys and all)
  const shaped = (d: Desc, v: unknown): boolean =>
    d.t === "Struct" ? v !== null && typeof v === "object" && !Array.isArray(v) && d.fields.every((f, i) => !Object.hasOwn(v, `f${i}`) || (v as Record<string, unknown>)[`f${i}`] === undefined || shaped(f.d, (v as Record<string, unknown>)[`f${i}`]))
    : d.t === "Array" ? Array.isArray(v) && v.every((x) => shaped(d.inner, x))
    : d.t === "Union" ? d.members.some((m) => shaped(m, v))
    : d.t === "Reuse" ? shaped(d.member, v)
    : d.t === "Suspend" || d.t === "Brand" || d.t === "UndefinedOr" || d.t === "NullOr" ? v === undefined || v === null || shaped(d.inner, v)
    : d.t === "SelfRec" ? shaped(d.inner, v) || (d.via === "array" && Array.isArray(v) && v.every((x) => shaped(d, x)))
    : true
  if (!shaped(d, v)) return false
  try { return Exit.isSuccess(Schema.decodeUnknownExit(Schema.toType(build(rewrite(d, (x) => x.t === "Void" ? { t: "Undefined" } : x)) as never) as never, { onExcessProperty: "error" })(v)) }
  catch { return false }
}
/**
 * A value as JSON gives it back: where an optional key's type has both null and undefined, undefined is the key left
 * out (internal/json.ts, `omits`), so such a key holding undefined is dropped.
 */
export const omitted = (d: Desc, v: unknown): unknown => {
  switch (d.t) {
    case "Struct": {
      if (v === null || typeof v !== "object" || Array.isArray(v)) return v
      const ast = build(d).ast as unknown as { readonly propertySignatures: ReadonlyArray<{ readonly name: PropertyKey; readonly type: never }> }
      const out: Record<string, unknown> = { ...(v as Record<string, unknown>) }
      d.fields.forEach((f, i) => {
        const k = `f${i}`
        if (!Object.hasOwn(out, k)) return
        const ps = ast.propertySignatures.find((p) => p.name === k)
        if (out[k] === undefined && ps && omits(ps.type)) delete out[k]
        else out[k] = omitted(f.opt === "optional" ? { t: "UndefinedOr", inner: f.d } : f.d, out[k])
      })
      return out
    }
    case "Array": return Array.isArray(v) ? v.map((x) => omitted(d.inner, x)) : v
    case "Union": { const m = d.members.find((x) => holds(x, v)); return m ? omitted(m, v) : v }
    case "Reuse": return omitted(d.member, v)
    case "Suspend": case "Brand": return omitted(d.inner, v)
    case "SelfRec": return holds(d.inner, v) ? omitted(d.inner, v) : d.via === "array" && Array.isArray(v) ? v.map((x) => omitted(d, x)) : v
    case "UndefinedOr": case "NullOr": return v === undefined || v === null ? v : omitted(d.inner, v)
    default: return v
  }
}
