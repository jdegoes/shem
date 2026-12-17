/**
 * `shem try`'s arguments. A Schema's shape classes (each union member, each literal, true and false, an empty and a
 * one-element array or record, an optional field or element absent and present, an empty and a non-empty string,
 * the bounds a filter declares), found by walking its type side to a bounded depth and breadth; and values generated from it with
 * Effect's `Arbitrary`, from a seed, so the same seed gives the same values in the same order.
 *
 * A class is a predicate on a value (a value has every class whose predicate holds, so one value stands for several)
 * and a way to make a value have it (`force`: a generated value changed at the class's place, used when no value
 * generated has it, as Effect's arbitrary leaves optional fields out). `plan` picks the cases: first, class by class
 * in order, a generated value of each class no earlier case has (or one forced to it), then generated values in
 * order until `count`.
 */
import { Arbitrary, Effect, Schema, SchemaAST } from "effect"
import { toJson } from "../internal/json.js"
import { firstLine } from "./errors.js"
import { typeText } from "./list.js"

type AST = SchemaAST.AST
type Holds = (value: unknown) => boolean
type Force = (value: unknown) => unknown
/** A shape class: its name, as the report prints it; whether a value has it; and the value changed to have it. */
export interface ShapeClass { readonly name: string; readonly holds: Holds; readonly force: Force }
/** How deep the walk goes (a struct in a struct in an array ...), how many members of a union it names, and how many
 *  classes a Schema has at most. */
const MAX_DEPTH = 4
const MAX_MEMBERS = 16
export const MAX_CLASSES = 256

const isOf = new WeakMap<AST, Holds>()
/** Whether a value is of a (type side) AST. */
const is = (ast: AST): Holds => {
  let f = isOf.get(ast)
  if (f === undefined) {
    const guard = Schema.is(Schema.make(ast) as Schema.Top)
    f = (u) => { try { return guard(u) } catch { return false } }
    isOf.set(ast, f)
  }
  return f
}
/** One value of a (type side) AST, generated from a seed: what `force` puts where a value has nothing. */
const freshOf = (ast: AST, seed: string): unknown => {
  try { return Effect.runSync(Arbitrary.sampleEffect(Arbitrary.schema(Schema.make(ast as never) as never) as Arbitrary.Arbitrary<unknown>, { count: 1, size: 1, seed }))[0] }
  catch { return undefined }
}
/** The inclusive bounds a node's filters declare (Effect's `arbitraryConstraint`), the tightest of several. */
const boundsOf = (ast: AST): { minimum?: number; maximum?: number; minLength?: number; maxLength?: number } => {
  const out: { minimum?: number; maximum?: number; minLength?: number; maxLength?: number } = {}
  const visit = (c: unknown) => {
    const check = c as { _tag?: string; checks?: ReadonlyArray<unknown>; annotations?: { arbitraryConstraint?: Record<string, unknown> } }
    if (check._tag === "FilterGroup") { for (const x of check.checks ?? []) visit(x); return }
    const k = check.annotations?.arbitraryConstraint
    if (k === undefined) return
    for (const name of ["minimum", "maximum", "minLength", "maxLength"] as const) {
      const v = k[name]
      if (typeof v !== "number" || !Number.isFinite(v)) continue
      const was = out[name]
      out[name] = was === undefined ? v : name.startsWith("min") ? Math.max(was, v) : Math.min(was, v)
    }
  }
  for (const c of (ast as { checks?: ReadonlyArray<unknown> }).checks ?? []) visit(c)
  return out
}
const named = (label: string, kind: string) => label === "" ? kind : `${label}: ${kind}`
/** A union member's name: a literal's JSON, a tagged struct's tag, else its type, briefly. */
const memberName = (ast: AST): string => {
  const t = SchemaAST.toType(ast)
  if (t._tag === "Literal") return JSON.stringify(t.literal)
  if (t._tag === "Undefined") return "undefined"
  if (t._tag === "Null") return "null"
  if (t._tag === "Objects") {
    const tag = t.propertySignatures.find((p) => SchemaAST.toType(p.type)._tag === "Literal" && ["_tag", "type", "kind"].includes(String(p.name)))
    if (tag !== undefined) return JSON.stringify((SchemaAST.toType(tag.type) as SchemaAST.Literal).literal)
  }
  const text = typeText(Schema.make(ast) as Schema.Top)
  return text.length > 40 ? `${text.slice(0, 37)}...` : text
}
const fieldLabel = (label: string, name: PropertyKey) =>
  typeof name === "string" && /^[A-Za-z_$][\w$]*$/.test(name) ? `${label}.${name}` : `${label}[${JSON.stringify(String(name))}]`
const isRecord = (v: unknown): v is Record<PropertyKey, unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const withKey = (v: unknown, k: PropertyKey, x: unknown) => ({ ...(isRecord(v) ? v : {}), [k]: x })
const withoutKey = (v: unknown, k: PropertyKey) => { const o = { ...(isRecord(v) ? v : {}) }; delete o[k]; return o }

/** Where a class sits: whether a whole value has it, given whether the part there does, and the whole value changed
 *  to have it, given how to change that part. */
interface Place { readonly holds: (part: Holds) => Holds; readonly force: (part: Force) => Force }
const ROOT: Place = { holds: (h) => h, force: (f) => f }

/** The shape classes of a Schema's type side, named under `label` ("" at the root); `seed` makes `force`'s fresh
 *  parts. */
export const classesOf = (s: Schema.Top, label = "", seed = "0"): ReadonlyArray<ShapeClass> => {
  const out: Array<ShapeClass> = []
  const add = (name: string, holds: Holds, force: Force, member: string | undefined) => {
    if (out.length >= MAX_CLASSES) return
    // (a name a class already has, inside another union member: told apart by its member)
    const n = out.some((x) => x.name === name) && member !== undefined ? `${name} (in ${member})` : name
    if (!out.some((x) => x.name === n)) out.push({ name: n, holds, force })
  }
  const fresh = (ast: AST, where: string) => freshOf(ast, `${seed}/${where}`)
  const walk = (node: AST, label: string, depth: number, place: Place, member: string | undefined): void => {
    const ast = SchemaAST.toType(node)
    const at = (kind: string, holds: Holds, force: Force) => add(named(label, kind), place.holds(holds), place.force(force), member)
    switch (ast._tag) {
      case "Suspend":
        if (depth < MAX_DEPTH) walk(ast.thunk(), label, depth + 1, place, member)
        return
      case "Boolean":
        at("true", (v) => v === true, () => true)
        at("false", (v) => v === false, () => false)
        return
      case "String": {
        const b = boundsOf(ast)
        const sized = (n: number) => (v: unknown) => typeof v === "string" && v.length >= n ? v.slice(0, n) : (typeof v === "string" ? v : "").padEnd(n, "a")
        if ((b.minLength ?? 0) === 0) at("empty string", (v) => v === "", () => "")
        if ((b.minLength ?? 0) === 0 && (b.maxLength === undefined || b.maxLength > 1)) at("non-empty string", (v) => typeof v === "string" && v !== "", (v) => typeof v === "string" && v !== "" ? v : "a")
        if (b.minLength !== undefined && b.minLength > 0) at(`length ${b.minLength}`, (v) => typeof v === "string" && v.length === b.minLength, sized(b.minLength))
        if (b.maxLength !== undefined && b.maxLength > 0 && b.maxLength !== b.minLength) at(`length ${b.maxLength}`, (v) => typeof v === "string" && v.length === b.maxLength, sized(b.maxLength))
        return
      }
      case "Number": {
        const b = boundsOf(ast)
        if (b.minimum !== undefined) at(`minimum ${b.minimum}`, (v) => v === b.minimum, () => b.minimum)
        if (b.maximum !== undefined && b.maximum !== b.minimum) at(`maximum ${b.maximum}`, (v) => v === b.maximum, () => b.maximum)
        return
      }
      case "Union": {
        const members = ast.types.slice(0, MAX_MEMBERS).map((m) => SchemaAST.toType(m))
        const which = (v: unknown) => members.findIndex((m) => is(m)(v))
        const names = members.map(memberName)
        const shown = names.map((n, i) => names.indexOf(n) === names.lastIndexOf(n) ? n : `${n} (${i + 1})`)
        const into = (i: number): Force => (v) => which(v) === i ? v : fresh(members[i]!, `${label}|${i}`)
        members.forEach((_, i) => at(`union member ${shown[i]}`, (v) => which(v) === i, into(i)))
        if (depth < MAX_DEPTH) members.forEach((m, i) => walk(m, label, depth + 1, {
          holds: (h) => place.holds((v) => which(v) === i && h(v)),
          force: (f) => place.force((v) => f(into(i)(v)))
        }, members.length > 1 ? `union member ${shown[i]}` : member))
        return
      }
      case "Arrays": {
        const fixed = ast.elements.length
        const element = (i: number) => fresh(ast.elements[i] ?? ast.rest[0]!, `${label}[${i}]`)
        // (an array of length n: cut, or filled with fresh elements)
        const sized = (n: number): Force => (v) => {
          const a = Array.isArray(v) ? v.slice(0, n) : []
          while (a.length < n) a.push(element(a.length))
          return a
        }
        ast.elements.forEach((e, i) => {
          if (SchemaAST.isOptional(e)) {
            at(`[${i}] absent`, (v) => Array.isArray(v) && v.length <= i, (v) => Array.isArray(v) ? v.slice(0, i) : v)
            at(`[${i}] present`, (v) => Array.isArray(v) && v.length > i, (v) => Array.isArray(v) && v.length > i ? v : sized(i + 1)(v))
          }
          if (depth < MAX_DEPTH) walk(e, `${label}[${i}]`, depth + 1, {
            holds: (h) => place.holds((v) => Array.isArray(v) && v.length > i && h(v[i])),
            force: (f) => place.force((v) => { const a = sized(Math.max(i + 1, Array.isArray(v) ? v.length : 0))(v) as Array<unknown>; a[i] = f(a[i]); return a })
          }, member)
        })
        if (ast.rest.length === 0) return
        // (the lengths: none and one past the fixed elements, and the bounds a filter declares, of the whole array)
        const b = boundsOf(ast)
        const min = Math.max(b.minLength ?? 0, fixed), max = b.maxLength
        const lengths = new Map<number, string>()
        if (min === fixed) lengths.set(fixed, fixed === 0 ? "empty array" : "no more elements")
        if (min <= fixed + 1 && (max === undefined || max >= fixed + 1)) lengths.set(fixed + 1, fixed === 0 ? "one element" : "one more element")
        if (!lengths.has(min)) lengths.set(min, `length ${min}`)
        if (max !== undefined && !lengths.has(max)) lengths.set(max, `length ${max}`)
        for (const [n, kind] of lengths) at(kind, (v) => Array.isArray(v) && v.length === n, sized(n))
        if (depth < MAX_DEPTH) walk(ast.rest[0]!, `${label}[]`, depth + 1, {
          holds: (h) => place.holds((v) => Array.isArray(v) && v.slice(fixed).some(h)),
          force: (f) => place.force((v) => { const a = sized(Math.max(fixed + 1, Array.isArray(v) ? v.length : 0))(v) as Array<unknown>; a[fixed] = f(a[fixed]); return a })
        }, member)
        return
      }
      case "Objects": {
        for (const p of ast.propertySignatures) {
          const field = fieldLabel(label, p.name)
          const has = (v: unknown) => isRecord(v) && Object.hasOwn(v, p.name)
          if (SchemaAST.isOptional(p.type)) {
            add(`${field} absent`, place.holds((v) => isRecord(v) && !Object.hasOwn(v, p.name)), place.force((v) => withoutKey(v, p.name)), member)
            add(`${field} present`, place.holds(has), place.force((v) => has(v) ? v : withKey(v, p.name, fresh(SchemaAST.toType(p.type), field))), member)
          }
          if (depth < MAX_DEPTH) walk(p.type, field, depth + 1, {
            holds: (h) => place.holds((v) => has(v) && h((v as Record<PropertyKey, unknown>)[p.name])),
            force: (f) => place.force((v) => withKey(v, p.name, f(has(v) ? (v as Record<PropertyKey, unknown>)[p.name] : fresh(SchemaAST.toType(p.type), field))))
          }, member)
        }
        if (ast.indexSignatures.length === 0) return
        const known = new Set<PropertyKey>(ast.propertySignatures.map((p) => p.name))
        const extra = (v: unknown) => isRecord(v) ? Reflect.ownKeys(v).filter((k) => !known.has(k)) : []
        const value = ast.indexSignatures[0]!.type
        // (a record with these extra keys only: the first n kept, or one added, keyed "a")
        const keep = (n: number): Force => (v) => {
          const o: Record<PropertyKey, unknown> = {}
          if (isRecord(v)) for (const k of Reflect.ownKeys(v)) if (known.has(k)) o[k] = v[k]
          const ks = extra(v).slice(0, n)
          for (const k of ks) o[k] = (v as Record<PropertyKey, unknown>)[k]
          if (ks.length < n) o.a = fresh(value, `${label}[key]`)
          return o
        }
        const none = ast.propertySignatures.length === 0
        at(none ? "empty record" : "no other keys", (v) => isRecord(v) && extra(v).length === 0, keep(0))
        at(none ? "one entry" : "one other key", (v) => isRecord(v) && extra(v).length === 1, keep(1))
        if (depth < MAX_DEPTH) walk(value, `${label}[key]`, depth + 1, {
          holds: (h) => place.holds((v) => isRecord(v) && extra(v).some((k) => h(v[k]))),
          force: (f) => place.force((v) => { const o = keep(Math.max(1, extra(v).length))(v) as Record<PropertyKey, unknown>; const k = extra(o)[0]!; o[k] = f(o[k]); return o })
        }, member)
        return
      }
      default:
        return
    }
  }
  walk(s.ast, label, 0, ROOT, undefined)
  return out
}

/** Why a Schema has nothing to generate from (Effect's arbitrary cannot be derived: a `Schema.declare` without
 *  one), or `undefined`. */
export const noGenerator = (s: Schema.Top): string | undefined => {
  try { Arbitrary.schema(s as never); return undefined } catch (e) { return firstLine(e).replace(/^Unable to derive an arbitrary for /, "") }
}

/** The sizes values are drawn at, in turn: small first, so empty and one-element values come early. */
const SIZES = [0, 1, 2, 4, 8] as const
/** `count` type-side values of a Schema from `seed`, at each size in turn. Fails with why if its filters reject every
 *  value tried. */
const draw = (s: Schema.Top, seed: string, count: number) => Effect.gen(function* () {
  const arbitrary = Arbitrary.schema(s as never) as Arbitrary.Arbitrary<unknown>
  const per = Math.ceil(count / SIZES.length)
  const draws: Array<ReadonlyArray<unknown>> = []
  for (const size of SIZES) {
    draws.push(yield* Arbitrary.sampleEffect(arbitrary, { count: per, size, seed: `${seed}/${size}`, maxDiscards: 1000 }).pipe(
      Effect.mapError(() => "its Schema's filters rejected every value tried")))
  }
  const out: Array<unknown> = []
  for (let i = 0; i < per; i++) for (const d of draws) out.push(d[i])
  return out
})

/** What a case sends: a value for each part (`key`, `argument`), as its type-side value and its JSON. */
export interface Part { readonly name: string; readonly label: string; readonly schema: Schema.Top }
export interface Case { readonly values: Readonly<Record<string, { readonly value: unknown; readonly json: unknown }>>; readonly classes: ReadonlyArray<string> }
export interface Plan {
  readonly cases: ReadonlyArray<Case>
  /** Every class, in order. */
  readonly classes: ReadonlyArray<string>
  /** The classes no case has: `--count` too small, or no value of it could be made. */
  readonly notReached: ReadonlyArray<string>
  /** Of those, the classes no value could be made of at all (generated or forced). */
  readonly notMade: ReadonlyArray<string>
  /** Generated values that do not encode to JSON (which cannot be sent), skipped. */
  readonly skipped: number
}
/**
 * The cases for `parts` (one, the argument; or a fresh actor's key and argument), `count` in all, from `seed`: first
 * a case for each class no earlier case has (a generated value of it, else one forced to it), then generated values
 * in order. A part's classes are named under its label. A Schema the parts' values all lack (no parts: an argument of
 * nothing) gives one class, `no argument`; one with no class, `any value`.
 */
export const plan = (parts: ReadonlyArray<Part>, seed: number, count: number) => Effect.gen(function* () {
  const pool = Math.max(count, 64) + 64
  const drawn: Record<string, ReadonlyArray<unknown>> = {}
  for (const p of parts) drawn[p.name] = yield* draw(p.schema, `${seed}/${p.name}`, pool)
  type Lifted = { readonly name: string; readonly part: string; readonly holds: Holds; readonly force: Force }
  const lifted: Array<Lifted> = parts.flatMap((p) => classesOf(p.schema, p.label, `${seed}/${p.name}/force`).map((c) => ({ ...c, part: p.name })))
  const classes = lifted.length > 0 ? lifted.map((c) => c.name) : [parts.length === 0 ? "no argument" : "any value"]
  let skipped = 0
  const encodeAll = (raw: Record<string, unknown>) => {
    const values: Record<string, { value: unknown; json: unknown }> = {}
    for (const p of parts) {
      try { values[p.name] = { value: raw[p.name], json: toJson(p.schema, raw[p.name]) } } catch { return undefined }
    }
    return values
  }
  const valid = (p: Part, v: unknown) => is(SchemaAST.toType(p.schema.ast))(v)
  const classesHeld = (raw: Record<string, unknown>) => lifted.length === 0 ? classes : lifted.filter((c) => c.holds(raw[c.part])).map((c) => c.name)
  const rawAt = (i: number) => Object.fromEntries(parts.map((p) => [p.name, drawn[p.name]![i]]))
  const cases: Array<Case> = []
  const used = new Set<number>()
  const held = new Set<string>()
  const notMade: Array<string> = []
  const push = (raw: Record<string, unknown>) => {
    const values = encodeAll(raw)
    if (values === undefined) { skipped++; return false }
    const cs = classesHeld(raw)
    cases.push({ values, classes: cs })
    for (const c of cs) held.add(c)
    return true
  }
  // (first, a case for each class no case has yet)
  for (const c of lifted) {
    if (cases.length >= count) break
    if (held.has(c.name)) continue
    let made = false
    for (let i = 0; i < pool && !made; i++) {
      if (used.has(i)) continue
      const raw = rawAt(i)
      if (!c.holds(raw[c.part])) continue
      used.add(i)
      made = push(raw)
    }
    if (made) continue
    // (no value generated has it: the first one, changed to have it, if that is still a value of the Schema)
    const base = rawAt(0)
    const forced = { ...base, [c.part]: c.force(base[c.part]) }
    const part = parts.find((p) => p.name === c.part)!
    if (c.holds(forced[c.part]) && valid(part, forced[c.part]) && push(forced)) continue
    notMade.push(c.name)
  }
  // (then generated values in order)
  for (let i = 0; i < pool && cases.length < count; i++) if (!used.has(i)) { used.add(i); push(rawAt(i)) }
  if (parts.length === 0) while (cases.length < count) cases.push({ values: {}, classes })
  return { cases, classes, notReached: classes.filter((c) => !held.has(c) && !(parts.length === 0 && cases.length > 0)), notMade, skipped } satisfies Plan
})
