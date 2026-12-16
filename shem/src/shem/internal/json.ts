/**
 * Values as JSON, through their Schemas: what crosses a host boundary (the
 * wire), what the store keeps (snapshots, timers, receipts), and what
 * names an actor (argument ids) is the Schema's JSON encoding
 * (`Schema.toCodecJson`), so a `Date`, an `Option` or a class instance
 * survives the trip exactly.
 *
 * JSON has one nothing, `null`, where a Schema may have two: `null` and
 * `undefined` (or void). Effect's encoding writes both as `null`, so a Schema
 * accepting both would lose one. Here, and only for such a Schema (a union
 * whose values include `null` and `undefined`), `undefined` is written as
 * `{"$undefined": true}` (as MongoDB's extended JSON writes it), wherever it
 * is in the value, but for an optional key, where it is the key left out
 * (so `{ a: undefined }` reads back as `{}`); every other Schema keeps
 * Effect's encoding unchanged. A
 * union in which another member could itself encode to that object
 * (`Schema.Unknown`, a record, `Schema.Json`) cannot be carried exactly, and
 * `define` refuses it (`checkJson`). Where absence can say "nothing" (an
 * argument left out: no body, no `value` parameter), callers leave it out
 * instead.
 *
 * And below a Schema's top, void is read as undefined, its type's one
 * value: `Schema.Void` accepts anything, so `Union([Void, Number])` would
 * otherwise encode 0 through it, as `null`.
 */
import { Effect, Equal, Exit, Option, Schema, SchemaAST, SchemaIssue, SchemaRepresentation, SchemaTransformation } from "effect"

type Ast = SchemaAST.AST
/** How `undefined` is written where `null` is a value too. */
export const UNDEFINED_JSON: { readonly $undefined: true } = { $undefined: true }
/** `undefined`, its type read as Undefined, encoded as `UNDEFINED_JSON` (a void member reads as it: void's value is undefined). */
const TaggedSchema = Schema.Struct({ $undefined: Schema.Literal(true) }).pipe(Schema.decodeTo(Schema.Undefined, SchemaTransformation.transform({
  decode: () => undefined,
  encode: () => UNDEFINED_JSON
}) as never))
const TAGGED: Ast = TaggedSchema.ast
/** The same as an optional key's type (a tagged leaf keeps its key optional). */
const TAGGED_OPTIONAL: Ast = Schema.optionalKey(TaggedSchema).ast
const taggedLike = (a: Ast): Ast => SchemaAST.isOptional(a) ? TAGGED_OPTIONAL : TAGGED

const accepts = (a: Ast, v: unknown): boolean => { try { return Schema.is(Schema.make(a as never) as never)(v) } catch { return false } }
const force = (a: Ast): Ast | undefined => { try { return (a as SchemaAST.Suspend).thunk() } catch { return undefined } }
const isNothing = (a: Ast) => (a._tag === "Undefined" || a._tag === "Void") && a.encoding === undefined
/** Whether an AST's values include null, as its type reads it (a void member's are only undefined). */
const acceptsNull = (a: Ast, path: ReadonlyArray<Ast> = []): boolean => {
  if (path.includes(a)) return false
  if (a.encoding === undefined && a._tag === "Void") return false
  if (a.encoding === undefined && a._tag === "Union") return a.types.some((t) => acceptsNull(t, [...path, a]))
  if (a.encoding === undefined && a._tag === "Suspend") { const i = force(a); return i !== undefined && acceptsNull(i, [...path, a]) }
  return accepts(a, null)
}
/** Whether a union's values include both `null` and `undefined` (or void) at its own level: then its `undefined` is
 *  written apart. */
const ambiguous = (a: SchemaAST.Union): boolean => hasAtLevel(a, isNothing) && acceptsNull(a)
/** An optional key whose type is such a union: there `undefined` is the key left out (`omitting`). */
export const omits = (t: Ast): t is SchemaAST.Union => SchemaAST.isOptional(t) && t.encoding === undefined && t._tag === "Union" && ambiguous(t)
/** A union without its undefined and void members (at its own level, through suspensions, as `hasAtLevel` reads
 *  it: a suspended void is one too, adversarial pass 97). */
const withoutNothing = (a: Ast, path: ReadonlyArray<Ast> = []): Ast => {
  if (a.encoding !== undefined || path.includes(a)) return a
  // (a suspension with nothing at its level is read through: what it holds, less its nothing)
  if (a._tag === "Suspend") { const i = force(a); return i !== undefined && hasAtLevel(i, isNothing) ? withoutNothing(i, [...path, a]) : a }
  if (a._tag !== "Union") return a
  const types = a.types.map((t) => withoutNothing(t, [...path, a])).filter((t) => !isNothing(t))
  return types.length === 0 ? Schema.Never.ast : new SchemaAST.Union(types, a.options, a.annotations, a.checks, undefined, undefined, a.encodingChecks)
}
/** An optional key's type that leaves the key out for `undefined`, and encodes its other values as this module does. */
const omitting = (t: SchemaAST.Union): Ast => {
  // (its void read as undefined, void's one value, at its level and below it, as `rewrite` reads void below a
  // Schema's top: `Schema.Void` would take null too, and below, in `optionalKey(Union([Null, Void, Array(Union([Void,
  // Number]))]))`, took 3 on the type side and wrote it as null; adversarial pass 98)
  const typeSide = devoidDeep(devoidLevel(new SchemaAST.Union(t.types, t.options, t.annotations, t.checks, undefined, undefined, t.encodingChecks)))
  // (its decoded side the type side only: a member with an encoding, a class or `NumberFromString`, kept its encoding
  // there, so a value was encoded twice and refused, "Expected P"; adversarial pass 99)
  return Schema.optionalKey(Schema.make(rewrite(withoutNothing(typeSide)) as never)).pipe(Schema.decodeTo(Schema.optionalKey(Schema.toType(Schema.make(typeSide as never))),
    SchemaTransformation.transformOptional({ decode: (o) => o, encode: (o: Option.Option<unknown>) => Option.filter(o, (v) => v !== undefined) }) as never)).ast
}

/** Void read as undefined at a union's own level (through suspensions, as `hasAtLevel` reads it: a suspended void
 *  took null, read as undefined, and its key was left out; adversarial pass 97). */
const isVoid = (a: Ast) => a._tag === "Void" && a.encoding === undefined
const devoidLevel = (a: Ast, path: ReadonlyArray<Ast> = []): Ast => a.encoding !== undefined || path.includes(a) ? a
  : a._tag === "Void" ? new SchemaAST.Undefined(a.annotations, a.checks, undefined, a.context)
  : a._tag === "Suspend" ? (() => { const i = force(a); return i !== undefined && hasAtLevel(i, isVoid) ? devoidLevel(i, [...path, a]) : a })()
  : a._tag === "Union" ? union(a, a.types.map((t) => devoidLevel(t, [...path, a]))) : a
/** Void read as undefined everywhere in an AST (through unions, structs, arrays, suspensions; not through an
 *  encoding or a declaration, whose own codecs read their parts), as `rewrite` reads void below a Schema's top. */
const devoidMemo = new WeakMap<Ast, Ast>()
const devoidDeep = (a: Ast): Ast => {
  if (a.encoding !== undefined) return a
  let out = devoidMemo.get(a)
  if (out) return out
  switch (a._tag) {
    case "Void": out = new SchemaAST.Undefined(a.annotations, a.checks, undefined, a.context); break
    case "Union": out = union(a, a.types.map(devoidDeep)); break
    case "Objects": {
      const ps = a.propertySignatures.map((p) => { const t = devoidDeep(p.type); return t === p.type ? p : new SchemaAST.PropertySignature(p.name, t) })
      const is = a.indexSignatures.map((i) => { const t = devoidDeep(i.type); return t === i.type ? i : new SchemaAST.IndexSignature(i.parameter, t) })
      out = ps.some((p, i) => p !== a.propertySignatures[i]) || is.some((x, i) => x !== a.indexSignatures[i])
        ? new SchemaAST.Objects(ps, is, a.annotations, a.checks, undefined, a.context, a.encodingChecks) : a
      break
    }
    case "Arrays": out = (a as unknown as { recur: (f: (a: Ast) => Ast) => Ast }).recur(devoidDeep); break
    case "Suspend": { const s = a; out = new SchemaAST.Suspend(() => devoidDeep(s.thunk()), s.annotations, undefined, undefined, s.context); break }
    default: out = a
  }
  devoidMemo.set(a, out)
  return out
}
/** Whether an AST has a part anywhere (through unions, structs, arrays, suspensions, type parameters) that is `kinds`. */
const hasDeep = (a: Ast, kinds: (a: Ast) => boolean, seen: Set<Ast> = new Set()): boolean => {
  if (seen.has(a)) return false
  seen.add(a)
  if (kinds(a)) return true
  if (a.encoding !== undefined) return false
  switch (a._tag) {
    case "Union": return a.types.some((t) => hasDeep(t, kinds, seen))
    case "Objects": return a.propertySignatures.some((p) => hasDeep(p.type, kinds, seen)) || a.indexSignatures.some((i) => hasDeep(i.type, kinds, seen))
    case "Arrays": return [...a.elements, ...a.rest].some((t) => hasDeep(t, kinds, seen))
    case "Declaration": return a.typeParameters.some((t) => hasDeep(t, kinds, seen))
    case "Suspend": { const i = force(a); return i !== undefined && hasDeep(i, kinds, seen) }
    default: return false
  }
}
const isNull = (a: Ast) => a._tag === "Null" && a.encoding === undefined
/** The kind of JSON a leaf encodes to (`any` where it may be of several). */
const kindOf = (a: Ast): string => {
  if (a.encoding !== undefined) return "any"
  switch (a._tag) {
    case "Null": case "Undefined": case "Void": return "null"
    case "Objects": return "object"
    case "Arrays": return "array"
    case "String": case "TemplateLiteral": return "string"
    case "Number": return "number"
    case "Boolean": return "boolean"
    case "Literal": return typeof (a as SchemaAST.Literal).literal
    default: return "any"
  }
}
/** A member's leaves at its own level. */
const leaves = (a: Ast, path: ReadonlyArray<Ast> = []): ReadonlyArray<Ast> =>
  path.includes(a) ? [] : a.encoding === undefined && a._tag === "Union" ? a.types.flatMap((t) => leaves(t, [...path, a]))
    : a.encoding === undefined && a._tag === "Suspend" ? (force(a) === undefined ? [a] : leaves(force(a)!, [...path, a])) : [a]
/** A struct's literal-typed keys and their values (its discriminants). */
const discriminants = (a: SchemaAST.Objects): ReadonlyMap<PropertyKey, unknown> =>
  new Map(a.propertySignatures.filter((p) => p.type._tag === "Literal" && p.type.encoding === undefined && !SchemaAST.isOptional(p.type)).map((p) => [p.name, (p.type as SchemaAST.Literal).literal]))
/** Whether two leaves can never encode to the same JSON (of different kinds, or structs told apart by a literal key). */
const leavesDisjoint = (x: Ast, y: Ast): boolean => {
  const kx = kindOf(x), ky = kindOf(y)
  if (kx === "any" || ky === "any") return false
  if (kx !== ky) return true
  if (x._tag === "Objects" && y._tag === "Objects") {
    const dx = discriminants(x), dy = discriminants(y)
    return [...dx].some(([k, v]) => dy.has(k) && dy.get(k) !== v)
  }
  return false
}
const disjoint = (a: Ast, b: Ast): boolean => leaves(a).every((x) => leaves(b).every((y) => leavesDisjoint(x, y)))
/**
 * Whether one of a union's members has undefined (or void) inside it where another, whose JSON it may share, has
 * null (`Union([Array(Void), Array(Null)])`, both `[null]`): then its undefined is written apart throughout. (At the
 * union's own level, `ambiguous` decides; members told apart by kind or a literal key, as a message's `_tag`, are
 * not.)
 */
const mixed = (a: SchemaAST.Union): boolean =>
  a.types.some((t, i) => hasDeep(t, isNothing) && a.types.some((u, j) => j !== i && hasDeep(u, isNull) && !(hasAtLevel(t, isNothing) && hasAtLevel(u, isNull)) && !disjoint(t, u)))
/** Whether an AST has a member, at its own level (through unions and suspensions), that is `kinds`. */
const hasAtLevel = (a: Ast, kinds: (a: Ast) => boolean, path: ReadonlyArray<Ast> = []): boolean => {
  if (path.includes(a)) return false
  if (kinds(a)) return true
  if (a.encoding !== undefined) return false
  if (a._tag === "Union") return a.types.some((t) => hasAtLevel(t, kinds, [...path, a]))
  if (a._tag === "Suspend") { const i = force(a); return i !== undefined && hasAtLevel(i, kinds, [...path, a]) }
  return false
}
/** Members in a stable order: those for which `first` holds before the others. */
const ordered = (types: ReadonlyArray<Ast>, first: (a: Ast) => boolean): ReadonlyArray<Ast> => {
  const sorted = [...types.filter(first), ...types.filter((t) => !first(t))]
  return sorted.every((t, i) => t === types[i]) ? types : sorted
}
const union = (a: SchemaAST.Union, types: ReadonlyArray<Ast>): Ast =>
  types === a.types ? a : new SchemaAST.Union(types, a.options, a.annotations, a.checks, undefined, a.context, a.encodingChecks)

/** `undefined` and void at a union's own level written as `UNDEFINED_JSON`, tried first (so the object decodes as it);
 *  its members otherwise encoded as `rewrite` encodes them. */
const tagLevelMemos = [new WeakMap<Ast, Ast>(), new WeakMap<Ast, Ast>()]
const tagLevel = (a: Ast): Ast => {
  const tagLevelMemo = tagLevelMemos[shaping ? 1 : 0]!
  const hit = tagLevelMemo.get(a)
  if (hit) return hit
  let out = a
  if (a.encoding !== undefined) out = rewrite(a)
  else {
    if (a._tag === "Undefined" || a._tag === "Void") out = taggedLike(a)
    else if (a._tag === "Union") out = union(a, ordered(a.types.map(tagLevel), (t) => hasAtLevel(t, (x) => x === TAGGED || x === TAGGED_OPTIONAL)))
    else if (a._tag === "Suspend") { const s = a, m = shaping; out = new SchemaAST.Suspend(() => inMode(m, () => tagLevel(s.thunk())), s.annotations, undefined, undefined, s.context) }
    else out = rewrite(a)
  }
  tagLevelMemo.set(a, out)
  return out
}
/** `undefined` and void everywhere in an AST written as `UNDEFINED_JSON` (an optional key whose type has null and
 *  undefined leaves the key out instead), each union trying its tagged members first (so the object decodes as
 *  undefined); its other parts encoded as `rewrite` encodes them. */
const tagMemos = [new WeakMap<Ast, Ast>(), new WeakMap<Ast, Ast>()]
const tag = (a: Ast): Ast => {
  const tagMemo = tagMemos[shaping ? 1 : 0]!
  const hit = tagMemo.get(a)
  if (hit) return hit
  let out = a
  if (a.encoding !== undefined) out = rewrite(a)
  else {
    switch (a._tag) {
      case "Undefined": case "Void": out = taggedLike(a); break
      case "Union": out = union(a, ordered(a.types.map(tag), (t) => hasAtLevel(t, (x) => x === TAGGED || x === TAGGED_OPTIONAL))); break
      case "Objects": out = objects(a, tag); break
      case "Arrays": out = (a as unknown as { recur: (f: (a: Ast) => Ast) => Ast }).recur(tag); break
      case "Suspend": { const s = a, m = shaping; out = new SchemaAST.Suspend(() => inMode(m, () => tag(s.thunk())), s.annotations, undefined, undefined, s.context); break }
      default: out = rewrite(a)
    }
  }
  tagMemo.set(a, out)
  return out
}
/** A struct's keys encoded by `f`, an optional key whose type has null and undefined leaving the key out for undefined. */
const objects = (a: SchemaAST.Objects, f: (a: Ast) => Ast): Ast => {
  const ps = a.propertySignatures.map((p) => { const t = omits(p.type) ? omitting(p.type) : f(p.type); return t === p.type ? p : new SchemaAST.PropertySignature(p.name, t) })
  const is = a.indexSignatures.map((i) => { const t = f(i.type); return t === i.type ? i : new SchemaAST.IndexSignature(i.parameter, t) })
  return ps.some((p, i) => p !== a.propertySignatures[i]) || is.some((x, i) => x !== a.indexSignatures[i])
    ? new SchemaAST.Objects(ps, is, a.annotations, a.checks, undefined, a.context, a.encodingChecks) : a
}

/** Whether a Schema's AST needs this module's encoding (an ambiguous union, an optional key of one, or void below
 *  its top). */
const needs = (a: Ast, seen: Set<Ast> = new Set()): boolean => {
  if (seen.has(a)) return false
  seen.add(a)
  // (an encoded AST by its encoding's end, which its JSON is: `rewrite`)
  if (a.encoding !== undefined) return needs(encodedEnd(a), seen) || (a._tag === "Declaration" && a.typeParameters.some((t) => needs(t, seen)))
  switch (a._tag) {
    case "Void": return true
    case "Union": return ambiguous(a) || mixed(a) || overlapping(a) || instancesBeside(a) || a.types.some((t) => needs(t, seen))
    case "Objects": return a.propertySignatures.some((p) => omits(p.type) || needs(p.type, seen)) || a.indexSignatures.some((i) => needs(i.type, seen))
    case "Arrays": return [...a.elements, ...a.rest].some((t) => needs(t, seen))
    case "Declaration": return a.typeParameters.some((t) => needs(t, seen))
    case "Suspend": { const i = force(a); return i !== undefined && needs(i, seen) }
    default: return false
  }
}
/** (Effect's own, kept out of its declarations: an AST with its encoding replaced) */
const replaceEncoding = (SchemaAST as unknown as { readonly replaceEncoding: (a: Ast, encoding: ReadonlyArray<SchemaAST.Link>) => Ast }).replaceEncoding
/** Where an AST's encoding ends: the AST its JSON has the shape of (itself, without an encoding). */
const encodedEnd = (a: Ast): Ast => a.encoding === undefined ? a : encodedEnd(a.encoding[a.encoding.length - 1]!.to)
/** An AST with the end of its encoding replaced by `f` of it (itself, without one). */
const atEncodedEnd = (a: Ast, f: (end: Ast) => Ast): Ast => {
  if (a.encoding === undefined) return f(a)
  const links = a.encoding, last = links[links.length - 1]!
  const to = atEncodedEnd(last.to, f)
  return to === last.to ? a : replaceEncoding(a, [...links.slice(0, -1), new SchemaAST.Link(to, last.transformation)])
}
/** The object an AST's JSON is, if it is one: the struct (or record) its encoding ends in. */
const objectEnd = (a: Ast): SchemaAST.Objects | undefined => { const e = encodedEnd(a); return e._tag === "Objects" ? e : undefined }
/**
 * A union's object members, through its own levels (nested unions and suspensions, as `leaves` reads them), in
 * order, each with the form the union's rewrite gives it (`tag` below a union whose undefined is tagged throughout,
 * else `rewrite`): plain structs, records and structs with a rest, and members whose encoding ends in one (a
 * `Schema.Class`, a struct with renamed keys).
 */
// (`lazy`: reached through a suspension, so possibly the AST being rewritten itself, a recursive class or struct: its
// form is built only when used, adversarial pass 97)
const objectMembers = (a: SchemaAST.Union): ReadonlyArray<{ readonly member: Ast; readonly form: () => Ast; readonly lazy: boolean }> => {
  const out: Array<{ readonly member: Ast; readonly form: () => Ast; readonly lazy: boolean }> = []
  // (the mode: how a member at that level is rewritten, as `rewrite`, `tagLevel` and `tag` descend)
  const walk = (x: Ast, mode: "rewrite" | "level" | "tag", path: ReadonlyArray<Ast>): void => {
    if (path.includes(x)) return
    if (x.encoding === undefined && x._tag === "Union") {
      const next = mode === "rewrite" ? (mixed(x) ? "tag" : ambiguous(x) ? "level" : "rewrite") : mode
      return x.types.forEach((t) => walk(t, next, [...path, x]))
    }
    if (x.encoding === undefined && x._tag === "Suspend") { const i = force(x); if (i !== undefined) walk(i, mode, [...path, x]); return }
    if (objectEnd(x) !== undefined && !out.some((o) => o.member === x)) out.push({ member: x, form: () => mode === "tag" ? tag(x) : rewrite(x), lazy: path.some((p) => p._tag === "Suspend") })
  }
  walk(a, "rewrite", [])
  return out
}
/** Whether no literal key of two objects' ever lets one JSON object be both (`_tag`, say). */
const objectsDisjoint = (x: SchemaAST.Objects, y: SchemaAST.Objects): boolean => leavesDisjoint(x, y)
/**
 * Whether two of a union's object members may take one object (no literal key tells them apart). Effect's union
 * takes the first member that fits, and a struct drops the keys it does not declare: in
 * `Union([Struct({ a: optional(String) }), Struct({ b: String })])`, `{ b: "x" }` encoded and decoded as `{}`
 * (adversarial pass 95); so with the struct inside a nested union or a suspension, a record or a struct with a rest
 * after it, or a `Schema.Class` (adversarial pass 96). Such a union tries each object member first exactly
 * (`exactFirst`).
 */
const overlapping = (a: SchemaAST.Union): boolean => {
  const os = objectMembers(a).map((o) => objectEnd(o.member)!)
  return os.some((x, i) => os.some((y, j) => j > i && !objectsDisjoint(x, y)))
}
/** Whether an index signature's parameter takes a key. */
const keyOf = (i: SchemaAST.IndexSignature, k: string): boolean => accepts(i.parameter, k)
/** An object that takes no key it neither declares nor has an index signature for: every other key is selected by
 *  an index signature of never (a record of every string key is itself). */
const exactObjects = (o: SchemaAST.Objects): SchemaAST.Objects => {
  if (o.indexSignatures.some((i) => i.parameter.encoding === undefined && i.parameter._tag === "String" && !i.parameter.checks)) return o
  const names = new Set<PropertyKey>(o.propertySignatures.map((p) => p.name))
  const others = Schema.Record(Schema.String.check(Schema.makeFilter((k: string) => !names.has(k) && !o.indexSignatures.some((i) => keyOf(i, k)))), Schema.Never).ast as SchemaAST.Objects
  return new SchemaAST.Objects(o.propertySignatures, [...o.indexSignatures, ...others.indexSignatures], o.annotations, o.checks, o.encoding, o.context, o.encodingChecks)
}
/**
 * A member taking only the objects it takes whole, all the way down: every struct and record in it exact (no key it
 * does not declare) and, on its type side, taking plain objects only (not a class instance, a `Date`, an `Option`);
 * along an encoding, its end made so (a class, whose type is its instances, then encodes to and decodes from the
 * exact end). Exact at the top only, a member took a value whose difference lay one level down (`Union([Struct({ x:
 * Struct({ a? }) }), Struct({ x: TaggedClass })])` wrote the instance as `{}`; adversarial pass 97). Arrays,
 * unions, suspensions (lazily: a recursive member) and records' values are read through; a declaration without an
 * encoding (`Option`, `Date`) is left as it is.
 */
// (`checked`: whether its objects refuse an instance of a declaration, `takenAsObject`: only where a declaration
// stands beside a struct, `plainFirst`; elsewhere, as decisions 278 and 279 had it, an exact form takes any object
// with its keys, a `Data.Class` instance or another realm's too, adversarial pass 98)
const exactMemos = [new WeakMap<Ast, Ast>(), new WeakMap<Ast, Ast>(), new WeakMap<Ast, Ast>(), new WeakMap<Ast, Ast>()]
const exactDeep = (a: Ast, plain = true, checked = true): Ast => {
  const memoOf = exactMemos[(plain ? 1 : 0) + (checked ? 2 : 0)]!
  const hit = memoOf.get(a)
  if (hit) return hit
  let out: Ast = a
  // (the object itself: its keys exact, its values exact in turn; plain-only where a value arrives as itself, not at
  // an encoding's end, which a class's transformation hands its instance)
  const objects = (o: SchemaAST.Objects): SchemaAST.Objects => exactObjects(new SchemaAST.Objects(
    o.propertySignatures.map((p) => new SchemaAST.PropertySignature(p.name, exactDeep(p.type, true, checked))),
    o.indexSignatures.map((i) => new SchemaAST.IndexSignature(i.parameter, exactDeep(i.type, true, checked))),
    o.annotations, (plain && checked ? [...(o.checks ?? []), plainCheck] : o.checks) as never, o.encoding, o.context, o.encodingChecks))
  if (a.encoding !== undefined) {
    const self = a._tag === "Objects" ? objects(a) : a
    const links = self.encoding!, last = links[links.length - 1]!
    const to = exactDeep(last.to, false, checked)
    out = to === last.to && self === a ? a : replaceEncoding(self, [...links.slice(0, -1), new SchemaAST.Link(to, last.transformation)])
  } else switch (a._tag) {
    case "Objects": out = objects(a); break
    case "Union": out = union(a, a.types.map((t) => exactDeep(t, true, checked))); break
    case "Arrays": out = (a as unknown as { recur: (f: (a: Ast) => Ast) => Ast }).recur((t) => exactDeep(t, true, checked)); break
    case "Suspend": { const s = a; out = new SchemaAST.Suspend(() => exactDeep(s.thunk(), plain, checked), s.annotations, undefined, undefined, s.context); break }
  }
  memoOf.set(a, out)
  // (and its output is its own exact form: a recursive member's exact forms sit in the union its suspensions return to,
  // so re-applying `exactDeep` to them built new nodes on every lap, without end; Effect's JSON Schema of the codec
  // overflowed the stack, adversarial pass 99)
  memoOf.set(out, out)
  return out
}
const exact = (a: Ast, checked: boolean): Ast => exactDeep(a, true, checked)
/** A union's object members tried first exactly, in order, then every member as it was: a value one member takes
 *  whole is that member's, keys and all; one none takes whole (a struct's unknown keys, which Effect drops) is read
 *  as before. The exact forms go where the first object member is: a member before it (a `Duration`, whose JSON a
 *  record would take) keeps its place (adversarial pass 97). (A member reached through a suspension is suspended
 *  too: its form may be the AST being rewritten, as a recursive class's, whose rewrite is not yet memoized; building
 *  it eagerly recursed without end, adversarial pass 97.) */
const exactForms = (original: SchemaAST.Union, checked: boolean): ReadonlyArray<Ast> =>
  objectMembers(original).map((o) => o.lazy ? new SchemaAST.Suspend(() => exact(o.form(), checked)) : exact(o.form(), checked))
/** Where a rewritten union's first object member is (at its level; `UNDEFINED_JSON`'s struct is none). */
const firstObject = (types: ReadonlyArray<Ast>): number => {
  const i = types.findIndex((t) => hasAtLevel(t, (x) => x !== TAGGED && x !== TAGGED_OPTIONAL && objectEnd(x) !== undefined))
  return i < 0 ? types.length : i
}
/** A union's members with its nested unions (without checks of their own) spread in place: the order Effect tries
 *  them in, so a member before every object member is found inside a nested union too. */
const flat = (types: ReadonlyArray<Ast>): ReadonlyArray<Ast> =>
  types.flatMap((t) => t.encoding === undefined && t._tag === "Union" && (t.checks === undefined || t.checks.length === 0) ? flat(t.types) : [t])
const exactFirst = (a: SchemaAST.Union, original: SchemaAST.Union): Ast => {
  const base = flat(a.types), at = firstObject(base)
  return union(a, [...base.slice(0, at), ...exactForms(original, false), ...base.slice(at)])
}

/** Whether an object is one a struct or record takes as an object, not an instance of a declaration beside it: not
 *  a built-in with internal slots (a `Date`, `Map`, `RegExp`, `Uint8Array`, `URL`, an `Error`, from any realm), not
 *  an Effect value with its own equality (an `Option`, a `Duration`), not an instance of a `Schema.Class`. A plain
 *  object, one without a prototype, another realm's, a `Data.Class` instance or a plain class's is (decisions 278
 *  and 279 carried them by their keys; adversarial pass 98). */
const takenAsObject = (v: unknown): boolean => {
  const p = Object.getPrototypeOf(v)
  if (p === Object.prototype || p === null) return true
  if (Object.prototype.toString.call(v) !== "[object Object]" || Equal.isEqual(v)) return false
  const ctor = (p as { readonly constructor?: unknown }).constructor
  return !(typeof ctor === "function" && Schema.isSchema(ctor))
}
const plainCheck = Schema.makeFilter((v: unknown) => takenAsObject(v), { expected: "an object, not an instance of a declaration" } as never)
/**
 * Whether a union has, at its own levels, a struct or record member beside a declaration (a `Date`, an `Option`, a
 * `ReadonlyMap`, a `Duration`, a class). Effect's union encodes a value by the first member whose type takes it, and
 * a struct of optional keys (or a record) takes any object: a `Date` after it was written as `{}` (adversarial pass
 * 97). Such a union tries its struct and record members first on plain objects only (`plainFirst`).
 */
const instancesBeside = (a: SchemaAST.Union): boolean => {
  const ls = leaves(a)
  // (an object member, a class too, which takes a declaration's object JSON when its keys are optional)
  // (a struct by its type side too: one with renamed keys, or carried as a JSON string, takes any object; adversarial
  // pass 98)
  return ls.some((l) => objectEnd(l) !== undefined || l._tag === "Objects") && ls.some((l) => l._tag === "Declaration" && (l.encoding === undefined || objectEnd(l) === undefined))
}
const plainMemo = new WeakMap<Ast, Ast>()
/** A member with its struct and record members (at its own levels) taking plain objects only. */
// (an encoded struct, one with renamed keys or carried as a JSON string, on its type side too: it took a Date whole,
// adversarial pass 98; an encoded declaration, a class, takes its own instances only)
const plainOnly = (a: Ast): Ast => {
  if (a.encoding !== undefined && a._tag !== "Objects") return a
  let out = plainMemo.get(a)
  if (out) return out
  out = a._tag === "Objects" ? new SchemaAST.Objects(a.propertySignatures, a.indexSignatures, a.annotations, [...(a.checks ?? []), plainCheck] as never, a.encoding, a.context, a.encodingChecks)
    : a._tag === "Union" ? union(a, a.types.map(plainOnly))
    : a._tag === "Suspend" ? (() => { const s = a; return new SchemaAST.Suspend(() => plainOnly(s.thunk()), s.annotations, undefined, undefined, s.context) })()
    : a
  plainMemo.set(a, out)
  return out
}
/** Whether a declaration's JSON is always an object (an `Option`'s, a `Duration`'s), which a struct of optional keys
 *  would take when decoding. */
const objectJsonMemo = new WeakMap<Ast, boolean>()
const objectJson = (a: Ast): boolean => {
  let out = objectJsonMemo.get(a)
  if (out === undefined) {
    try {
      const doc = Schema.toJsonSchemaDocument(Schema.toCodecJson(Schema.make(a as never)) as never) as { readonly schema: Record<string, unknown>; readonly definitions?: Record<string, Record<string, unknown>> }
      const at = (j: Record<string, unknown> | undefined): Record<string, unknown> | undefined => typeof j?.$ref === "string" ? doc.definitions?.[j.$ref.split("/").pop()!] : j
      const isObject = (j: Record<string, unknown> | undefined, depth = 0): boolean => {
        const r = at(j)
        if (r === undefined || depth > 8) return false
        if (r.type === "object") return true
        const alts = (r.anyOf ?? r.oneOf) as ReadonlyArray<Record<string, unknown>> | undefined
        return Array.isArray(alts) && alts.length > 0 && alts.every((x) => isObject(x, depth + 1))
      }
      out = isObject(doc.schema)
    } catch { out = false }
    objectJsonMemo.set(a, out)
  }
  return out
}
/**
 * The JSON objects a declaration may be written as, one per object form its JSON Schema lists, each with a test of
 * whether an object (a member's exact end) may take one of them whole, read from the structure, not from samples
 * (one sample per form let a member narrowed by a check or a literal through: `{ _tag: "Some", value: minLength(2) }`
 * took `Option.some("hello")`'s JSON; adversarial pass 98): every key the form requires the object takes, with a type
 * that may hold one of the form's values there (by literal, by kind; checks read as passing, a part with an encoding
 * as taking any), and every key the object requires is one the form has.
 */
interface JsonForm { readonly sample: unknown; readonly takenBy: (o: SchemaAST.Objects) => boolean }
const formsMemo = new WeakMap<Ast, ReadonlyArray<JsonForm>>()
const jsonForms = (a: Ast): ReadonlyArray<JsonForm> => {
  let out = formsMemo.get(a)
  if (out) return out
  try {
    const doc = Schema.toJsonSchemaDocument(Schema.toCodecJson(Schema.make(a as never)) as never) as { readonly schema: Record<string, unknown>; readonly definitions?: Record<string, Record<string, unknown>> }
    type J = Record<string, unknown>
    const at = (j: J | undefined): J | undefined => typeof j?.$ref === "string" ? doc.definitions?.[j.$ref.split("/").pop()!] : j
    const alternatives = (r: J): ReadonlyArray<J> | undefined => { const alts = (r.anyOf ?? r.oneOf) as ReadonlyArray<J> | undefined; return Array.isArray(alts) && alts.length > 0 ? alts : undefined }
    const kindOfJson = (t: unknown): string | undefined => t === "integer" ? "number" : typeof t === "string" ? t : undefined
    /** Whether a member's type may hold this one JSON value (a leaf of its kind, or the literal itself). */
    const holdsValue = (t: Ast, e: unknown): boolean => leaves(t).some((l) => {
      if (l.encoding !== undefined) return true
      if (l._tag === "Never") return false
      if (l._tag === "Literal") return (l as SchemaAST.Literal).literal === e
      const k = kindOf(l)
      return k === "any" || k === (e === null ? "null" : Array.isArray(e) ? "array" : typeof e)
    })
    /** Whether a member's type may hold a value of a JSON Schema. */
    const holds = (t: Ast, j: J | undefined, depth: number): boolean => {
      const r = at(j)
      if (r === undefined || depth > 8) return true
      if (Array.isArray(r.enum)) return r.enum.some((e) => holdsValue(t, e))
      if ("const" in r) return holdsValue(t, r.const)
      const alts = alternatives(r)
      if (alts) return alts.some((x) => holds(t, x, depth + 1))
      const kinds = Array.isArray(r.type) ? r.type.map(kindOfJson) : [kindOfJson(r.type)]
      if (kinds.some((k) => k === undefined)) return true
      return leaves(t).some((l) => { const k = kindOf(l); return l.encoding !== undefined || (l._tag !== "Never" && (k === "any" || kinds.includes(k))) })
    }
    const sampleOf = (j: J | undefined, depth: number): unknown => {
      const r = at(j)
      if (r === undefined || depth > 6) return null
      if (Array.isArray(r.enum) && r.enum.length > 0) return r.enum[0]
      if ("const" in r) return r.const
      const alts = alternatives(r)
      if (alts) return sampleOf(alts[0], depth + 1)
      switch (kindOfJson(r.type)) {
        case "string": return "…"
        case "number": return 0
        case "boolean": return true
        case "array": return []
        case "object": return {}
        default: return null
      }
    }
    const formOf = (r: J): JsonForm => {
      const props = (r.properties ?? {}) as Record<string, J>
      const required = Array.isArray(r.required) ? (r.required as ReadonlyArray<string>) : []
      return {
        sample: Object.fromEntries(required.map((k) => [k, sampleOf(props[k], 0)])),
        takenBy: (o) => required.every((k) => { const t = typeAt(o, k); return t !== undefined && holds(t, props[k], 0) }) &&
          o.propertySignatures.every((p) => SchemaAST.isOptional(p.type) || Object.hasOwn(props, String(p.name)))
      }
    }
    const forms = (j: J | undefined, depth: number): ReadonlyArray<JsonForm> => {
      const r = at(j)
      if (r === undefined || depth > 6) return []
      if (r.type === "object") return [formOf(r)]
      return alternatives(r)?.flatMap((x) => forms(x, depth + 1)) ?? []
    }
    out = forms(doc.schema, 0)
  } catch { out = [] }
  formsMemo.set(a, out)
  return out
}

/**
 * A union with an instance's member beside a struct or record: tried with its object members exact where the first
 * of them is, then its declarations after that whose JSON is an object (an `Option`, which a struct of optional keys
 * took when decoding), then its other members as they were, each struct and record taking plain objects only; then
 * as it was. So a plain object goes where it went (decoding, a struct's output is one; what a struct wrote, its exact
 * form takes whole), an instance to the member of its kind (a Date to the Date), one none of those takes (an
 * instance of another class) as before, and a member before every object member keeps its place.
 */
// (in place of `exactFirst`, whose exact forms it places too)
const plainFirst = (u: SchemaAST.Union, original: SchemaAST.Union): Ast => {
  const base = flat(u.types)
  const at = firstObject(base)
  // (a declaration among a later member's leaves: through nested unions and suspensions)
  const lifted = [...new Set(base.slice(at).flatMap((t) => leaves(t).filter((l) => l._tag === "Declaration" && l.encoding === undefined && objectJson(l))))]
  const types = [...base.slice(0, at), ...exactForms(original, true), ...lifted, ...base.slice(at).filter((t) => !lifted.includes(t))]
  return new SchemaAST.Union([...types.map(plainOnly), u], u.options, u.annotations, u.checks, undefined, u.context, u.encodingChecks)
}

/** A property's type where the key is present (an optional key's undefined is the key left out). */
const presentType = (p: SchemaAST.PropertySignature): Ast => SchemaAST.isOptional(p.type) ? withoutNothing(p.type) : p.type
/** What an object takes under a key, if it takes the key. */
const typeAt = (o: SchemaAST.Objects, k: string): Ast | undefined => {
  const p = o.propertySignatures.find((x) => x.name === k)
  if (p) return presentType(p)
  return o.indexSignatures.find((i) => keyOf(i, k))?.type
}
const isLiteral = (a: Ast) => a._tag === "Literal" && a.encoding === undefined
/** Whether two types can never be the same JSON (of different kinds, or different literals). */
const valuesDisjoint = (x: Ast, y: Ast): boolean => disjoint(x, y) ||
  (leaves(x).every(isLiteral) && leaves(y).every(isLiteral) && !leaves(x).some((l) => leaves(y).some((m) => (l as SchemaAST.Literal).literal === (m as SchemaAST.Literal).literal)))
/** Whether two objects may both take one JSON object whole: each takes every key the other requires, with values
 *  that may be alike. */
const mayCoincide = (x: SchemaAST.Objects, y: SchemaAST.Objects): boolean => {
  const required = (o: SchemaAST.Objects) => o.propertySignatures.filter((p) => !SchemaAST.isOptional(p.type)).map((p) => String(p.name))
  return [...required(x), ...required(y)].every((k) => { const tx = typeAt(x, k), ty = typeAt(y, k); return tx !== undefined && ty !== undefined && !valuesDisjoint(tx, ty) })
}
/**
 * The AST encoded as this module encodes it: ambiguous unions' undefined tagged (or, on an optional key, left
 * out), and void below the top read as undefined, the only value its type has (`Schema.Void` accepts anything, so
 * in `Union([Void, Number])` it would take 0, or in `Union([Array(Void), ...])` every array); the rest as it is.
 * (Void at the top stays itself: a function typed to return void may return anything, which is dropped.)
 */
const memos = [new WeakMap<Ast, Ast>(), new WeakMap<Ast, Ast>()]
/** Whether `rewrite` gives a JSON shape only (`jsonSide`): undefined tagged as written, no exact forms (which only
 *  order how members decode, each taking JSON its member takes too). Each mode its own memos; a suspension keeps its
 *  mode. */
let shaping = false
const inMode = <A>(m: boolean, f: () => A): A => { const was = shaping; shaping = m; try { return f() } finally { shaping = was } }
const rewrite = (a: Ast): Ast => {
  const memo = memos[shaping ? 1 : 0]!
  const hit = memo.get(a)
  if (hit) return hit
  let out: Ast = a
  if (a.encoding === undefined) {
    switch (a._tag) {
      case "Void": out = new SchemaAST.Undefined(a.annotations, a.checks, undefined, a.context); break
      case "Union": {
        // (a union with null and undefined, at its level or in members alike in shape, has its undefined tagged)
        out = mixed(a) ? tag(a) : ambiguous(a) ? tagLevel(a) : union(a, a.types.map(rewrite))
        if (out._tag === "Union" && !shaping) out = instancesBeside(a) ? plainFirst(out, a) : overlapping(a) ? exactFirst(out, a) : out
        break
      }
      case "Objects": out = objects(a, rewrite); break
      case "Arrays": case "Declaration": out = (a as unknown as { recur: (f: (a: Ast) => Ast) => Ast }).recur(rewrite); break
      case "Suspend": { const s = a, m = shaping; out = new SchemaAST.Suspend(() => inMode(m, () => rewrite(s.thunk())), s.annotations, undefined, undefined, s.context); break }
    }
  } else {
    // an encoded AST (a `Schema.Class`, a struct with renamed keys) has the JSON of its encoding's end: rewritten as
    // any part is (adversarial pass 96: a class's field of struct union was carried as Effect's default)
    // (a declaration's type parameters too, from which its JSON codec is built: a class's fields)
    // (only where those type parameters are the encoding's own end, as a class's fields are: a transformation decoding
    // to another declaration, `OptionFromNullOr`, has its type side there, which must not encode; rewritten, an
    // ambiguous union in it tagged undefined before the transformation, and the encoded side refused the tag. Its void
    // is still read as undefined, adding no encoding; adversarial pass 99)
    const own = a._tag === "Declaration" && a.typeParameters.includes(a.encoding[a.encoding.length - 1]!.to)
    const base = a._tag === "Declaration" ? replaceEncoding((a as unknown as { recur: (f: (a: Ast) => Ast) => Ast }).recur(own ? rewrite : devoidDeep), a.encoding) : a
    // (a JSON shape, `shaping`: a struct with renamed keys, `encodeKeys`, encodes to a struct of its fields' encoded
    // sides, Effect's `toEncoded`, where a field's JSON string has lost its content: marked with it, `withContents`)
    const end = encodedEnd(a)
    out = shaping && a._tag === "Objects" && end._tag === "Objects" && a.encoding[a.encoding.length - 1]!.to === end ? atEncodedEnd(replaceEncoding(base, [...base.encoding!.slice(0, -1), new SchemaAST.Link(withContents(a, end), base.encoding![base.encoding!.length - 1]!.transformation)]), rewrite) : atEncodedEnd(base, rewrite)
  }
  memo.set(a, out)
  return out
}

/** The annotation a JSON string carries its content in, as the representation of the part it encodes (`jsonSide`;
 *  `jsonRepresentation` moves it into the String's `content`). */
export const CONTENT = "shem/content"
/**
 * An encoded struct (`encodeKeys`'s, of its fields' encoded sides) whose JSON strings (a field, or a union member
 * of one, `Schema.fromJsonString`'s) are marked with their content: the representation of the source field's part
 * they encode. Only an annotation: every decision on the struct's JSON reads it as it was (a string).
 */
const withContents = (source: SchemaAST.Objects, end: SchemaAST.Objects): SchemaAST.Objects => {
  // (the encoded side read alongside the source, part by part: Effect's `toEncoded` maps each part to its encoded
  // side in place, all the way down, so the two have one shape; a JSON string in it is marked with the content of the
  // part it encodes, which only the source still has)
  type Recur = { recur: (f: (a: Ast) => Ast) => Ast }
  const memo = new Map<Ast, Map<Ast, Ast>>()
  const walk = (src: Ast, enc: Ast): Ast => {
    let bySrc = memo.get(enc)
    const hit = bySrc?.get(src)
    if (hit) return hit
    if (!bySrc) { bySrc = new Map(); memo.set(enc, bySrc) }
    let out = enc
    if (src.encoding !== undefined) {
      if (isJsonString(encodedEnd(src))) out = enc._tag === "String" ? (SchemaAST as unknown as { readonly annotate: (a: Ast, annotations: object) => Ast }).annotate(enc, { [CONTENT]: SchemaRepresentation.toJson(SchemaRepresentation.toRepresentation(src)) }) : enc
      else {
        const to = src.encoding[src.encoding.length - 1]!.to
        // (a struct with renamed keys inside: its encoded struct's fields are `toEncoded` too, read alongside its own)
        out = src._tag === "Objects" && to._tag === "Objects" && to.encoding === undefined && enc._tag === "Objects" && enc.encoding === undefined
          ? objects(src, enc, renamed(src))
          : walk(to, enc)
      }
    } else if (enc.encoding === undefined && src._tag === enc._tag) {
      switch (src._tag) {
        case "Union": { const e = enc as SchemaAST.Union; if (e.types.length === src.types.length) { const ts = e.types.map((t, k) => walk(src.types[k]!, t)); out = ts.some((x, k) => x !== e.types[k]) ? new SchemaAST.Union(ts, e.options, e.annotations, e.checks, undefined, e.context, e.encodingChecks) : e } break }
        case "Objects": out = objects(src, enc as SchemaAST.Objects, (p, q) => p.name === q.name); break
        case "Arrays": case "Declaration": {
          const parts = src._tag === "Arrays" ? [...src.elements, ...src.rest] : src.typeParameters
          const encParts = enc._tag === "Arrays" ? [...enc.elements, ...enc.rest] : (enc as SchemaAST.Declaration).typeParameters
          if (parts.length === encParts.length) { let k = 0; out = (enc as unknown as Recur).recur((t) => walk(parts[k++]!, t)) }
          break
        }
        case "Suspend": { const x = src, e = enc as SchemaAST.Suspend; out = new SchemaAST.Suspend(() => { const i = force(x); return i === undefined ? e.thunk() : walk(i, e.thunk()) }, e.annotations, undefined, undefined, e.context); break }
      }
    }
    bySrc.set(src, out)
    return out
  }
  /** A struct with renamed keys (`encodeKeys`): each encoded key's field, by the renaming itself where it can be read
   *  (its transformation's encode applied to the fields' names), else by type (each encoded key's type is its field's
   *  `toEncoded`, memoized); fields of one encoded type (every JSON string is one AST) then go by place. */
  const renamed = (src: SchemaAST.Objects): ((p: SchemaAST.PropertySignature, q: SchemaAST.PropertySignature) => boolean) => {
    const byType = (p: SchemaAST.PropertySignature, q: SchemaAST.PropertySignature) => SchemaAST.toEncoded(p.type) === q.type
    try {
      const encode = (src.encoding?.[src.encoding.length - 1]?.transformation as { readonly encode?: { readonly transform?: unknown } } | undefined)?.encode?.transform
      if (typeof encode !== "function") return byType
      const names = Object.fromEntries(src.propertySignatures.map((p) => [p.name, p.name]))
      const moved = encode(names) as Record<PropertyKey, unknown>
      if (moved === null || typeof moved !== "object") return byType
      const to = new Map<PropertyKey, PropertyKey>()
      for (const k of Reflect.ownKeys(moved)) to.set(moved[k] as PropertyKey, k)
      if (src.propertySignatures.some((p) => !to.has(p.name))) return byType
      return (p, q) => to.get(p.name) === q.name && byType(p, q)
    } catch { return byType }
  }
  const objects = (src: SchemaAST.Objects, enc: SchemaAST.Objects, same: (p: SchemaAST.PropertySignature, q: SchemaAST.PropertySignature) => boolean): SchemaAST.Objects => {
    // (each encoded key read with its own field: the one at its place if it matches, else the first match not yet
    // taken; matched by type alone, every JSON string, one AST in Effect's encoded sides, read the first field's
    // content, so a model was shown, and checked against, the wrong content: adversarial pass 127)
    const taken = new Set<SchemaAST.PropertySignature>()
    const ps = enc.propertySignatures.map((q, k) => {
      const here = src.propertySignatures[k]
      const p = here !== undefined && !taken.has(here) && same(here, q) ? here : src.propertySignatures.find((x) => !taken.has(x) && same(x, q))
      if (p) taken.add(p)
      const t = p ? walk(p.type, q.type) : q.type
      return t === q.type ? q : new SchemaAST.PropertySignature(q.name, t)
    })
    const is = enc.indexSignatures.map((q, k) => { const p = src.indexSignatures[k]; const t = p ? walk(p.type, q.type) : q.type; return t === q.type ? q : new SchemaAST.IndexSignature(q.parameter, t) })
    return ps.some((p, k) => p !== enc.propertySignatures[k]) || is.some((x, k) => x !== enc.indexSignatures[k])
      ? new SchemaAST.Objects(ps, is, enc.annotations, enc.checks, undefined, enc.context, enc.encodingChecks) : enc
  }
  // (the renamed keys by the renaming, `renamed`)
  return objects(source, end, renamed(source))
}
const codecs = new WeakMap<Schema.Top, Schema.Codec<unknown, unknown>>()
/** A Schema as this module rewrites it before Effect's JSON codec (`rewrite`, in the current mode). */
// (void at the top, or a suspension of it, stays: below it, what needs rewriting is)
const baseOf = (s: Schema.Top): Schema.Top => {
  const top = (a: Ast): Ast => a.encoding === undefined && a._tag === "Void" ? a
    : a.encoding === undefined && a._tag === "Suspend" ? (() => { const m = shaping; return new SchemaAST.Suspend(() => inMode(m, () => top(a.thunk())), a.annotations, undefined, undefined, a.context) })() : rewrite(a)
  // (a shape, rewritten whenever a struct with renamed keys is in it too: `withContents`)
  return (!plainTop(s.ast) && (needs(s.ast) || shaping) ? Schema.make(top(s.ast) as never) : s) as Schema.Top
}
/** Each Schema's JSON shape (`jsonSide`). */
const shapes = new WeakMap<Schema.Top, Schema.Top>()
/** A Schema's JSON codec as this module encodes it, without the round-trip check (`toJson` checks on its own). */
const rawCodec = (s: Schema.Top): Schema.Codec<unknown, unknown> => {
  let c = codecs.get(s)
  if (!c) {
    const base = baseOf(s)
    // (its output plain JSON: Effect's encoding hands back an object it had nothing to change in as itself, a
    // `Schema.Class` with no fields as its instance, which is no JSON value; adversarial pass 99)
    c = (Schema.toCodecJson(base as never) as unknown as Schema.Codec<unknown, unknown>).pipe(Schema.middlewareEncoding((e) => Effect.map(e, Option.map(plainJson)))) as unknown as Schema.Codec<unknown, unknown>
    codecs.set(s, c)
  }
  return c
}
/** A JSON value with every object in it plain: one with another prototype (a class's instance) copied by its own
 *  enumerable keys. The value itself when nothing needs copying. (A plain object of another realm is one.) */
const plainJson = (j: unknown): unknown => {
  if (j === null || typeof j !== "object") return j
  if (Array.isArray(j)) {
    let out: Array<unknown> | undefined
    for (let i = 0; i < j.length; i++) { const x = plainJson(j[i]); if (x !== j[i]) { out ??= j.slice(); out[i] = x } }
    return out ?? j
  }
  const p = Object.getPrototypeOf(j)
  const plain = p === null || p === Object.prototype || Object.getPrototypeOf(p) === null
  let out: Record<string, unknown> | undefined = plain ? undefined : {}
  for (const k of Object.keys(j)) {
    const v = (j as Record<string, unknown>)[k], x = plainJson(v)
    if (out === undefined && x !== v) out = { ...(j as Record<string, unknown>) }
    // (defined, not assigned: a key `__proto__` stays a key)
    if (out !== undefined) Object.defineProperty(out, k, { value: x, enumerable: true, writable: true, configurable: true })
  }
  return out ?? j
}
/** Void at the top (or a suspension of it): a function typed to return void may return anything, which is dropped. */
const plainTop = (a: Ast): boolean => a.encoding === undefined && (a._tag === "Void" || (a._tag === "Suspend" && force(a) !== undefined && plainTop(force(a)!)))

// ---------------------------------------------------------------- the round trip, checked

/**
 * Whether a Schema's JSON is trivially exact, so the round trip is not checked: no union, no declaration (a `Date`,
 * an `Option`, a class) and no encoding of its own anywhere in it (through structs, records, arrays, suspensions),
 * so its JSON is its values' own keys and leaves. Decided once per Schema.
 */
const trivialMemo = new WeakMap<Schema.Top, boolean>()
const triviallyExact = (s: Schema.Top): boolean => {
  let out = trivialMemo.get(s)
  if (out === undefined) {
    const seen = new Set<Ast>()
    const go = (a: Ast): boolean => {
      if (seen.has(a)) return true
      seen.add(a)
      if (a.encoding !== undefined) return false
      switch (a._tag) {
        case "Union": case "Declaration": return false
        case "Objects": return a.propertySignatures.every((p) => go(p.type)) && a.indexSignatures.every((i) => go(i.parameter) && go(i.type))
        case "Arrays": return [...a.elements, ...a.rest].every(go)
        case "Suspend": { const i = force(a); return i !== undefined && go(i) }
        default: return true
      }
    }
    out = plainTop(s.ast) || go(s.ast)
    trivialMemo.set(s, out)
  }
  return out
}
/** A value as a message names its kind. */
const kindName = (v: unknown): string => {
  if (v === null) return "null"
  if (typeof v !== "object") return v === undefined ? "undefined" : `a ${typeof v} (${typeof v === "string" ? JSON.stringify(v).slice(0, 40) : String(v)})`
  if (Array.isArray(v)) return `an array of ${v.length}`
  const p = Object.getPrototypeOf(v)
  if (p === null || p === Object.prototype) return `a plain object with keys ${JSON.stringify(Object.keys(v)).slice(0, 80)}`
  const tag = (v as { readonly _tag?: unknown })._tag
  // (an Effect value by its `_id`, an `Option`'s, a `Duration`'s, as its `toJSON` names it)
  let id: unknown
  try { id = ((v as { readonly toJSON?: () => unknown }).toJSON?.() as { readonly _id?: unknown } | undefined)?._id } catch { id = undefined }
  const ctor = (p as { readonly constructor?: { readonly name?: unknown } }).constructor?.name
  const name = typeof id === "string" ? id : typeof ctor === "string" && ctor !== "" && ctor !== "Object" ? ctor : Object.prototype.toString.call(v).slice(8, -1)
  return `${/^[AEIOU]/.test(name) ? "an" : "a"} ${name}${typeof tag === "string" ? ` (${tag})` : ""}`
}
const tagOf = (v: object): string => Object.prototype.toString.call(v)
/** The definite keys of an object: its own enumerable string keys whose value is not undefined (an undefined key and
 *  an absent one are one in JSON, the guide's limit). */
const definiteKeys = (v: object): ReadonlyArray<string> => Object.keys(v).filter((k) => (v as Record<string, unknown>)[k] !== undefined)
/**
 * Where a value read back from its JSON differs from the value written, if it does: objects of the same prototype
 * (or a plain object read back for one a struct takes as an object, `takenAsObject`), by own keys; arrays by
 * elements; a `Date` by its time, a `Map` and a `Set` by their entries in order, bytes by bytes; Effect's `Equal`
 * where implemented (else its keys); -0 the same as 0 and NaN as NaN (JSON's limits, the guide's).
 */
const differs = (a: unknown, b: unknown, path: string, seen: WeakMap<object, unknown>): { readonly path: string; readonly a: unknown; readonly b: unknown } | undefined => {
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
/** What a value that cannot cross JSON exactly under its Schema dies with (never written garbled). */
export class JsonRoundTripError extends Error {
  readonly _tag = "JsonRoundTripError"
  constructor(message: string) { super(message); this.name = "JsonRoundTripError" }
}
const schemaName = (s: Schema.Top): string => {
  const id = (s.ast.annotations as { readonly identifier?: unknown } | undefined)?.identifier
  return typeof id === "string" ? id : `a ${s.ast._tag} Schema`
}
/** Whether a Schema's type takes a value with no key it does not declare (Effect's `onExcessProperty: "error"`). */
const strictlyOf = (s: Schema.Top, v: unknown): boolean => {
  try { return Exit.isSuccess(Schema.decodeUnknownExit(Schema.toType(s) as never)(v, { onExcessProperty: "error" })) } catch { return true }
}
/** The defect for a value whose JSON, read back, is not the value (or does not read back), if it is not. */
const roundTripFailure = (s: Schema.Top, v: unknown, json: unknown): JsonRoundTripError | undefined => {
  let back: unknown
  try { back = Schema.decodeUnknownSync(rawCodec(s))(json) } catch (e) {
    return new JsonRoundTripError(`this value cannot cross JSON exactly under its Schema (${schemaName(s)}): ${kindName(v)} was written as ${JSON.stringify(json)?.slice(0, 200)}, which does not read back: ${String(e).slice(0, 300)}`)
  }
  const d = differs(v, back, "", new WeakMap())
  // (a value with keys its Schema declares nowhere, which Effect's structs drop, as they do everywhere, reads back
  // without them: that is its Schema's reading, not a garbled one)
  return d === undefined || !strictlyOf(s, v) ? undefined
    : new JsonRoundTripError(`this value cannot cross JSON exactly under its Schema (${schemaName(s)}): at ${d.path === "" ? "its top" : `the value${d.path}`}, ${kindName(d.a)} would arrive as ${kindName(d.b)}`)
}
const checkedCodecs = new WeakMap<Schema.Top, Schema.Codec<unknown, unknown>>()
/**
 * A Schema's JSON codec, as values cross the wire and the store (a tool's parameters and results too). Encoding
 * checks the round trip, as `toJson` does: a value whose JSON would read back as another value fails to encode
 * (`JsonRoundTripError`'s message), never written garbled. (Its JSON side, and its JSON Schema, are the codec's own.)
 */
export const jsonCodec = (s: Schema.Top): Schema.Codec<unknown, unknown> => {
  if (triviallyExact(s)) return rawCodec(s)
  let c = checkedCodecs.get(s)
  if (!c) {
    const raw = rawCodec(s)
    // (to `Unknown`, which passes the decoded value through: a union's type side parsed again would rebuild it)
    c = raw.pipe(Schema.decodeTo(Schema.Unknown, SchemaTransformation.transformEffect({
      decode: (t: unknown) => Effect.succeed(t),
      encode: (t: unknown) => {
        let failure: JsonRoundTripError | undefined
        try { failure = roundTripFailure(s, t, Schema.encodeSync(raw)(t)) } catch { failure = undefined }   // (one that does not encode fails as before)
        return failure ? Effect.fail(new SchemaIssue.InvalidValue({ message: failure.message } as never, t)) : Effect.succeed(t)
      }
    }) as never)) as unknown as Schema.Codec<unknown, unknown>
    checkedCodecs.set(s, c)
  }
  return c
}
/** A value as JSON, through its Schema: dies (`JsonRoundTripError`) if its JSON would read back as another value. */
export const toJson = (s: Schema.Top, v: unknown): unknown => {
  const json = Schema.encodeSync(rawCodec(s))(v)
  if (!triviallyExact(s)) { const failure = roundTripFailure(s, v, json); if (failure) throw failure }
  return json
}
/** A Schema as this module rewrites it before Effect's JSON codec, its shape only: its encodings lead to its JSON as
 *  written here (`{"$undefined":true}` where an undefined is so written; no exact forms, which only order how a
 *  union's members decode), and Effect's codec writes the rest (a Date
 *  as its text), so its representation (which follows each part's encodings, a JSON string's content kept; a
 *  declaration kept, with its checks) describes the JSON a model is shown and checked against. */
export const jsonSide = (s: Schema.Top): Schema.Top => {
  let out = shapes.get(s)
  if (!out) { out = inMode(true, () => baseOf(s)); shapes.set(s, out) }
  return out
}
/** A value from JSON, through its Schema. */
export const fromJson = (s: Schema.Top, v: unknown): unknown => Schema.decodeUnknownSync(rawCodec(s))(v)
/** One reason a JSON value does not decode, in Standard Schema's shape (`{ message, path }`). */
export interface JsonIssue { readonly message: string; readonly path: ReadonlyArray<PropertyKey> }
/**
 * Why a JSON value does not decode through its Schema: every issue (Effect's `errors: "all"`), each with its path
 * and a message naming what was expected and what came (`Expected number, got "x"`); `undefined` if it decodes.
 * What every Shem HTTP server sends as `issues` beside a 400's `error` (the same in each router: Http.handler,
 * Cloudflare's and Golem's). A number is expected as `number` (its JSON codec's spelling of non-finite numbers as
 * strings is not named), and a declaration (a `Date`) by its JSON side.
 */
export const issuesOf = (s: Schema.Top, v: unknown): ReadonlyArray<JsonIssue> | undefined => {
  const exit = Schema.decodeUnknownExit(rawCodec(s))(v, { errors: "all" })
  if (Exit.isSuccess(exit)) return undefined
  const error = exit.cause.reasons.find((r) => r._tag === "Fail")?.error as { readonly issue?: SchemaIssue.Issue } | undefined
  if (error?.issue === undefined) return [{ message: "does not decode", path: [] }]
  const out: Array<JsonIssue> = []
  const shown = (x: unknown): string => { try { return JSON.stringify(x) ?? String(x) } catch { return String(x) } }
  // (what came, read from the value at the issue's path: Effect's issues do not keep it)
  const got = (path: ReadonlyArray<PropertyKey>) => {
    let at: unknown = v
    for (const k of path) {
      if (at === null || typeof at !== "object" || !Object.hasOwn(at, k)) return ""
      at = (at as Record<PropertyKey, unknown>)[k]
    }
    return `, got ${shown(at).slice(0, 80)}`
  }
  const walk = (i: SchemaIssue.Issue, path: ReadonlyArray<PropertyKey>): void => {
    switch (i._tag) {
      case "Pointer": return walk(i.issue, [...path, ...i.path])
      case "Composite": for (const x of i.issues) walk(x, path); return
      case "Encoding":
        // (a keyword whose JSON side is a union, a number: expected as the keyword)
        if (i.issue._tag === "AnyOf" && keyword(i.ast) !== undefined) { out.push({ message: `Expected ${keyword(i.ast)}${got(path)}`, path }); return }
        return walk(i.issue, path)
      case "AnyOf":
        // (one member's own issue, unless a keyword is among the members: a number's JSON, a number or its
        // non-finite spellings, fails as a number)
        if (i.issues.length === 1 && !hasKeyword(i.ast)) return walk(i.issues[0]!, path)
        out.push({ message: `Expected ${described(i.ast)}${got(path)}`, path }); return
      case "InvalidType": out.push({ message: `Expected ${described(i.ast)}${got(path)}`, path }); return
      case "Filter": out.push({ message: SchemaIssue.defaultCheckHook(i) ?? "Invalid value", path }); return
      default: out.push({ message: SchemaIssue.defaultLeafHook(i as SchemaIssue.Leaf), path })
    }
  }
  walk(error.issue, [])
  return out.length > 0 ? out : [{ message: "does not decode", path: [] }]
}
/** Why an actor's key does not decode through its constructor's Schema (`arg:<JSON>`, `arg:` for none), as `issuesOf`
 *  gives it; `undefined` for a key of another form (`create:...`), which no Schema decodes. */
export const keyIssuesOf = (constructor: Schema.Top, key: string): ReadonlyArray<JsonIssue> | undefined => {
  if (!key.startsWith("arg:")) return undefined
  const text = key.slice(4)
  let j: unknown
  try { j = text === "" ? null : JSON.parse(text) } catch { return [{ message: `Expected JSON after arg:, got ${JSON.stringify(text.slice(0, 80))}`, path: [] }] }
  return issuesOf(constructor, j)
}
const hasKeyword = (a: Ast): boolean => keyword(a) !== undefined || (a._tag === "Union" && (a as SchemaAST.Union).types.some(hasKeyword))
const keyword = (a: Ast): string | undefined =>
  a._tag === "Number" ? "number" : a._tag === "String" ? "string" : a._tag === "Boolean" ? "boolean" : a._tag === "BigInt" ? "bigint" : undefined
/** A type as an issue names it: keywords, literals as JSON, unions member by member. */
const described = (a: Ast, depth = 0): string => {
  const k = keyword(a)
  if (k !== undefined) return k
  switch (a._tag) {
    case "Null": return "null"
    case "Literal": return JSON.stringify((a as SchemaAST.Literal).literal) ?? String((a as SchemaAST.Literal).literal)
    case "Objects": return "an object"
    case "Arrays": return "an array"
    case "Union": {
      const ts = (a as SchemaAST.Union).types
      // (a number's JSON: the number, or its non-finite spellings, named as a number)
      const nonFinite = (t: Ast): boolean => t._tag === "Literal" ? ["Infinity", "-Infinity", "NaN"].includes(String((t as SchemaAST.Literal).literal))
        : t._tag === "Union" && (t as SchemaAST.Union).types.every(nonFinite)
      const plain = ts.some((t) => t._tag === "Number") ? ts.filter((t) => !nonFinite(t)) : ts
      return depth > 4 ? "a value" : [...new Set(plain.map((t) => described(t, depth + 1)))].join(" | ")
    }
    default: return "a value of another shape"
  }
}
/** A value from JSON, through its Schema, that may hold no key the Schema does not declare (Effect's
 *  `onExcessProperty: "error"`): a state another revision of the code wrote is read so, so none of it is dropped
 *  unseen (ticket 13). */
export const fromJsonStrict = (s: Schema.Top, v: unknown): unknown => Schema.decodeUnknownSync(rawCodec(s))(v, { onExcessProperty: "error" })
/** A fingerprint of a Schema (its JSON Schema document, hashed; `?` and its AST's tag where it has none). */
const prints = new WeakMap<Schema.Top, string>()
export const schemaPrint = (s: Schema.Top): string => {
  let p = prints.get(s)
  if (p === undefined) {
    let text: string
    try { text = JSON.stringify(Schema.toJsonSchemaDocument(s as never)) } catch { text = `?${s.ast._tag}` }
    p = hash(text)
    prints.set(s, p)
  }
  return p
}
/** FNV-1a over 32 bits, twice with different seeds, in hex: no platform's crypto is needed (this runs on Golem and
 *  workerd too). */
export const hash = (text: string): string => {
  let h1 = 0x811c9dc5, h2 = 0xcbf29ce4
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ c ^ (h1 >>> 7), 0x01000193) >>> 0
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0")
}

/** Whether an AST is the JSON string `Schema.fromJsonString` encodes to. */
const isJsonString = (a: Ast): boolean => a._tag === "String" && (a.annotations as { readonly expected?: unknown } | undefined)?.expected === "a string that will be decoded as JSON"
/** A declaration without an encoding of its own, taking no plain JSON value (not `Schema.Json`), or a part with no
 *  JSON (a bigint, a bigint literal, a symbol, undefined or void, not as an optional key's), anywhere in an AST as its
 *  JSON is written: through unions, structs, arrays, suspensions, and along encodings to their ends. */
// (`own`: the AST is the JSON string's target itself, its own encoding the JSON string's: read without it)
const declarationIn = (a: Ast, seen: Set<Ast> = new Set(), own = false): Ast | undefined => {
  if (seen.has(a) && !own) return undefined
  seen.add(a)
  if (a.encoding !== undefined && !own) return a.encoding.every((l) => !isJsonString(l.to)) ? declarationIn(encodedEnd(a), seen) : undefined
  switch (a._tag) {
    case "Declaration": return a.encoding !== undefined && !own ? declarationIn(encodedEnd(a), seen) : [null, "", 0, {}, []].some((v) => accepts(a, v)) ? undefined : a
    case "Union": for (const t of a.types) { const d = declarationIn(t, seen); if (d) return d } return undefined
    // (an optional key's undefined is left out by `JSON.stringify`, as Effect's own encoding has it: its type read without it)
    case "Objects": for (const t of [...a.propertySignatures.map((p) => SchemaAST.isOptional(p.type) ? withoutNothing(p.type) : p.type), ...a.indexSignatures.map((i) => i.type)]) { const d = declarationIn(t, seen); if (d) return d } return undefined
    case "Arrays": for (const t of [...a.elements, ...a.rest]) { const d = declarationIn(t, seen); if (d) return d } return undefined
    case "Suspend": { const i = force(a); return i === undefined ? undefined : declarationIn(i, seen) }
    // (a part with no JSON at all, which `JSON.stringify` refuses or drops: a bigint, a symbol, undefined; every value
    // of it died at encode, adversarial pass 100)
    case "BigInt": case "Symbol": case "UniqueSymbol": case "Undefined": case "Void": return a
    case "Literal": return typeof a.literal === "bigint" ? a : undefined
    default: return undefined
  }
}
/** Whether a member, encoded, could be `UNDEFINED_JSON` itself (a struct without that key cannot: it encodes its own keys). */
const couldEncodeAsTag = (a: Ast): boolean => {
  if (!accepts(a, UNDEFINED_JSON)) return false
  if (a.encoding === undefined && a._tag === "Objects" && a.indexSignatures.length === 0 && !a.propertySignatures.some((p) => p.name === "$undefined")) return false
  return true
}
/** A member as a message names it: its identifier (a class's), or its kind. */
const nameOf = (a: Ast): string => {
  const id = (a.annotations as { readonly identifier?: unknown } | undefined)?.identifier
  return typeof id === "string" ? id : a._tag === "Objects" ? (a.indexSignatures.length > 0 ? "a record" : "a struct") : `a ${a._tag}`
}
/**
 * Refuse a Schema whose values cannot cross JSON exactly: one with a union whose values include `null`,
 * `undefined` and a value encoded as `{"$undefined": true}` (an unknown, a record, `Schema.Json`), which would
 * read back as `undefined`. Throws, naming where.
 */
export const checkJson = (where: string, s: Schema.Top): void => {
  const seen = new Set<Ast>()
  const go = (a: Ast): void => {
    if (seen.has(a)) return
    seen.add(a)
    // (an encoded AST by its encoding's end, which its JSON is, as `rewrite` carries it)
    if (a.encoding !== undefined) {
      // (a part carried as a JSON string, `Schema.fromJsonString`, is written by `JSON.stringify` of its own encoding,
      // not by this module: a declaration in it, a `Date` or `Option`, is written as the instance's own JSON, which
      // never reads back as one; adversarial pass 99)
      a.encoding.forEach((l, i) => {
        if (!isJsonString(l.to)) return
        const d = i === 0 ? declarationIn(a, new Set(), true) : declarationIn(a.encoding![i - 1]!.to)
        if (d) throw new Error(`${where}: its Schema carries ${typeof (d.annotations as { readonly expected?: unknown } | undefined)?.expected === "string" ? `a ${String((d.annotations as { readonly expected?: unknown }).expected)}` : nameOf(d)} inside a JSON string (Schema.fromJsonString), which writes it as the instance's own JSON, never read back as one (or, a bigint, a symbol or undefined, has no JSON at all); give that part a JSON encoding (DateFromString, say), or carry the part itself rather than as a JSON string`)
      })
      if (a._tag === "Declaration") a.typeParameters.forEach(go)
      return go(encodedEnd(a))
    }
    switch (a._tag) {
      case "Union": {
        // object members that may take one JSON object whole, one decoding otherwise than as that object (a class,
        // a struct with renamed keys): a value of the later can arrive as the earlier, exact or not
        // (or a declaration inside one, a class or a Date one level down, which the other's exact form would read as
        // plain JSON: `Union([Struct({ kids: Array(Struct({ k? })) }), Struct({ kids: Array(Class) })])` read an
        // instance back as a plain object; adversarial pass 98)
        const os = objectMembers(a)
        // (a declaration whose values are plain JSON, `Schema.Json` or an imported open object's rest, decodes from its
        // JSON as that JSON: it takes null, "", 0, {} or [], as `declarationIn` reads it; adversarial pass 102)
        const otherwise = (m: Ast): boolean => m.encoding !== undefined || hasDeep(objectEnd(m)!, (x) => x._tag === "Declaration" && ![null, "", 0, {}, []].some((v) => accepts(x, v)))
        for (const [i, x] of os.entries()) for (const y of os.slice(i + 1)) {
          const ex = objectEnd(x.member)!, ey = objectEnd(y.member)!
          if ((otherwise(x.member) || otherwise(y.member)) && !objectsDisjoint(ex, ey) && mayCoincide(ex, ey))
            throw new Error(`${where}: its Schema has a union whose members ${nameOf(x.member)} and ${nameOf(y.member)} may have the same JSON object, and ${otherwise(x.member) ? nameOf(x.member) : nameOf(y.member)} decodes from it otherwise than as that object (a class, or a declaration inside it, say), so a value of one could arrive as the other; give them a literal key that tells them apart (a _tag), or a key one requires that the other does not take`)
        }
        // an object member that takes a declaration's JSON object whole (a record of strings and numbers, a
        // Duration's `{"_tag":"Infinity"}`): either way round, a value of one arrives as the other (adversarial pass 97)
        const decls = leaves(a).filter((l) => l._tag === "Declaration" && l.encoding === undefined && objectJson(l))
        for (const d of decls) for (const o of os) {
          const end = objectEnd(o.member)!
          const taken = jsonForms(d).find((f) => f.takenBy(end))
          if (taken)
            throw new Error(`${where}: its Schema has a union whose members ${nameOf(o.member)} and ${nameOf(d)} may have the same JSON object (${JSON.stringify(taken.sample)}), so a value of one could arrive as the other; narrow ${nameOf(o.member)}'s keys or values, or wrap one in a struct with a literal key`)
        }
        if (ambiguous(a)) {
          const clash = a.types.find((t) => !hasAtLevel(t, isNothing) && couldEncodeAsTag(t))
          if (clash) throw new Error(`${where}: its Schema accepts null, undefined and values whose JSON may be {"$undefined":true} (its ${clash._tag} member), so undefined cannot cross JSON distinctly from them; narrow that member, or leave out undefined or null`)
        }
        return a.types.forEach(go)
      }
      // (an optional key's undefined is the key left out: only its other values are checked)
      case "Objects": a.propertySignatures.forEach((p) => go(omits(p.type) ? withoutNothing(p.type) : p.type)); a.indexSignatures.forEach((i) => go(i.type)); return
      case "Arrays": [...a.elements, ...a.rest].forEach(go); return
      case "Declaration": a.typeParameters.forEach(go); return
      case "Suspend": { const i = force(a); if (i !== undefined) go(i); return }
    }
  }
  go(s.ast)
}
