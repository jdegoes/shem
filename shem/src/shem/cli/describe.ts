/** `shem describe`: one target in full, from the module's definitions (nothing is built or sent): an actor (its
 *  constructor, then every method), one of its methods, or a function; each Schema briefly, as `list` writes it, with
 *  its annotations, an example argument, and the `shem` and `curl` lines that call it. `--json`: one document, each
 *  Schema as its JSON Schema. */
import { Arbitrary, Console, Effect, Option, SchemaAST } from "effect"
import type { Schema } from "effect"
import { Argument, Command, Flag } from "effect/cli"
import { type ActorDefinitionBase, canonicalKey } from "../internal/actor.js"
import type { Definition, Signature } from "../internal/function.js"
import { methodOf } from "../internal/host.js"
import { fromJson, toJson } from "../internal/json.js"
import { keySegment } from "../internal/path.js"
import { takesNothingOf } from "../internal/tools.js"
import { actorsOf, type App, functionsOf, receives, streams } from "./app.js"
import { Done, firstLine, mistake } from "./errors.js"
import { describeSignature, jsonSchemaOf, NEVER, signatureText, typeText } from "./list.js"
import { hintOf, printJson } from "./output.js"
import { root } from "./shared.js"
import { whereOf } from "./transport.js"

export const describe = Command.make("describe", {
  target: Argument.String("target").pipe(Argument.withDescription("an actor (its constructor and every method), or fn/<name>, a function")),
  method: Argument.String("method").pipe(Argument.withDescription("one of the actor's methods"), Argument.variadic()),
  json: Flag.Boolean("json").pipe(Flag.withDescription("one JSON document, each Schema as its JSON Schema"), Flag.withoutNegation, Flag.withDefault(false))
}, ({ target, method, json }) => Effect.gen(function* () {
  const shared = yield* root
  const where = yield* whereOf(shared, "describe")
  if (shared.header.length > 0) return yield* mistake("describe sends nothing, so it takes no --header (--url only names the base of its curl lines)")
  const a = (where.app as Option.Some<App>).value
  const base = Option.map(where.url, (u) => u.replace(/\/+$/, ""))
  const out = (blocks: ReadonlyArray<Block>) => json ? printJson(blocks[0]!.json) : Console.log(blocks.map((b) => b.text.join("\n")).join("\n\n"))
  if (target.startsWith("fn/")) {
    const name = target.slice(3)
    if (name === "") return yield* mistake("describe fn/<name>: the function's name is missing")
    if (method.length > 0) return yield* mistake(`describe fn/${name} takes no more words: ${method.map((w) => JSON.stringify(w)).join(" ")}`)
    const f = functionsOf(a).find((x) => x.name === name)
    if (f === undefined) {
      yield* Console.error(JSON.stringify({ error: `no function ${JSON.stringify(name)}` }))
      yield* Console.error(`shem: ${hintOf(where, { _tag: "Function", name })()}`)
      return yield* new Done({ code: 2 })
    }
    return yield* out([yield* callable({ _tag: "Function", name }, f, base)])
  }
  if (method.length > 1) {
    const keyed = method.length === 2 && isJsonWord(method[0]!)
    return yield* mistake(keyed
      ? `describe is about definitions, not one actor: leave the key out (shem describe ${target} ${method[1]})`
      : `describe takes <actor> [<method>] or fn/<name>, not more words: ${method.slice(1).map((w) => JSON.stringify(w)).join(" ")}`)
  }
  const d = actorsOf(a).find((x) => x.name === target)
  if (d === undefined) {
    yield* Console.error(JSON.stringify({ error: `no actor ${JSON.stringify(target)}` }))
    yield* Console.error(`shem: ${hintOf(where, { _tag: "Actor", actor: target })()}`)
    return yield* new Done({ code: 2 })
  }
  const key = yield* exampleOf(d.constructorSchema, true)
  if (method.length === 1) {
    const name = method[0]!
    if (!Object.hasOwn(d.methods, name)) {
      yield* Console.error(JSON.stringify({ error: `${d.name as string} has no method ${JSON.stringify(name)}` }))
      yield* Console.error(`shem: ${hintOf(where, { _tag: "Method", actor: d.name as string, key: "", method: name })()}`)
      return yield* new Done({ code: 2 })
    }
    return yield* out([yield* callable({ _tag: "Method", actor: d, key }, methodOf(d, name), base)])
  }
  const methods: Array<Block> = []
  for (const name of Object.keys(d.methods)) methods.push(yield* callable({ _tag: "Method", actor: d, key }, methodOf(d, name), base))
  const ctor = constructorOf(d, key)
  return yield* out([{ text: ctor.text, json: { ...ctor.json, methods: methods.map((m) => m.json) } }, ...methods])
})).pipe(Command.withDescription(
  "describe an actor, one of its methods, or a function in full: each Schema with its annotations, an example argument, and the shem call and curl lines that call it"))

// ---------------------------------------------------------------- examples

/** An example of a Schema's values, as its JSON (`json`), or why there is none. A singleton's key is `null`. */
type Example = { readonly _tag: "Made"; readonly json: unknown } | { readonly _tag: "None"; readonly why: string }
/** The fixed seed every example is generated from: the same definitions print the same examples. */
const SEED = 60
/** A value's JSON through its Schema, if it encodes and its JSON decodes again. */
const encoded = (s: Schema.Top, v: unknown): { readonly json: unknown } | undefined => {
  try { const json = toJson(s, v); fromJson(s, json); return { json } } catch { return undefined }
}
/**
 * The Schema's first `examples` annotation that encodes (and decodes again); else the smallest value generated from
 * the Schema with a fixed seed (Effect's arbitrary, shrunk: `0`, `""`, `[]`, the fewest optional keys) that does.
 * `key`: a constructor's, `null` for a singleton.
 */
const exampleOf = (s: Schema.Top, key = false): Effect.Effect<Example> => {
  if (key && takesNothingOf(s)) return Effect.succeed({ _tag: "Made", json: null })
  const given = SchemaAST.resolve(s.ast)?.examples
  if (Array.isArray(given)) for (const e of given) { const j = encoded(s, e); if (j !== undefined) return Effect.succeed({ _tag: "Made", ...j }) }
  let arbitrary: Arbitrary.Arbitrary<unknown>
  try { arbitrary = Arbitrary.schema(s as never) } catch (e) { return Effect.succeed({ _tag: "None", why: `its Schema has no generator (${firstLine(e).replace(/^Unable to derive an arbitrary for /, "")}); give it an examples annotation` }) }
  return Arbitrary.checkEffect(arbitrary, (v) => encoded(s, v) === undefined, { seed: SEED, runs: 100, size: 3 }).pipe(
    Effect.map((r): Example => {
      if (r._tag === "Falsified") { const j = encoded(s, r.shrunkInput) ?? encoded(s, r.initialInput); if (j !== undefined) return { _tag: "Made", ...j } }
      return r._tag === "Exhausted" ? { _tag: "None", why: "its Schema's filters rejected every value tried; give it an examples annotation" }
        : { _tag: "None", why: "no value tried encodes to JSON and decodes again; give it an examples annotation" }
    }),
    Effect.catchCause((cause) => Effect.succeed<Example>({ _tag: "None", why: `its Schema's generator failed: ${firstLine(cause)}` })))
}

// ---------------------------------------------------------------- a target in full

interface Block { readonly text: ReadonlyArray<string>; readonly json: Record<string, unknown> }
type Callable = { readonly _tag: "Function"; readonly name: string } | { readonly _tag: "Method"; readonly actor: ActorDefinitionBase<any, any, any>; readonly key: Example }

const isJsonWord = (w: string) => { try { JSON.parse(w); return true } catch { return false } }
/** A word for a POSIX shell: as it is when it has nothing a shell reads, else single-quoted. */
const quoted = (w: string) => /^[\w@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, "'\\''")}'`
const row = (label: string, text: string) => `  ${label.padEnd(10)}${text}`
const shown = (e: Example, placeholder: string) => e._tag === "Made" ? JSON.stringify(e.json) : placeholder
const exampleText = (e: Example) => e._tag === "Made" ? `example ${JSON.stringify(e.json)}` : `no example: ${e.why}`
/** A definition's `meta`, as JSON: functions (and other values JSON has no form for) left out. */
const jsonMeta = (v: unknown): unknown => {
  if (v === null || typeof v === "string" || typeof v === "boolean") return v
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined
  if (Array.isArray(v)) return v.map((x) => jsonMeta(x) ?? null)
  if (typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype || typeof v === "object" && Object.getPrototypeOf(v) === null) {
    const o: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v as object)) { const j = jsonMeta(x); if (j !== undefined) o[k] = j }
    return o
  }
  return undefined
}
const metaOf = (m: { readonly meta?: unknown }): Record<string, unknown> | undefined => {
  const j = m.meta === undefined ? undefined : jsonMeta(m.meta)
  return j !== null && typeof j === "object" && !Array.isArray(j) && Object.keys(j).length > 0 ? j as Record<string, unknown> : undefined
}
/** A Schema's annotations a reader needs (title, description, examples and default), one line each. */
const annotationLines = (s: Schema.Top): ReadonlyArray<string> => {
  const a = SchemaAST.resolve(s.ast) ?? {}
  const lines: Array<string> = []
  if (typeof a.title === "string") lines.push(`title: ${a.title}`)
  if (typeof a.description === "string") lines.push(`description: ${a.description}`)
  if (Array.isArray(a.examples)) {
    const js = a.examples.map((e) => encoded(s, e)).filter((j) => j !== undefined).map((j) => JSON.stringify(j.json))
    if (js.length > 0) lines.push(`examples: ${js.join(", ")}`)
  }
  if ("default" in a) { const j = encoded(s, a.default); if (j !== undefined) lines.push(`default: ${JSON.stringify(j.json)}`) }
  return lines.map((l) => `  ${"".padEnd(10)}  ${l}`)
}
/** A key's path segment, as `keySegment` writes it (the canonical spelling, as the routers name the actor). */
const keyPath = (e: Example) => e._tag === "Made" ? keySegment(e.json === null ? "arg:" : canonicalKey(`arg:${JSON.stringify(e.json)}`)) : "<key>"

/** A method or function in full: its text and its JSON. */
const callable = (c: Callable, m: Definition<Signature>, base: Option.Option<string>) => Effect.gen(function* () {
  const s = m.schemas
  const takes = !takesNothingOf(s.argument)
  const argument = takes ? yield* exampleOf(s.argument) : undefined
  const element = receives(m) ? yield* exampleOf(s.receives) : undefined
  const triggers = !streams(m) && !receives(m)
  const head = c._tag === "Function" ? `fn/${c.name}` : `${c.actor.name as string} ${m.name}`
  const meta = metaOf(m)
  // (the parts, as list writes them, each with its annotations and, for what a call sends, an example)
  const parts: Array<{ label: string; schema: Schema.Top; type: string; example?: Example }> = []
  if (c._tag === "Method") parts.push({ label: "key", schema: c.actor.constructorSchema, type: takesNothingOf(c.actor.constructorSchema) ? "null" : typeText(c.actor.constructorSchema), example: c.key })
  if (argument !== undefined) parts.push({ label: "argument", schema: s.argument, type: typeText(s.argument), example: argument })
  parts.push({ label: "result", schema: s.result, type: takesNothingOf(s.result) ? "void" : typeText(s.result) })
  if (!NEVER(s.emits)) parts.push({ label: "emits", schema: s.emits, type: typeText(s.emits) })
  if (element !== undefined) parts.push({ label: "receives", schema: s.receives, type: typeText(s.receives), example: element })
  if (!NEVER(s.error)) parts.push({ label: "error", schema: s.error, type: typeText(s.error) })
  const width = Math.min(40, Math.max(...parts.filter((p) => p.example !== undefined).map((p) => p.type.length), 0) + 3)
  // (the lines that call it with those examples)
  const keyWord = c._tag === "Method" ? quoted(shown(c.key, "<key>")) : ""
  const target = c._tag === "Function" ? `fn/${c.name}` : `${quoted(c.actor.name as string)} ${keyWord} ${quoted(m.name)}`
  const argWord = argument === undefined ? "" : ` ${argument._tag === "Made" ? quoted(JSON.stringify(argument.json)) : "<argument>"}`
  const path = c._tag === "Function" ? `/fn/${encodeURIComponent(c.name)}` : `/${encodeURIComponent(c.actor.name as string)}/${keyPath(c.key)}/${encodeURIComponent(m.name)}`
  const url = Option.match(base, { onNone: () => `"$SHEM_URL${path}"`, onSome: (b) => quoted(`${b}${path}`) })
  const lines = receives(m)
    ? [...(argument === undefined ? [] : [`{"argument":${shown(argument, "<argument>")}}`]), `{"element":${shown(element!, "<element>")}}`]
    : []
  const commands: Record<string, string> = {
    ...(receives(m) ? {} : { call: `shem call ${target}${argWord}` }),
    ...(triggers ? { trigger: `shem trigger ${target}${argWord}` } : {}),
    curl: receives(m)
      ? `printf '%s\\n' ${lines.map(quoted).join(" ")} | curl -X POST ${url} -H 'content-type: application/x-ndjson' --data-binary @-`
      : `curl -X POST ${url}${argument === undefined ? "" : ` -H 'content-type: application/json' -d${argWord}`}`
  }
  const text = [`${head}${signatureText(m)}`]
  if (m.description !== undefined) text.push(`  ${m.description}`)
  if (meta !== undefined) text.push(row("meta", JSON.stringify(meta)))
  const abilities: Array<string> = []
  if (triggers) abilities.push("can be triggered")
  if (streams(m)) abilities.push("streams: its elements, then its end (it cannot be triggered)")
  if (receives(m)) abilities.push("receives elements while it runs: call it over HTTP, its body NDJSON (the command line cannot send them)")
  for (const a of abilities) text.push(`  ${a}`)
  for (const p of parts) {
    text.push(row(p.label, p.example === undefined ? p.type : `${p.type.padEnd(width)}${exampleText(p.example)}`))
    text.push(...annotationLines(p.schema))
  }
  for (const [k, v] of Object.entries(commands)) text.push(row(k, v))
  const example: Record<string, unknown> = {
    ...(c._tag === "Method" && c.key._tag === "Made" ? { key: c.key.json } : {}),
    ...(argument?._tag === "Made" ? { argument: argument.json } : {}),
    ...(element?._tag === "Made" ? { element: element.json } : {})
  }
  const json: Record<string, unknown> = {
    kind: c._tag === "Function" ? "function" : "method",
    ...(c._tag === "Method" ? { actor: c.actor.name as string } : {}),
    name: m.name,
    ...(m.description !== undefined ? { description: m.description } : {}),
    ...(meta !== undefined ? { meta } : {}),
    ...describeSignature(m),
    streams: streams(m),
    triggers,
    example,
    commands
  }
  return { text, json } satisfies Block
})

/** An actor's constructor: its key's type and example, and the line that creates one. */
const constructorOf = (d: ActorDefinitionBase<any, any, any>, key: Example): Block => {
  const singleton = takesNothingOf(d.constructorSchema)
  const type = singleton ? "null" : typeText(d.constructorSchema)
  const create = `shem create ${quoted(d.name as string)}${singleton ? "" : ` ${key._tag === "Made" ? quoted(JSON.stringify(key.json)) : "<argument>"}`}`
  const meta = metaOf(d)
  const text = [`${d.name as string} ${type}`]
  if (d.description !== undefined) text.push(`  ${d.description as string}`)
  if (meta !== undefined) text.push(row("meta", JSON.stringify(meta)))
  text.push(row("key", `${type.padEnd(Math.min(40, type.length + 3))}${exampleText(key)}`), ...annotationLines(d.constructorSchema), row("create", create))
  return {
    text,
    json: {
      kind: "actor", name: d.name as string,
      ...(d.description !== undefined ? { description: d.description } : {}),
      ...(meta !== undefined ? { meta } : {}),
      key: singleton ? { type: "null" } : jsonSchemaOf(d.constructorSchema),
      example: key._tag === "Made" ? { key: key.json } : {},
      commands: { create }
    }
  }
}
