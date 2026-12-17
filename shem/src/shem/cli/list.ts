/** `shem list`: the application's actors (each with its key's type) and functions; an actor's methods; a function's
 *  signature. Briefly, TypeScript-like, or `--json` with JSON Schemas. Only a module can answer it. */
import { Console, Effect, Option, Schema as SchemaValue } from "effect"
import type { Schema } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import type { ActorDefinitionBase } from "../internal/actor.js"
import type { Definition, Signature } from "../internal/function.js"
import { methodOf } from "../internal/host.js"
import { jsonSide } from "../internal/json.js"
import { takesNothingOf } from "../internal/tools.js"
import { actorsOf, type App, functionsOf } from "./app.js"
import { Done } from "./errors.js"
import { hintOf, printJson } from "./output.js"
import { root } from "./shared.js"
import { whereOf } from "./transport.js"

const jsonFlag = Flag.Boolean("json").pipe(Flag.withDescription("list as JSON, with JSON Schemas"), Flag.withoutNegation, Flag.withDefault(false))

export const list = Command.make("list", {
  actor: Argument.String("actor").pipe(Argument.withDescription("an actor, to list its methods; or fn/<name>, a function's signature"), Argument.optional),
  json: jsonFlag
}, ({ actor, json }) => Effect.gen(function* () {
  const shared = yield* root
  const where = yield* whereOf(shared, "list")
  const a = (where.app as Option.Some<App>).value
  if (Option.isSome(actor) && actor.value.startsWith("fn/")) {
    const f = functionsOf(a).find((x) => x.name === actor.value.slice(3))
    if (f === undefined) {
      yield* Console.error(JSON.stringify({ error: `no function ${JSON.stringify(actor.value.slice(3))}` }))
      yield* Console.error(`shem: ${hintOf(where, { _tag: "Function", name: actor.value.slice(3) })()}`)
      return yield* new Done({ code: 2 })
    }
    if (json) return yield* printJson({ name: f.name, ...describeSignature(f) })
    return yield* Console.log(`fn/${f.name}${signatureText(f)}`)
  }
  if (Option.isSome(actor)) {
    const d = actorsOf(a).find((x) => x.name === actor.value)
    if (d === undefined) {
      yield* Console.error(JSON.stringify({ error: `no actor ${JSON.stringify(actor.value)}` }))
      yield* Console.error(`shem: ${hintOf(where, { _tag: "Actor", actor: actor.value })()}`)
      return yield* new Done({ code: 2 })
    }
    if (json) return yield* printJson(describeActor(d))
    for (const name of Object.keys(d.methods)) yield* Console.log(`${name}${signatureText(methodOf(d, name))}`)
    return
  }
  if (json) return yield* printJson({ actors: actorsOf(a).map(describeActor), functions: functionsOf(a).map((f) => ({ name: f.name, ...describeSignature(f) })) })
  for (const d of actorsOf(a)) yield* Console.log(`${d.name as string} ${takesNothingOf(d.constructorSchema) ? "null" : typeText(d.constructorSchema)}`)
  for (const f of functionsOf(a)) yield* Console.log(`fn/${f.name}${signatureText(f)}`)
})).pipe(Command.withDescription("list the actors (each with its key's type) and the functions; an actor's methods; a function's signature"))

// ---------------------------------------------------------------- schemas, as text and as JSON Schema

const SchemaDoc = (s: Schema.Top): { readonly schema: Record<string, unknown>; readonly definitions?: Record<string, unknown> } | undefined => {
  try { return SchemaValue.toJsonSchemaDocument(SchemaValue.toCodecJson(jsonSide(s) as never) as never) as never } catch { return undefined }
}
/** A Schema's JSON Schema (its JSON side, as it is sent), its definitions under `$defs`. */
export const jsonSchemaOf = (s: Schema.Top): unknown => {
  const doc = SchemaDoc(s)
  if (doc === undefined) return {}
  const defs = doc.definitions ?? {}
  return Object.keys(defs).length === 0 ? doc.schema : { ...doc.schema, $defs: defs }
}
type J = Record<string, unknown>
/** A JSON Schema written briefly, TypeScript-like: `{ by: number, tag?: string }`, `string[]`, `"a" | "b"`. */
const jsonText = (j: unknown, defs: Record<string, unknown>, depth = 0): string => {
  if (j === true || j === undefined) return "unknown"
  if (j === false) return "never"
  const r = j as J
  if (depth > 6) return "..."
  if (typeof r.$ref === "string") { const name = r.$ref.split("/").pop()!; return depth > 2 || defs[name] === undefined ? name : jsonText(defs[name], defs, depth + 1) }
  if ("const" in r) return JSON.stringify(r.const)
  if (Array.isArray(r.enum)) return r.enum.map((e) => JSON.stringify(e)).join(" | ")
  const alts = (r.anyOf ?? r.oneOf) as ReadonlyArray<J> | undefined
  if (Array.isArray(alts)) {
    // (a number's JSON: the number, or its non-finite spellings, named as a number)
    const nonFinite = (a: J) => Array.isArray(a.enum) && a.enum.every((e) => e === "Infinity" || e === "-Infinity" || e === "NaN")
    const kept = alts.some((a) => a.type === "number") ? alts.filter((a) => !nonFinite(a)) : alts
    return [...new Set(kept.map((a) => { const t = jsonText(a, defs, depth + 1); return t.includes(" => ") ? `(${t})` : t }))].join(" | ")
  }
  const type = r.type
  if (Array.isArray(type)) return type.map((t) => jsonText({ ...r, type: t }, defs, depth + 1)).join(" | ")
  switch (type) {
    case "string": case "number": case "boolean": case "null": return type
    case "integer": return "integer"
    case "array": {
      if (Array.isArray(r.prefixItems)) return `[${(r.prefixItems as ReadonlyArray<unknown>).map((x) => jsonText(x, defs, depth + 1)).join(", ")}${r.items !== undefined && r.items !== false ? `, ...${jsonText(r.items, defs, depth + 1)}[]` : ""}]`
      const item = jsonText(r.items, defs, depth + 1)
      return item.includes(" | ") ? `(${item})[]` : `${item}[]`
    }
    case "object": {
      const props = (r.properties ?? {}) as Record<string, unknown>
      const required = new Set((r.required ?? []) as ReadonlyArray<string>)
      const fields = Object.entries(props).map(([k, v]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}${required.has(k) ? "" : "?"}: ${jsonText(v, defs, depth + 1)}`)
      const extra = r.additionalProperties
      if (typeof extra === "object" && extra !== null) fields.push(`[key: string]: ${jsonText(extra, defs, depth + 1)}`)
      return fields.length === 0 ? "{}" : `{ ${fields.join(", ")} }`
    }
    default: return "unknown"
  }
}
export const typeText = (s: Schema.Top): string => {
  const doc = SchemaDoc(s)
  return doc === undefined ? "unknown" : jsonText(doc.schema, (doc.definitions ?? {}) as Record<string, unknown>)
}
export const NEVER = (s: Schema.Top) => s.ast._tag === "Never"
/** A function's or method's signature, briefly: ` argument -> result`, then `, emits T`, `, receives T`, `, error T`. */
export const signatureText = (m: Definition<Signature>): string => {
  const s = m.schemas
  const parts = [`${takesNothingOf(s.argument) ? "" : ` ${typeText(s.argument)}`} -> ${takesNothingOf(s.result) ? "void" : typeText(s.result)}`]
  if (!NEVER(s.emits)) parts.push(`emits ${typeText(s.emits)}`)
  if (!NEVER(s.receives)) parts.push(`receives ${typeText(s.receives)}`)
  if (!NEVER(s.error)) parts.push(`error ${typeText(s.error)}`)
  return parts.join(", ")
}
export const describeSignature = (m: Definition<Signature>) => {
  const s = m.schemas
  return {
    ...(takesNothingOf(s.argument) ? {} : { argument: jsonSchemaOf(s.argument) }),
    result: takesNothingOf(s.result) ? { type: "null" } : jsonSchemaOf(s.result),
    ...(NEVER(s.emits) ? {} : { emits: jsonSchemaOf(s.emits) }),
    ...(NEVER(s.receives) ? {} : { receives: jsonSchemaOf(s.receives) }),
    ...(NEVER(s.error) ? {} : { error: jsonSchemaOf(s.error) })
  }
}
export const describeActor = (d: ActorDefinitionBase<any, any, any>) => ({
  name: d.name as string,
  key: takesNothingOf(d.constructorSchema) ? { type: "null" } : jsonSchemaOf(d.constructorSchema),
  methods: Object.keys(d.methods).map((name) => ({ name, ...describeSignature(methodOf(d, name)) }))
})
