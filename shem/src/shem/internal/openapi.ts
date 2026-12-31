/**
 * An application's HTTP surface as an OpenAPI 3.1 document (ticket 61): `Http.openApi` and `shem schema --openapi`.
 * Every route `Http.handler` answers, from the definitions: an actor's create, each method's call, submit and attach,
 * each function's call; their bodies' JSON Schemas (the JSON side, as `shem list --json` prints them, definitions
 * moved to `components.schemas`), the NDJSON lines of a stream or of what a call receives, the headers a call reads
 * (`Idempotency-Key`, `Prefer`, `Trigger-At`), and each status with its body's Schema. Examples follow `shem
 * describe`'s rule (`exampleOf`), so the two agree. The same definitions give the same document, its keys in a fixed
 * order. Nothing here runs anything: no Layer, no request.
 */
import { Arbitrary, Cause, Effect, Exit, Schema as SchemaValue, SchemaAST } from "effect"
import type { Schema } from "effect"
import { type ActorDefinitionBase, canonicalKey } from "./actor.js"
import type { Definition, Fn, Signature } from "./function.js"
import { refuseUnknownKeys } from "./function.js"
import { methodOf } from "./host.js"
import { fromJson, jsonSide, toJson } from "./json.js"
import { receiptSchema } from "./launch.js"
import { refuseNonObject, shown } from "./options.js"
import { keySegment, refName } from "./path.js"
import { mayBeLeftOut, takesNothingOf } from "./tools.js"

/** A timer reference (ticket 71): an actor method's or a function's, with its id. */
const TIMER_REF = {
  anyOf: [
    { type: "object", properties: { actor: { type: "object", properties: { actor: { type: "string" }, key: { type: "string" } }, required: ["actor", "key"] }, method: { type: "string" }, timer: { type: "string" } }, required: ["actor", "method", "timer"] },
    { type: "object", properties: { function: { type: "string" }, timer: { type: "string" } }, required: ["function", "timer"] }
  ]
}
/** Shem's version, which a document names (`x-shem-version`); test/cli.ts checks it is package.json's. */
export const SHEM_VERSION = "0.1.0"

// ---------------------------------------------------------------- JSON Schemas

type J = Record<string, unknown>
/** A Schema's JSON Schema document (its JSON side, as it is sent): the schema and its definitions. */
export const schemaDocOf = (s: Schema.Top): { readonly schema: J; readonly definitions?: J } | undefined => {
  try { return SchemaValue.toJsonSchemaDocument(SchemaValue.toCodecJson(jsonSide(s) as never) as never) as never } catch { return undefined }
}
/** A Schema's JSON Schema (its JSON side, as it is sent), its definitions under `$defs`. */
export const jsonSchemaOf = (s: Schema.Top): unknown => {
  const doc = schemaDocOf(s)
  if (doc === undefined) return {}
  const defs = doc.definitions ?? {}
  return Object.keys(defs).length === 0 ? doc.schema : { ...doc.schema, $defs: defs }
}
export const NEVER = (s: Schema.Top) => s.ast._tag === "Never"
export const streams = (m: Definition<Signature>) => !NEVER(m.schemas.emits)
export const receives = (m: Definition<Signature>) => !NEVER(m.schemas.receives)

// ---------------------------------------------------------------- a definition's methods, as JSON Schemas

/** A method's or function's signature as JSON Schemas (`jsonSchemaOf`, the Schemas the document below writes its
 *  bodies with): `argument` (left out for one taking nothing), `result` (`{"type": "null"}` for one taking nothing),
 *  and `emits`, `receives` and `error` where declared. `shem list --json` prints it; the method list serves it. */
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
/** An actor type as `shem list <actor> --json` prints it: its name, its key's JSON Schema, and each method's
 *  signature, in the definition's order. */
export const describeActor = (d: ActorDefinitionBase<any, any, any>) => ({
  name: d.name as string,
  key: takesNothingOf(d.constructorSchema) ? { type: "null" } : jsonSchemaOf(d.constructorSchema),
  methods: Object.keys(d.methods).map((name) => ({ name, ...describeSignature(methodOf(d, name)) }))
})
/**
 * The method list's 200 body (`GET /<actor>?methods`, ticket 459): the actor type's name and each of its methods as
 * `describeActor` gives them (as `shem list <actor> --json` prints them), from the definition alone: no provider is
 * asked and no actor woken. Every router serves this, so the list is the same on every provider, and it names the
 * methods `openApi`'s paths name for the definition, with the same Schemas.
 */
export const methodsBody = (d: ActorDefinitionBase<any, any, any>) => ({ actor: d.name as string, methods: describeActor(d).methods })

// ---------------------------------------------------------------- examples

/** An example of a Schema's values, as its JSON (`json`), or why there is none. A singleton's key is `null`. */
export type Example = { readonly _tag: "Made"; readonly json: unknown } | { readonly _tag: "None"; readonly why: string }
/** The fixed seed every example is generated from: the same definitions give the same examples. */
const SEED = 60
const firstLine = (e: unknown) => (e instanceof Error ? e.message : String(e)).split("\n")[0]!
/** A value's JSON through its Schema, if it encodes and its JSON decodes again. */
export const encoded = (s: Schema.Top, v: unknown): { readonly json: unknown } | undefined => {
  try { const json = toJson(s, v); fromJson(s, json); return { json } } catch { return undefined }
}
/**
 * The Schema's first `examples` annotation that encodes (and decodes again); else the smallest value generated from
 * the Schema with a fixed seed (Effect's arbitrary, shrunk: `0`, `""`, `[]`, the fewest optional keys) that does.
 * `key`: a constructor's, `null` for a singleton. (`shem describe`'s examples, and the document's.)
 */
export const exampleOf = (s: Schema.Top, key = false): Example => {
  if (key && takesNothingOf(s)) return { _tag: "Made", json: null }
  const given = SchemaAST.resolve(s.ast)?.examples
  if (Array.isArray(given)) for (const e of given) { const j = encoded(s, e); if (j !== undefined) return { _tag: "Made", ...j } }
  let arbitrary: Arbitrary.Arbitrary<unknown>
  try { arbitrary = Arbitrary.schema(s as never) } catch (e) { return { _tag: "None", why: `its Schema has no generator (${firstLine(e).replace(/^Unable to derive an arbitrary for /, "")}); give it an examples annotation` } }
  const exit = Effect.runSyncExit(Arbitrary.checkEffect(arbitrary, (v) => encoded(s, v) === undefined, { seed: SEED, runs: 100, size: 3 }))
  if (Exit.isFailure(exit)) return { _tag: "None", why: `its Schema's generator failed: ${firstLine(Cause.squash(exit.cause))}` }
  const r = exit.value
  if (r._tag === "Falsified") { const j = encoded(s, r.shrunkInput) ?? encoded(s, r.initialInput); if (j !== undefined) return { _tag: "Made", ...j } }
  return r._tag === "Exhausted" ? { _tag: "None", why: "its Schema's filters rejected every value tried; give it an examples annotation" }
    : { _tag: "None", why: "no value tried encodes to JSON and decodes again; give it an examples annotation" }
}
/** A key's path segment as `keySegment` writes it (the canonical spelling, as the routers name the actor), before
 *  percent-encoding: an OpenAPI tool percent-encodes a path parameter's value itself. */
export const keyExampleOf = (e: Example): string | undefined =>
  e._tag === "Made" ? decodeURIComponent(keySegment(e.json === null ? "arg:" : canonicalKey(`arg:${JSON.stringify(e.json)}`))) : undefined

// ---------------------------------------------------------------- the document

/** What `Http.openApi` takes besides the definitions: the document's `info.title` and `info.version`, and its
 *  servers' base URLs. */
export interface OpenApiOptions {
  readonly title?: string
  readonly version?: string
  readonly servers?: ReadonlyArray<string>
}
/** An OpenAPI 3.1 document, as JSON. */
export interface OpenApiDocument { readonly openapi: "3.1.0"; readonly [key: string]: unknown }

const KEY_DESCRIPTION = "the actor's key: arg:<JSON>, the constructor's argument as JSON (arg: alone for a singleton); create:..., " +
  "as POST /<actor> answers it; or either as ~ and its UTF-8 in base64url (for a key holding /, \\ or a control character)"
const json = (schema: unknown, example?: Example): J => ({ "application/json": { schema, ...(example?._tag === "Made" ? { example: example.json } : {}) } })
const ndjson = (schema: unknown, example?: string): J => ({ "application/x-ndjson": { schema, ...(example !== undefined ? { example } : {}) } })
const object = (properties: J, required: ReadonlyArray<string>): J => ({ type: "object", properties, required })
const ref = (kind: string, name: string): J => ({ $ref: `#/components/${kind}/${name}` })

/** The responses, parameters and line shapes every document shares, under `components`. */
const sharedResponses = (): J => ({
  Refused: {
    description: "refused: a body that is not JSON (or NDJSON), an argument or key its Schema does not accept (issues, in Standard Schema's shape, say where), or a Trigger-At that is not an RFC 3339 date-time",
    content: json(object({ error: { type: "string" }, issues: { type: "array", items: object({ message: { type: "string" }, path: { type: "array", items: { type: ["string", "number"] } } }, ["message", "path"]) } }, ["error"]))
  },
  NotFound: {
    description: "no such actor, actor key, method, function or receipt where the request went",
    content: json(object({ error: { type: "string" } }, ["error"]))
  },
  Interrupted: { description: "the call was interrupted", content: json(object({ interrupted: { const: true } }, ["interrupted"])) },
  Defect: { description: "the call failed unexpectedly (a defect), or could not be kept", content: json(object({ defect: { type: "string" } }, ["defect"])) },
  Exhausted: {
    description: "the call was not sent: a bounded resource the provider holds for calls in flight is all in use (Unavailable, reason Exhausted); try again after Retry-After",
    headers: { "Retry-After": { description: "seconds to wait before trying again", schema: { type: "integer" } } },
    content: json(object({ defect: { type: "string" }, unavailable: { type: "object" } }, ["defect", "unavailable"]))
  }
})
const sharedParameters = (): J => ({
  IdempotencyKey: {
    name: "Idempotency-Key", in: "header", required: false, schema: { type: "string" },
    description: "the invocation's idempotency key (a fresh one without it), which its implementation reads"
  },
  Prefer: {
    name: "Prefer", in: "header", required: false, schema: { type: "string" }, example: "respond-async",
    description: "respond-async: trigger the call, answered 202 once it is kept, not when it ends"
  },
  TriggerAt: {
    name: "Trigger-At", in: "header", required: false, schema: { type: "string", format: "date-time" },
    description: "trigger the call at this time (an RFC 3339 date-time), answered 202 once it is kept"
  },
  Handle: { name: "handle", in: "path", required: true, schema: { type: "string" }, description: "the receipt's handle, as POST .../receipts answers it" }
})

/** Each Schema's JSON Schema, its definitions moved to `components.schemas` (an OpenAPI schema's `#/$defs/...` would
 *  name the document's root), named by their identifiers (characters OpenAPI does not allow in a name as `_`; two
 *  different definitions of one name told apart by a suffix). */
const componentsOf = () => {
  const schemas: J = {}
  const seen = new Map<string, string>()   // (a name given, its definition's JSON)
  const schemaOf = (s: Schema.Top): unknown => {
    const doc = schemaDocOf(s)
    if (doc === undefined) return {}
    const names = new Map<string, string>()
    for (const [name, def] of Object.entries(doc.definitions ?? {})) {
      const text = JSON.stringify(def)
      const base = name.replace(/[^A-Za-z0-9._-]/g, "_") || "_"
      let n = base
      for (let i = 2; seen.has(n) && seen.get(n) !== `${name}\u0000${text}`; i++) n = `${base}_${i}`
      names.set(name, n)
      seen.set(n, `${name}\u0000${text}`)
    }
    const rewrite = (j: unknown): unknown => {
      if (Array.isArray(j)) return j.map(rewrite)
      if (j === null || typeof j !== "object") return j
      const o: J = {}
      for (const [k, v] of Object.entries(j)) {
        if (k === "$ref" && typeof v === "string" && /^#\/(\$defs|definitions)\//.test(v)) { const n = names.get(refName(v)); o[k] = n === undefined ? v : `#/components/schemas/${n}` }
        else o[k] = rewrite(v)
      }
      return o
    }
    for (const [name, def] of Object.entries(doc.definitions ?? {})) schemas[names.get(name)!] = rewrite(def)
    return rewrite(doc.schema)
  }
  return { schemas, schemaOf }
}

/** Names in code-unit order (not the locale's: the same document on every machine). */
const byName = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0
const isActor = (d: unknown): d is ActorDefinitionBase<any, any, any> => (d as { kind?: unknown }).kind === "actor"

/**
 * The OpenAPI 3.1 document of the routes `Http.handler(...definitions)` answers. `options`: `title` and `version`
 * (`info`; else "shem application" and "0.0.0"), and `servers`, base URLs.
 */
export const openApi = (definitions: ReadonlyArray<ActorDefinitionBase<any, any, any> | Fn<any>>, options?: OpenApiOptions): OpenApiDocument => {
  if (!Array.isArray(definitions)) throw new Error(`Http.openApi: the definitions ${shown(definitions)} are not an array`)
  refuseNonObject("Http.openApi", options)
  refuseUnknownKeys("Http.openApi", options ?? {}, ["title", "version", "servers"])
  for (const k of ["title", "version"] as const)
    if (options?.[k] !== undefined && typeof options[k] !== "string") throw new Error(`Http.openApi: ${k} ${shown(options[k])} is not a string`)
  if (options?.servers !== undefined && (!Array.isArray(options.servers) || options.servers.some((u) => typeof u !== "string")))
    throw new Error(`Http.openApi: servers ${shown(options.servers)} is not an array of URLs`)
  const { schemas, schemaOf } = componentsOf()
  const actors = definitions.filter(isActor)
  const functions = definitions.filter((d) => !isActor(d)) as ReadonlyArray<Definition<Signature>>
  const paths: J = {}

  /** A call's 200 (and, for a call that neither streams nor receives, its 202 and its 409 and 422). */
  const answers = (m: Definition<Signature>, triggers: boolean): J => {
    const s = m.schemas
    const result = takesNothingOf(s.result) ? { type: "null" } : schemaOf(s.result)
    const error = NEVER(s.error) ? undefined : schemaOf(s.error)
    if (streams(m) || receives(m)) {
      const lines = [
        ...(streams(m) ? [object({ element: schemaOf(s.emits) }, ["element"])] : []),
        object({ result }, ["result"]),
        ...(error !== undefined ? [object({ error }, ["error"])] : []),
        object({ interrupted: { const: true } }, ["interrupted"]),
        object({ defect: { type: "string" } }, ["defect"])
      ]
      return {
        "200": {
          description: `NDJSON, one JSON object per line: ${streams(m) ? "{\"element\": ...} for each element, then " : ""}its end, {"result": ...}${error !== undefined ? ", {\"error\": ...}" : ""}, {"interrupted": true} or {"defect": ...}; the schema is one line's`,
          content: ndjson({ anyOf: lines })
        }
      }
    }
    return {
      "200": { description: "the result", content: json(result) },
      ...(triggers ? {
        "202": {
          description: "triggered (Prefer: respond-async, or Trigger-At): the call is kept, and runs without a caller; with a Trigger-At, the body is the timer's reference (POST .../timers/<id>/cancel drops it before it fires), else null",
          headers: {
            "Preference-Applied": { description: "respond-async", schema: { type: "string", const: "respond-async" } },
            "Trigger-At": { description: "the time kept, with a Trigger-At", schema: { type: "string", format: "date-time" } },
            "Shem-Timer": { description: "the timer's id, with a Trigger-At", schema: { type: "string" } }
          },
          content: json({ anyOf: [{ type: "null" }, TIMER_REF] })
        }
      } : {}),
      "409": ref("responses", "Interrupted"),
      ...(error !== undefined ? { "422": { description: "the call failed with its error", content: json(object({ error }, ["error"])) } } : {})
    }
  }
  const failures = (): J => ({ "400": ref("responses", "Refused"), "404": ref("responses", "NotFound"), "500": ref("responses", "Defect"), "503": ref("responses", "Exhausted") })
  const ordered = (r: J): J => Object.fromEntries(Object.entries(r).sort(([a], [b]) => byName(a, b)))
  /** A JSON body of the argument (none for one taking nothing). */
  const jsonBody = (m: Definition<Signature>): J => {
    const a = m.schemas.argument
    if (takesNothingOf(a)) return {}
    return { requestBody: { required: !mayBeLeftOut(a), description: "the argument, as JSON", content: json(schemaOf(a), exampleOf(a)) } }
  }
  /** The NDJSON body of a call that receives: `{"argument": ...}` first (`argument`: left out for none), then
   *  `{"element": ...}` lines. */
  const linesBody = (m: Definition<Signature>, argument: boolean): J => {
    const a = m.schemas.argument
    const takes = argument && !takesNothingOf(a)
    const arg = takes ? exampleOf(a) : undefined
    const element = exampleOf(m.schemas.receives)
    const example = (arg === undefined || arg._tag === "Made") && element._tag === "Made"
      ? [...(arg !== undefined ? [{ argument: (arg as { json: unknown }).json }] : []), { element: element.json }].map((l) => `${JSON.stringify(l)}\n`).join("") : undefined
    return {
      requestBody: {
        required: argument,
        description: `NDJSON, read as it comes while the answer streams back: ${takes ? "{\"argument\": ...} first, then " : ""}one {"element": ...} line for each element sent; the schema is one line's`,
        content: ndjson({ anyOf: [...(takes ? [object({ argument: schemaOf(a) }, ["argument"])] : []), object({ element: schemaOf(m.schemas.receives) }, ["element"])] }, example)
      }
    }
  }
  const described = (x: { readonly description?: unknown }): J => typeof x.description === "string" ? { description: x.description } : {}
  const triggersOf = (m: Definition<Signature>) => !streams(m) && !receives(m)
  const callParameters = (m: Definition<Signature>): ReadonlyArray<J> =>
    [ref("parameters", "IdempotencyKey"), ...(triggersOf(m) ? [ref("parameters", "Prefer"), ref("parameters", "TriggerAt")] : [])]

  for (const d of actors) {
    const actor = d.name as string
    const at = `/${encodeURIComponent(actor)}`
    const ctor = d.constructorSchema
    const keyExample = exampleOf(ctor, true)
    const keyParameter: J = { name: "key", in: "path", required: true, description: KEY_DESCRIPTION, schema: { type: "string" },
      ...(keyExampleOf(keyExample) !== undefined ? { example: keyExampleOf(keyExample) } : {}) }
    paths[at] = {
      post: {
        tags: [actor], operationId: `${actor}.create`, ...described(d),
        ...(takesNothingOf(ctor) ? {} : { requestBody: { required: !mayBeLeftOut(ctor), description: "the constructor's argument, as JSON", content: json(schemaOf(ctor), keyExample) } }),
        responses: ordered({ "200": { description: "created: the new actor's key", content: json(object({ key: { type: "string" } }, ["key"])) }, ...failures() })
      }
    }
    for (const name of Object.keys(d.methods)) {
      const m = methodOf(d, name)
      const call = `${at}/{key}/${encodeURIComponent(name)}`
      paths[call] = {
        post: {
          tags: [actor], operationId: `${actor}.${name}`, ...described(m),
          parameters: [keyParameter, ...callParameters(m)],
          ...(receives(m) ? linesBody(m, true) : jsonBody(m)),
          responses: ordered({ ...answers(m, triggersOf(m)), ...failures() })
        }
      }
      paths[`${call}/receipts`] = {
        post: {
          tags: [actor], operationId: `${actor}.${name}.submit`, ...described(m),
          parameters: [keyParameter, ref("parameters", "IdempotencyKey")],
          ...jsonBody(m),
          responses: ordered({ "202": { description: "submitted: the receipt, once the call is kept", content: json(schemaOf(receiptSchema(m))) }, ...failures() })
        }
      }
      paths[`${call}/receipts/{handle}`] = {
        post: {
          tags: [actor], operationId: `${actor}.${name}.attach`, ...described(m),
          parameters: [keyParameter, ref("parameters", "Handle")],
          ...(receives(m) ? linesBody(m, false) : {}),
          responses: ordered({ ...answers(m, false), ...failures() })
        }
      }
    }
  }
  for (const f of functions) {
    paths[`/fn/${encodeURIComponent(f.name)}`] = {
      post: {
        tags: ["functions"], operationId: `fn.${f.name}`, ...described(f),
        parameters: callParameters(f),
        ...(receives(f) ? linesBody(f, true) : jsonBody(f)),
        responses: ordered({ ...answers(f, triggersOf(f)), ...failures() })
      }
    }
  }
  const tags = [...actors.map((d) => ({ name: d.name as string, ...described(d) })), ...(functions.length > 0 ? [{ name: "functions" }] : [])]
  return {
    openapi: "3.1.0",
    info: { title: options?.title ?? "shem application", version: options?.version ?? "0.0.0", "x-shem-version": SHEM_VERSION },
    jsonSchemaDialect: "https://json-schema.org/draft/2020-12/schema",
    ...(options?.servers !== undefined && options.servers.length > 0 ? { servers: options.servers.map((url) => ({ url })) } : {}),
    tags,
    paths,
    components: {
      ...(Object.keys(schemas).length > 0 ? { schemas: Object.fromEntries(Object.entries(schemas).sort(([a], [b]) => byName(a, b))) } : {}),
      responses: sharedResponses(),
      parameters: sharedParameters()
    }
  }
}
