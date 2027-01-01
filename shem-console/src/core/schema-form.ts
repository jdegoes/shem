/**
 * A method's argument as a form (ticket 461): the JSON Schema Shem serves for it (`GET /<actor>?methods`, ticket 459,
 * the JSON side of the method's Schema, 2020-12, its definitions under `$defs`) read as one form model, which both
 * hosts draw, and the value the form's inputs give, checked against the same JSON Schema before it is sent.
 *
 * One field per JSON Schema kind the served schemas use:
 *
 * - `Text` (`type: "string"`), `Number` (`"number"`, or `"integer"`), `Bool` (`"boolean"`) and `Null` (`"null"`);
 * - `Choice` (`enum`) and `Fixed` (`const`, or an `enum` of one value, which takes no input);
 * - `Group` (`type: "object"`): its `properties`, each `required` or optional;
 * - `List` (`type: "array"`): its `items`, as many as the form says;
 * - `Either` (`anyOf`, `oneOf`, or a `type` naming several): one option, picked;
 * - `Any`: anything else (`{}`, a `$ref` past the depth bound), typed as JSON.
 *
 * The inputs are flat, a text per key, so a host keeps them as one record and a read again keeps what was typed: a
 * leaf's key is its path (`""` the argument itself, `.by` a field, `[0]` an element), and three marks hold the rest:
 * `#on` an optional field given ("1") or left out, `#n` a list's length, `#o` the option an `Either` picked.
 *
 * The laws (test/unit/schema-form.test.ts): every value the schema accepts has the inputs that give it back
 * (`inputsOf`, then `valueOf`), and `validate` accepts every value `valueOf` gives for a schema whose leaves the
 * form checks; a value the schema refuses is named, with its path, by `validate`.
 */
import { copy } from "./copy.ts"

type Json = null | boolean | number | string | ReadonlyArray<Json> | { readonly [k: string]: Json }
type Js = { readonly [k: string]: unknown }

/** One field of the form, from a JSON Schema. */
export type Field =
  | { readonly kind: "Text" }
  | { readonly kind: "Number"; readonly integer: boolean; readonly nonFinite?: ReadonlyArray<string> }
  | { readonly kind: "Bool" }
  | { readonly kind: "Null" }
  | { readonly kind: "Choice"; readonly values: ReadonlyArray<Json> }
  | { readonly kind: "Fixed"; readonly value: Json }
  | { readonly kind: "Group"; readonly fields: ReadonlyArray<{ readonly name: string; readonly required: boolean; readonly field: Field }> }
  | { readonly kind: "List"; readonly item: Field }
  | { readonly kind: "Either"; readonly options: ReadonlyArray<Field> }
  | { readonly kind: "Any" }

/** The form's inputs: a text per key (see the module's comment). */
export type Inputs = Readonly<Record<string, string>>

/** How deep `$ref`s are followed before a field is typed as JSON: a recursive definition stays finite. */
export const REF_DEPTH = 8

const isObject = (v: unknown): v is Js => v !== null && typeof v === "object" && !Array.isArray(v)
const resolve = (schema: unknown, root: unknown): unknown => {
  if (!isObject(schema) || typeof schema["$ref"] !== "string") return schema
  const m = /^#\/\$defs\/(.+)$/.exec(schema["$ref"])
  const defs = isObject(root) && isObject(root["$defs"]) ? root["$defs"] : {}
  return m === null ? {} : defs[decodeURIComponent(m[1]!).replace(/~1/g, "/").replace(/~0/g, "~")] ?? {}
}

const NON_FINITE: ReadonlyArray<string> = ["Infinity", "-Infinity", "NaN"]
/** The words a union of a number and the non-finite numbers' names takes beside numbers, as Effect writes its
 *  `Number`; `undefined` for any other union. */
const nonFiniteOf = (union: ReadonlyArray<unknown>): ReadonlyArray<string> | undefined => {
  if (union.length !== 2) return undefined
  const [a, b] = union
  if (!isObject(a) || !isObject(b) || a["type"] !== "number" || Object.keys(a).length !== 1 || b["type"] !== "string" || !Array.isArray(b["enum"])) return undefined
  const words = b["enum"] as ReadonlyArray<unknown>
  return words.length > 0 && words.every((w) => typeof w === "string" && NON_FINITE.includes(w)) ? words as ReadonlyArray<string> : undefined
}

/** The form of a JSON Schema, `root` holding its `$defs`. */
export const formOf = (schema: unknown, root: unknown = schema, depth = 0): Field => {
  if (depth > REF_DEPTH) return { kind: "Any" }
  const s = resolve(schema, root)
  const next = isObject(schema) && typeof schema["$ref"] === "string" ? depth + 1 : depth
  if (!isObject(s)) return { kind: "Any" }
  if ("const" in s) return { kind: "Fixed", value: s["const"] as Json }
  if (Array.isArray(s["enum"])) return s["enum"].length === 1 ? { kind: "Fixed", value: s["enum"][0] as Json } : { kind: "Choice", values: s["enum"] as ReadonlyArray<Json> }
  const union = Array.isArray(s["anyOf"]) ? s["anyOf"] : Array.isArray(s["oneOf"]) ? s["oneOf"] : undefined
  // (Effect's number, `anyOf [number, "Infinity" | "-Infinity" | "NaN"]`, is one number field, which takes those words)
  const words = union === undefined ? undefined : nonFiniteOf(union)
  if (words !== undefined) return { kind: "Number", integer: false, nonFinite: words }
  if (union !== undefined) return union.length === 1 ? formOf(union[0], root, next) : { kind: "Either", options: union.map((o) => formOf(o, root, next)) }
  if (Array.isArray(s["type"])) {
    const types = s["type"] as ReadonlyArray<unknown>
    return types.length === 1 ? formOf({ ...s, type: types[0] }, root, next) : { kind: "Either", options: types.map((t) => formOf({ ...s, type: t }, root, next)) }
  }
  switch (s["type"]) {
    case "string": return { kind: "Text" }
    case "number": return { kind: "Number", integer: false }
    case "integer": return { kind: "Number", integer: true }
    case "boolean": return { kind: "Bool" }
    case "null": return { kind: "Null" }
    case "array": return { kind: "List", item: s["items"] === undefined ? { kind: "Any" } : formOf(s["items"], root, next) }
    case "object": {
      const props = isObject(s["properties"]) ? s["properties"] : {}
      const required = Array.isArray(s["required"]) ? s["required"] as ReadonlyArray<string> : []
      return { kind: "Group", fields: Object.entries(props).map(([name, p]) => ({ name, required: required.includes(name), field: formOf(p, root, next) })) }
    }
    default: return { kind: "Any" }
  }
}

/** A child's key: a field's (`.by`, the name as JSON where it is not a plain word) or an element's (`[0]`). */
export const fieldKey = (path: string, name: string): string => `${path}.${/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name)}`
export const itemKey = (path: string, i: number): string => `${path}[${i}]`

/** An `Either`'s mark: `#o` at its path, and `#o1`, `#o2` … for one nested in an option at the same path. */
export const markOf = (path: string, nest: number): string => `${path}#o${nest === 0 ? "" : nest}`

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** The inputs that give `value` back in `field`'s form, at `path`; `undefined` when the form cannot hold it. */
export const inputsOf = (field: Field, value: unknown, path = "", nest = 0): Inputs | undefined => {
  switch (field.kind) {
    case "Text": return typeof value === "string" ? { [path]: value } : undefined
    case "Number":
      if (typeof value === "string" && (field.nonFinite ?? []).includes(value)) return { [path]: value }
      return typeof value === "number" && Number.isFinite(value) && (!field.integer || Number.isInteger(value)) ? { [path]: String(value) } : undefined
    case "Bool": return typeof value === "boolean" ? { [path]: String(value) } : undefined
    case "Null": return value === null ? {} : undefined
    case "Fixed": return same(value, field.value) ? {} : undefined
    case "Choice": {
      const i = field.values.findIndex((v) => same(v, value))
      return i < 0 ? undefined : { [path]: String(i) }
    }
    case "Group": {
      if (!isObject(value)) return undefined
      if (Object.keys(value).some((k) => !field.fields.some((f) => f.name === k))) return undefined
      let out: Record<string, string> = {}
      for (const f of field.fields) {
        const key = fieldKey(path, f.name)
        if (!(f.name in value)) {
          if (f.required) return undefined
          out[`${key}#on`] = "0"
          continue
        }
        const inner = inputsOf(f.field, value[f.name], key)
        if (inner === undefined) return undefined
        out = { ...out, ...inner, ...(f.required ? {} : { [`${key}#on`]: "1" }) }
      }
      return out
    }
    case "List": {
      if (!Array.isArray(value)) return undefined
      let out: Record<string, string> = { [`${path}#n`]: String(value.length) }
      for (const [i, v] of value.entries()) {
        const inner = inputsOf(field.item, v, itemKey(path, i))
        if (inner === undefined) return undefined
        out = { ...out, ...inner }
      }
      return out
    }
    case "Either": {
      for (const [i, o] of field.options.entries()) {
        const inner = inputsOf(o, value, path, nest + 1)
        if (inner !== undefined) return { ...inner, [markOf(path, nest)]: String(i) }
      }
      return undefined
    }
    case "Any": return value === undefined ? undefined : { [path]: JSON.stringify(value) }
  }
}

/** Where the form's inputs do not make a value: the path, and why. */
export interface FormProblem { readonly path: string; readonly message: string }
export type FormValue = { readonly ok: true; readonly value: Json } | { readonly ok: false; readonly problem: FormProblem }

const F = copy.invoke.form
const bad = (path: string, message: string): FormValue => ({ ok: false, problem: { path, message } })
const good = (value: Json): FormValue => ({ ok: true, value })

/** The value `inputs` give in `field`'s form, at `path`, or the first input that gives none. */
export const valueOf = (field: Field, inputs: Inputs, path = "", nest = 0): FormValue => {
  const text = inputs[path] ?? ""
  switch (field.kind) {
    case "Text": return good(text)
    case "Number": {
      if ((field.nonFinite ?? []).includes(text.trim())) return good(text.trim())
      const n = text.trim() === "" ? Number.NaN : Number(text)
      if (!Number.isFinite(n)) return bad(path, F.notNumber)
      return field.integer && !Number.isInteger(n) ? bad(path, F.notInteger) : good(n)
    }
    case "Bool": return text === "true" ? good(true) : text === "false" ? good(false) : bad(path, F.notBoolean)
    case "Null": return good(null)
    case "Fixed": return good(field.value)
    case "Choice": {
      const i = Number(text)
      return text !== "" && Number.isInteger(i) && i >= 0 && i < field.values.length ? good(field.values[i]!) : bad(path, F.pick)
    }
    case "Group": {
      const out: Record<string, Json> = {}
      for (const f of field.fields) {
        const key = fieldKey(path, f.name)
        if (!f.required && inputs[`${key}#on`] !== "1") continue
        const inner = valueOf(f.field, inputs, key)
        if (!inner.ok) return inner
        out[f.name] = inner.value
      }
      return good(out)
    }
    case "List": {
      const n = Number(inputs[`${path}#n`] ?? "0")
      if (!Number.isInteger(n) || n < 0) return bad(`${path}#n`, F.notCount)
      const out: Array<Json> = []
      for (let i = 0; i < n; i++) {
        const inner = valueOf(field.item, inputs, itemKey(path, i))
        if (!inner.ok) return inner
        out.push(inner.value)
      }
      return good(out)
    }
    case "Either": {
      const i = Number(inputs[markOf(path, nest)] ?? "0")
      const o = field.options[Number.isInteger(i) ? i : -1]
      return o === undefined ? bad(markOf(path, nest), F.pick) : valueOf(o, inputs, path, nest + 1)
    }
    case "Any": {
      try { return good(JSON.parse(text) as Json) } catch { return bad(path, F.notJson) }
    }
  }
}

/** What a JSON Schema refuses in `value`: each problem with its path; empty when it accepts it. The keywords the
 *  served schemas use: `$ref`, `type`, `enum`, `const`, `anyOf`, `oneOf`, `properties`, `required`,
 *  `additionalProperties: false`, `items`, `minimum` and `maximum`. */
export const validate = (schema: unknown, value: unknown, root: unknown = schema, path = "", depth = 0): ReadonlyArray<FormProblem> => {
  if (depth > REF_DEPTH * 4) return []
  const s = resolve(schema, root)
  if (s === false) return [{ path, message: F.refused }]
  if (!isObject(s)) return []
  const out: Array<FormProblem> = []
  const kindOf = (v: unknown) => v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "number" ? (Number.isInteger(v) ? "integer" : "number") : typeof v
  if ("const" in s && !same(s["const"], value)) out.push({ path, message: F.notConst(JSON.stringify(s["const"])) })
  if (Array.isArray(s["enum"]) && !s["enum"].some((e) => same(e, value))) out.push({ path, message: F.notOneOf(s["enum"].map((e) => JSON.stringify(e))) })
  if (s["type"] !== undefined) {
    const types = (Array.isArray(s["type"]) ? s["type"] : [s["type"]]) as ReadonlyArray<string>
    const k = kindOf(value)
    if (!types.some((t) => t === k || (t === "number" && k === "integer"))) out.push({ path, message: F.notType(types) })
  }
  if (typeof value === "number") {
    if (typeof s["minimum"] === "number" && value < s["minimum"]) out.push({ path, message: F.below(s["minimum"]) })
    if (typeof s["maximum"] === "number" && value > s["maximum"]) out.push({ path, message: F.above(s["maximum"]) })
  }
  if (Array.isArray(s["anyOf"]) && !s["anyOf"].some((o) => validate(o, value, root, path, depth + 1).length === 0)) out.push({ path, message: F.noOption })
  if (Array.isArray(s["oneOf"])) {
    const n = s["oneOf"].filter((o) => validate(o, value, root, path, depth + 1).length === 0).length
    if (n !== 1) out.push({ path, message: n === 0 ? F.noOption : F.manyOptions(n) })
  }
  if (isObject(value) && (s["type"] === "object" || s["properties"] !== undefined)) {
    const props = isObject(s["properties"]) ? s["properties"] : {}
    for (const r of (Array.isArray(s["required"]) ? s["required"] : []) as ReadonlyArray<string>)
      if (!(r in value)) out.push({ path: fieldKey(path, r), message: F.required })
    for (const [k, v] of Object.entries(value)) {
      if (k in props) out.push(...validate(props[k], v, root, fieldKey(path, k), depth + 1))
      else if (s["additionalProperties"] === false) out.push({ path: fieldKey(path, k), message: F.extra })
    }
  }
  if (Array.isArray(value) && s["items"] !== undefined)
    for (const [i, v] of value.entries()) out.push(...validate(s["items"], v, root, itemKey(path, i), depth + 1))
  return out
}

/** One row of the form as a host draws it: its key, its label and depth, what it takes, and its text. */
export interface FormRow {
  readonly key: string
  readonly label: string
  readonly depth: number
  /** `text` a typed value; `bool` `true` or `false`, its text the word; `choice` one of `options`, its text the
   *  option's index; `toggle` an optional field given ("1") or not; `count` a list's length; `option` an `Either`'s
   *  pick, its text the option's index; `fixed` a value that takes no input. */
  readonly takes: "text" | "bool" | "choice" | "toggle" | "count" | "option" | "fixed"
  readonly text: string
  readonly options: ReadonlyArray<string>
  readonly required: boolean
  /** What the field is, in the copy's words (`number`, `true or false`, …). */
  readonly hint: string
}

const hintOf = (f: Field): string =>
  f.kind === "Text" ? F.hints.text : f.kind === "Number" ? (f.integer ? F.hints.integer : F.hints.number) : f.kind === "Bool" ? F.hints.bool
    : f.kind === "Null" ? F.hints.none : f.kind === "Any" ? F.hints.json : f.kind === "Group" ? F.hints.group : f.kind === "List" ? F.hints.list
    : f.kind === "Either" ? F.hints.either : f.kind === "Choice" ? F.hints.choice : F.hints.fixed

/** The rows the form draws for `inputs`: an optional field left out shows its toggle alone, a list its elements as
 *  many as its count, an `Either` the option picked. */
export const formRows = (field: Field, inputs: Inputs, path = "", label: string = F.argument, depth = 0, required = true, nest = 0): ReadonlyArray<FormRow> => {
  const row = (takes: FormRow["takes"], text: string, options: ReadonlyArray<string> = [], key = path): FormRow =>
    ({ key, label, depth, takes, text, options, required, hint: hintOf(field) })
  switch (field.kind) {
    case "Text": case "Number": case "Any": return [row("text", inputs[path] ?? "")]
    case "Bool": return [row("bool", inputs[path] ?? "", BOOLS)]
    case "Null": return [row("fixed", "null")]
    case "Fixed": return [row("fixed", JSON.stringify(field.value))]
    case "Choice": return [row("choice", inputs[path] ?? "", field.values.map((v) => JSON.stringify(v)))]
    case "Group": {
      const out: Array<FormRow> = path === "" && depth === 0 ? [] : [row("fixed", "")]
      for (const f of field.fields) {
        const key = fieldKey(path, f.name), inner = depth + (path === "" && depth === 0 ? 0 : 1)
        if (!f.required) {
          const on = inputs[`${key}#on`] === "1"
          out.push({ key: `${key}#on`, label: f.name, depth: inner, takes: "toggle", text: on ? "1" : "0", options: [], required: false, hint: hintOf(f.field) })
          if (!on) continue
        }
        out.push(...formRows(f.field, inputs, key, f.name, inner, f.required))
      }
      return out
    }
    case "List": {
      const n = Number(inputs[`${path}#n`] ?? "0")
      const out: Array<FormRow> = [row("count", inputs[`${path}#n`] ?? "0", [], `${path}#n`)]
      for (let i = 0; i < (Number.isInteger(n) && n > 0 ? n : 0); i++) out.push(...formRows(field.item, inputs, itemKey(path, i), `${label}[${i}]`, depth + 1))
      return out
    }
    case "Either": {
      const i = Number(inputs[markOf(path, nest)] ?? "0")
      const o = field.options[Number.isInteger(i) ? i : 0] ?? field.options[0]!
      return [row("option", String(i), field.options.map(hintOf), markOf(path, nest)), ...formRows(o, inputs, path, label, depth + 1, required, nest + 1)]
    }
  }
}

/** A `bool` row's two words, its text one of them. */
export const BOOLS: ReadonlyArray<string> = [String(true), String(false)]

/** The inputs a fresh form starts with, none: each optional field left out, each list empty, each `Either` on its
 *  first option, each choice unpicked, each typed value empty. */
export const NO_INPUTS: Inputs = {}

/** `inputs` with `key` set to `text`. */
export const setInput = (inputs: Inputs, key: string, text: string): Inputs => ({ ...inputs, [key]: text })

/** The value the form gives, checked against its JSON Schema: the value, or the first problem. */
export const checkedValue = (schema: unknown, inputs: Inputs): FormValue => {
  const v = valueOf(formOf(schema), inputs)
  if (!v.ok) return v
  const problems = validate(schema, v.value)
  return problems.length === 0 ? v : { ok: false, problem: problems[0]! }
}
