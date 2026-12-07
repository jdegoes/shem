/**
 * Schemas as JSON values (Effect's `SchemaRepresentation`), so a Schema can
 * travel in a message, such as a prompt's result Schema or a tool's
 * parameters, and be rebuilt on the other side.
 */
import { Schema, SchemaRepresentation } from "effect"
import { CONTENT, jsonSide } from "./json.js"

/** Every reviver Effect ships (its built-in checks and declarations: `Int`,
 *  `NonEmptyString`, `DateTimeUtc`, ...), so rebuilt Schemas keep them. */
const builtinRevivers: ReadonlyArray<SchemaRepresentation.AnyReviver> =
  Object.entries(SchemaRepresentation)
    .filter(([name, value]) => name.endsWith("Reviver") && typeof value === "object" && value !== null && "id" in value)
    .map(([, value]) => value as SchemaRepresentation.AnyReviver)

/** The representation of a Schema, as JSON. */
export const representation = (schema: Schema.Top): Schema.Json =>
  SchemaRepresentation.toJson(SchemaRepresentation.toRepresentation(schema.ast))
/**
 * The representation of a Schema's JSON as Shem writes it (`jsonSide`: `{"$undefined":true}` where an undefined is
 * so written, a Date as its text, exact forms), the one form a model is shown and its JSON is checked against
 * (a result Schema's, a tool's parameters'; adversarial pass 100). Checks of Shem's own that are no JSON's (an exact
 * form's "a plain object", or "no key it does not declare") have no representation: they are left out, and an index
 * signature of never selected by one (the keys an exact form refuses) with them.
 */
export const jsonRepresentation = (schema: Schema.Top): Schema.Json => {
  const unrepresented = (c: unknown): boolean => {
    const x = c as { readonly _tag?: unknown; readonly representation?: unknown; readonly checks?: ReadonlyArray<unknown> }
    return x._tag === "Filter" ? x.representation === undefined : x._tag === "FilterGroup" ? x.representation === undefined && (x.checks ?? []).every(unrepresented) : false
  }
  const strip = (j: unknown): unknown => {
    if (Array.isArray(j)) return j.map(strip)
    if (j === null || typeof j !== "object") return j
    const o = j as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(o)) {
      if (k === "checks" && Array.isArray(v)) out[k] = v.filter((c) => !unrepresented(c)).map(strip)
      else if (k === "indexSignatures" && o._tag === "Objects" && Array.isArray(v))
        out[k] = v.filter((i) => !((i as { type?: { _tag?: unknown } }).type?._tag === "Never" && ((i as { parameter?: { checks?: ReadonlyArray<unknown> } }).parameter?.checks ?? []).some(unrepresented))).map(strip)
      else out[k] = strip(v)
    }
    // (an undefined this module does not write as `{"$undefined":true}` is written as null, or left out as an optional
    // key's: as null, so the rebuilt Schema's JSON is the same, never spelled otherwise by its own reading)
    return (out._tag === "Undefined" || out._tag === "Void") && !nested.has(o) ? { ...out, _tag: "Null" } : out
  }
  // (the top itself, void or undefined, stays: a result taking nothing)
  const nested = new Set<unknown>()
  const raw = SchemaRepresentation.toRepresentation(jsonSide(schema).ast) as unknown as { readonly representation: unknown }
  nested.add(raw.representation)
  const doc = SchemaRepresentation.toJson(strip(raw) as never) as unknown as { readonly representation: unknown; readonly references: Record<string, unknown> }
  // (a JSON string `jsonSide` marked with its content, the representation of the part it encodes: that part's
  // `content` moved in, its references added under names of their own)
  const references: Record<string, unknown> = { ...doc.references }
  let next = 0
  const contents = (j: unknown): unknown => {
    if (Array.isArray(j)) return j.map(contents)
    if (j === null || typeof j !== "object") return j
    const o = Object.fromEntries(Object.entries(j).map(([k, v]) => [k, k === "annotations" ? v : contents(v)])) as Record<string, unknown>
    const annotations = o.annotations as Record<string, unknown> | undefined
    const marked = annotations?.[CONTENT] as { readonly representation?: unknown; readonly references?: Record<string, unknown> } | undefined
    if (o._tag !== "String" || marked === undefined) return o
    const { [CONTENT]: _, ...rest } = annotations!
    const prefix = `shem.content${next++}.`
    const renamed = (x: unknown): unknown => Array.isArray(x) ? x.map(renamed)
      : x !== null && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === "$ref" && typeof v === "string" ? prefix + v : renamed(v)])) : x
    for (const [k, v] of Object.entries(marked.references ?? {})) references[prefix + k] = contents(renamed(v))
    // (the part's String, or a reference to it, as a class's encoded side is named)
    let at = marked.representation as { readonly _tag?: unknown; readonly $ref?: string; readonly content?: unknown } | undefined
    for (let hops = 0; at?._tag === "Reference" && typeof at.$ref === "string" && hops < 16; hops++) at = marked.references?.[at.$ref] as typeof at
    const content = at?.content
    const { annotations: _a, ...node } = o
    return { ...node, ...(Object.keys(rest).length === 0 ? {} : { annotations: rest }), ...(content === undefined ? {} : { content: contents(renamed(content)) }) }
  }
  const representation = contents(doc.representation)
  return { representation, references: Object.fromEntries(Object.entries(references).map(([k, v]) => [k, contents(v)])) } as unknown as Schema.Json
}
/** A JSON string's content, rebuilt as `Schema.fromJsonString` of it (Effect's own rebuild reads such a String as
 *  any string: a result's JSON string part was then never checked; adversarial pass 100). */
const JSON_STRING = "shem/fromJsonString"
const jsonStringReviver = SchemaRepresentation.makeReviverDeclaration(JSON_STRING, Schema.Null,
  ({ typeParameters }) => Schema.fromJsonString(typeParameters[0] as never) as never) as unknown as SchemaRepresentation.AnyReviver
/** A representation's String nodes whose content is JSON (`Schema.fromJsonString`'s), as declarations of that
 *  reviver, their content schema its type parameter (so references inside it still resolve). */
const withJsonStrings = (j: unknown): unknown => {
  if (Array.isArray(j)) return j.map(withJsonStrings)
  if (j === null || typeof j !== "object") return j
  const o = j as Record<string, unknown>
  const content = o.content as { readonly mediaType?: unknown; readonly schema?: unknown } | undefined
  // (a String with checks of its own, on the JSON text, is left as it is: a declaration's checks would read the value)
  if (o._tag === "String" && content !== undefined && content.mediaType === "application/json" && content.schema !== undefined
    && (!Array.isArray(o.checks) || o.checks.length === 0)) {
    return { _tag: "Declaration", ...(o.annotations === undefined ? {} : { annotations: o.annotations }), typeParameters: [withJsonStrings(content.schema)], checks: [], representation: { id: JSON_STRING, payload: null } }
  }
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, withJsonStrings(v)]))
}
/** The Schema a representation describes, with Effect's built-in checks, and a JSON string's content checked. */
export const fromRepresentation = (json: Schema.Json): Schema.Top =>
  SchemaRepresentation.fromRepresentation(SchemaRepresentation.fromJson(withJsonStrings(json) as Schema.Json), { revivers: [...builtinRevivers, jsonStringReviver] })
