/** `shem list`: the application's actors (each with its key's type) and functions; an actor's methods; a function's
 *  signature. Briefly, TypeScript-like, or `--json` with JSON Schemas. Only a module can answer it. */
import { Console, Effect, Option } from "effect"
import type { Schema } from "effect"
import { Argument, Command } from "effect/cli"
import type { ActorDefinitionBase } from "../internal/actor.js"
import type { Definition, Signature } from "../internal/function.js"
import { methodOf } from "../internal/host.js"
import { describeActor, describeSignature, jsonSchemaOf, NEVER, schemaDocOf } from "../internal/openapi.js"
import { takesNothingOf } from "../internal/tools.js"
import { actorsOf, type App, functionsOf } from "./app.js"
import { Done, say } from "./errors.js"
import { hintOf, printJson } from "./output.js"
import { root } from "./shared.js"
import { whereOf } from "./transport.js"

export const list = Command.make("list", {
  actor: Argument.String("actor").pipe(Argument.withDescription("an actor, to list its methods; or fn/<name>, a function's signature"), Argument.optional)
}, ({ actor }) => Effect.gen(function* () {
  const shared = yield* root
  const json = shared.json
  const where = yield* whereOf(shared, "list")
  const a = (where.app as Option.Some<App>).value
  if (Option.isSome(actor) && actor.value.startsWith("fn/")) {
    const f = functionsOf(a).find((x) => x.name === actor.value.slice(3))
    if (f === undefined) {
      yield* Console.error(JSON.stringify({ error: `no function ${JSON.stringify(actor.value.slice(3))}` }))
      yield* say("hint", `${hintOf(where, { _tag: "Function", name: actor.value.slice(3) })()}`)
      return yield* new Done({ code: 2 })
    }
    if (json) return yield* printJson({ name: f.name, ...describeSignature(f) })
    return yield* Console.log(`fn/${f.name}${signatureText(f)}`)
  }
  if (Option.isSome(actor)) {
    const d = actorsOf(a).find((x) => x.name === actor.value)
    if (d === undefined) {
      yield* Console.error(JSON.stringify({ error: `no actor ${JSON.stringify(actor.value)}` }))
      yield* say("hint", `${hintOf(where, { _tag: "Actor", actor: actor.value })()}`)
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

// (a Schema's JSON Schema, `jsonSchemaOf`, is `internal/openapi.ts`'s, which `Http.openApi` writes its document with)
export { jsonSchemaOf, NEVER }
const SchemaDoc = schemaDocOf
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
/** A function's or method's signature, briefly: ` argument -> result`, then `, emits T`, `, receives T`, `, error T`. */
export const signatureText = (m: Definition<Signature>): string => {
  const s = m.schemas
  const parts = [`${takesNothingOf(s.argument) ? "" : ` ${typeText(s.argument)}`} -> ${takesNothingOf(s.result) ? "void" : typeText(s.result)}`]
  if (!NEVER(s.emits)) parts.push(`emits ${typeText(s.emits)}`)
  if (!NEVER(s.receives)) parts.push(`receives ${typeText(s.receives)}`)
  if (!NEVER(s.error)) parts.push(`error ${typeText(s.error)}`)
  return parts.join(", ")
}
/** A JSON Schema as `jsonSchemaOf` gives it (its definitions under `$defs`), written briefly. */
const jsonSchemaText = (j: unknown): string => jsonText(j, (typeof j === "object" && j !== null ? (j as J).$defs ?? {} : {}) as Record<string, unknown>)
/** A signature as JSON Schemas (`describeSignature`'s, as the method list serves it, ticket 459), briefly, as
 *  `signatureText` writes a definition's: ` argument -> result`, then `, emits T`, `, receives T`, `, error T`. A
 *  result taking nothing reads `null`, the JSON it is sent as (its Schema, `void` or `null`, is not served). */
export const jsonSignatureText = (m: { readonly argument?: unknown; readonly result?: unknown; readonly emits?: unknown; readonly receives?: unknown; readonly error?: unknown }): string => {
  const parts = [`${m.argument === undefined ? "" : ` ${jsonSchemaText(m.argument)}`} -> ${m.result === undefined ? "void" : jsonSchemaText(m.result)}`]
  if (m.emits !== undefined) parts.push(`emits ${jsonSchemaText(m.emits)}`)
  if (m.receives !== undefined) parts.push(`receives ${jsonSchemaText(m.receives)}`)
  if (m.error !== undefined) parts.push(`error ${jsonSchemaText(m.error)}`)
  return parts.join(", ")
}
// (a signature's and an actor's JSON Schemas are `internal/openapi.ts`'s, which the method list serves, ticket 459)
export { describeActor, describeSignature }
