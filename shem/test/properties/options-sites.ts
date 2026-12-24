/**
 * The options objects of Shem's API and of each provider's `host`, as declared shapes (decision 289; the
 * coverage matrix's proposal 9), run by `options.ts`. Dimensions:
 *
 * - `site`: `ShemProvider.remote`, a policy (`Fn.implement`'s), `Http.hmacSha256`, `Http.signHmacSha256`,
 *   `Http.provider`, `WorkspaceRemote.layer`, `Harness.loop`, `ClaudeAgent.layer`, `Model.withBudget`, and the
 *   `host` of Cloudflare, Effect Cluster and Golem (their nested levels too: Cluster's `runner` and `http`, the
 *   loop harness's `workspaceTools`);
 * - `key`: the key spelled right, one edit away (`maxStep`), unrelated, misspelled one level down (where the site
 *   has a nested level), the options themselves no object, and a run-owned key (`ClaudeAgent.layer`'s);
 * - `value`: of the key's type, NaN, -1, 0, Infinity, of another type, empty (`""`, `[]`), null, undefined; each
 *   shape's every representative (a value of another type: a string, an array of numbers, a definition of the
 *   other kind, ...; of the key's type: every form it takes, a loop harness's tools each kind of tool, a creation
 *   among them);
 * - `carrier`: the options written as a literal, held in a variable, or spread from a variable with the key
 *   written out.
 *
 * Two oracles. The types (`tsc`, against Shem's and the providers' sources, as `types-requirements.ts` compiles
 * them): a program compiles exactly when every key is one the site reads (a variable passes TypeScript's
 * excess-key check, the guide's limit) and each value is of its key's type (a required key given). The run time:
 * the site refuses, when given its options, every key it does not read, naming it, every value it cannot use,
 * naming its key, and options that are no object; it takes every usable value (undefined and, where the site reads
 * it as not given, null). Valid options are then honoured where a probe can see it cheaply: an HMAC signature
 * made with them verifies with them and not with another secret; a loop harness's `workspaceTools` and `tools`
 * decide its requirements.
 *
 * Cloudflare's and Cluster's `host` run from their sources, bundled by esbuild against the Shem under test;
 * Golem's needs Golem's host (`golem:` modules), so it is checked by the types only.
 */
import { Effect, Layer } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Model, ShemProvider, Workspace } from "../../src/shem/index.js"
import * as WorkspaceMemory from "../../src/shem/WorkspaceMemory.js"
import { Schema } from "effect"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { seed } from "./common.js"
import { markFailed } from "./common.js"
import { Coverage, dimension, pairwise, rng, seedOf } from "./shapes.js"
import type { Row } from "./shapes.js"
import { tempDir } from "../temp.js"

const here = dirname(fileURLToPath(import.meta.url))
const source = process.env.SHEM_SOURCE ?? resolve(here, "../../..")
const code = resolve(source, "..")
const tsc = join(source, "node_modules/.bin/tsc")
const built = resolve(here, "../../src/shem")
const debug = process.env.SHEM_PROPERTY_DEBUG !== undefined

// ---------------------------------------------------------------- what each key takes

type V = "valid" | "NaN" | "-1" | "0" | "Infinity" | "wrong type" | "empty" | "null" | "undefined"
const values: ReadonlyArray<V> = ["valid", "NaN", "-1", "0", "Infinity", "wrong type", "empty", "null", "undefined"]
type Kind = "count" | "amount" | "port" | "duration" | "schedule" | "string" | "header" | "secret" | "name" | "mount" | "function" | "headers"
  | "strings" | "skills" | "workspaceTools" | "exclude" | "tools" | "fnDefs" | "actorDefs" | "layer" | "impls" | "harness" | "any"
const numeric: ReadonlyArray<Kind> = ["count", "amount", "port"]
const stringy: ReadonlyArray<Kind> = ["string", "header", "secret", "name", "mount"]
const arrays: ReadonlyArray<Kind> = ["strings", "skills", "exclude", "tools", "fnDefs", "actorDefs", "impls"]
/** A shape's representatives, as TypeScript text, for a key of this kind. */
const reps = (k: Kind, v: V): ReadonlyArray<string> => {
  if (v === "null") return ["null"]
  if (v === "undefined") return ["undefined"]
  if (k === "any") return [{ valid: `"/repo"`, NaN: "Number.NaN", "-1": "-1", "0": "0", Infinity: "Infinity", "wrong type": "[1]", empty: `""` }[v]]
  // (a duration's numbers come as a number and as a field of a DurationObject: `{ seconds: Infinity }` is as infinite
  // as `Infinity`, and was refused as "not a finite count", adversarial pass 125; and a valid duration may have a
  // negative part in a whole that is not, `{ seconds: 2, milliseconds: -500 }` as `[2, -500000000]`, the object refused
  // as "not a count of zero or more", adversarial pass 126)
  if (v === "NaN" || v === "-1" || v === "0" || v === "Infinity") {
    const n = { NaN: "Number.NaN", "-1": "-1", "0": "0", Infinity: "Infinity" }[v]
    // (and a negative field in a whole that is negative too: refused, naming the field)
    return k === "duration" ? [n, `{ seconds: ${n} }`, ...(v === "-1" ? ["{ seconds: 1, milliseconds: -1500 }"] : [])] : [n]
  }
  const valid: Record<Kind, ReadonlyArray<string>> = {
    count: ["3"], amount: ["2"], port: ["34500"], duration: [`"20 millis"`, "20", "{ seconds: 1 }", "[0, 20000000]", "{ seconds: 2, milliseconds: -500 }", "[2, -500000000]"], schedule: ["Schedule.recurs(2)"], string: [`"x"`], header: [`"x-signature"`],
    secret: [`"s3cret"`], name: [`"llm-steps"`], mount: [`"/shem"`], function: ["fetchStub"], headers: [`{ "x-token": "t" }`, "signer"], strings: [`["AGENTS.md"]`],
    skills: [`[{ name: "s", description: "d", path: "s.md" }]`], workspaceTools: ["false", "true", `{ exclude: ["read"] }`], exclude: [`["read"]`],
    // (every shape of tool: a function, a core capability, a creation (a callable definition, refused as no tool when
    // given, adversarial pass 122), a bound and an unbound method tool, a spread of an actor's method tools)
    tools: ["[Ping]", "[Timer.Sleep]", "[Actor.create(Ad)]", "[Actor.tool(Ad.methods.m, { to: Actor.idFor(Ad)() })]", "[Actor.tool(Ad.methods.m)]", "[...Actor.tools(Ad)(Actor.idFor(Ad)())]"],
    fnDefs: ["[Fd]"], actorDefs: ["[Ad]"], layer: ["fL"], impls: ["[impl]"], harness: ["Harness.Harness"], any: []
  }
  const wrong: Record<Kind, ReadonlyArray<string>> = {
    count: [`"3"`], amount: [`"2"`], port: [`"34500"`], duration: [`"nope"`, "{ millis: 20 }", "{ seconds: Number.NaN }"], schedule: ["{ times: 2 }", `"recurs"`], string: ["[1]"], header: ["[1]"],
    secret: ["[1]"], name: ["[1]"], mount: ["[1]"], function: [`"fetch"`], headers: [`"x-token"`, `{ "x-token": 1 }`], strings: [`"AGENTS.md"`, "[3]"],
    skills: [`"skill"`, `[{ name: "s" }]`], workspaceTools: [`"yes"`, `{ exclude: ["nope"] }`, `{ exclude: "read" }`], exclude: [`"read"`, `["nope"]`], tools: [`"x"`, "[3]"],
    // (and Shem's own functions, a core capability and a creation, which no other process implements: remote gave
    // evidence for them, adversarial pass 110)
    fnDefs: [`"ab"`, "[3]", "[Ad]", "[Timer.Sleep]", "[Actor.create(Ad)]"], actorDefs: [`"ab"`, "[Fd]"], layer: ["3"], impls: [`"x"`, "[Ad]"], harness: ["3"], any: []
  }
  const empty: Record<Kind, string> = {
    count: `""`, amount: `""`, port: `""`, duration: `""`, schedule: "{}", string: `""`, header: `""`, secret: `""`, name: `""`, mount: `""`, function: `""`,
    headers: "{}", strings: "[]", skills: "[]", workspaceTools: "{ exclude: [] }", exclude: "[]", tools: "[]", fnDefs: "[]", actorDefs: "[]", layer: `""`,
    impls: "[]", harness: `""`, any: `""`
  }
  // (a duration's empty shapes: "" is none, {} a DurationObject of nothing, zero)
  return v === "valid" ? valid[k] : v === "wrong type" ? wrong[k] : k === "duration" ? [`""`, "{}"] : [empty[k]]
}
/** Whether tsc should take a value of this shape (representative `text`) for a key of this kind. */
const typeTakes = (k: Kind, v: V, text: string, required: boolean): boolean => {
  if (k === "any") return true
  if (v === "undefined") return !required
  // ({ seconds: NaN } is a DurationObject to the types: a number's NaN is no type of its own)
  if (k === "duration" && text === "{ seconds: Number.NaN }") return true
  if (v === "null" || v === "wrong type") return false
  if (v === "NaN" || v === "-1" || v === "0" || v === "Infinity") return numeric.includes(k) || k === "duration"
  if (v === "valid") return true
  // empty: "" is a string, [] an array, {} headers; an empty name for a key typed as a duration or a function is not
  // (Golem's mount path is checked as a literal: "" does not start with "/")
  return (stringy.includes(k) && k !== "mount") || arrays.includes(k) || k === "headers" || k === "workspaceTools" || (k === "duration" && text === "{}")
}

interface Key {
  readonly key: string
  readonly kind: Kind
  readonly required?: boolean
  /** Whether the run time takes a value of this shape (its representative's text, for the shapes with several). */
  readonly runs: (v: V, text: string) => boolean
  /** the nested level it lives in (`runner`), if any */
  readonly under?: string
}
/** Each key's run-time verdicts. `nullIsNone`: the site reads null as the option not given (`?? default`). */
const usual = (k: Kind, nullIsNone: boolean, required = false) => (v: V, text: string): boolean => {
  if (v === "undefined") return !required
  if (v === "null") return nullIsNone && !required
  return typeTakes(k, v, text, required)
}
interface Site {
  readonly name: string
  readonly keys: ReadonlyArray<Key>
  /** the site's other required options, written into every program */
  readonly base: string
  /** the call, given the options' text */
  readonly call: (o: string) => string
  /** the nested level misspelled one level down, as a key and a base text */
  readonly nested?: { readonly under: string; readonly good: string; readonly bad: string }
  /** keys the site sets itself (ClaudeAgent's run-owned), refused by the types, dropped by the run time */
  readonly owned?: string
  /** the types' verdict on a key it does not read: refused (an excess key in a literal), or taken (a generic) */
  readonly generic?: true
  /** run only by the types */
  readonly typesOnly?: true
  /** the options object may be left out (a non-object then refused) */
  readonly provider?: "cloudflare" | "cluster" | "golem"
}
const sites: ReadonlyArray<Site> = [
  // (its Layer held as one requiring only the provider: a function no process implements is a requirement no Layer
  // provides, adversarial pass 110)
  { name: "ShemProvider.remote", base: "", call: (o) => `((l: Layer.Layer<never, ShemProvider.Unavailable, ShemProvider.ShemProvider>) => l)(ShemProvider.remote(${o}))`,
    keys: [{ key: "functions", kind: "fnDefs", runs: usual("fnDefs", true) }, { key: "actors", kind: "actorDefs", runs: usual("actorDefs", true) }] },
  { name: "Fn.implement (a policy)", base: "", call: (o) => `Fn.implement(Fx)((n) => Effect.succeed(n), ${o})`,
    keys: [
      { key: "timeout", kind: "duration", runs: (v, t) => v === "valid" || v === "0" || v === "Infinity" || v === "undefined" || (v === "empty" && t === "{}") },
      { key: "retry", kind: "schedule", runs: (v) => v === "valid" || v === "undefined" }] },
  ...(["hmacSha256", "signHmacSha256"] as const).map((h): Site => ({ name: `Http.${h}`, base: `header: "x-signature", secret: "s3cret"`, call: (o) => `Http.${h}(${o})`,
    keys: [
      { key: "header", kind: "header", required: true, runs: (v) => v === "valid" },
      { key: "secret", kind: "secret", required: true, runs: (v) => v === "valid" },
      { key: "prefix", kind: "string", runs: (v) => v === "valid" || v === "empty" || v === "undefined" }] })),
  ...(["Http.provider", "WorkspaceRemote.layer"] as const).map((n): Site => ({ name: n, base: "", call: (o) => `${n}("http://options.invalid", ${o})`,
    keys: [{ key: "fetch", kind: "function", runs: usual("function", true) }, { key: "headers", kind: "headers", runs: usual("headers", true) }] })),
  { name: "Harness.loop", base: "", call: (o) => `Harness.loop(${o})`,
    nested: { under: "workspaceTools", good: `{ exclude: ["read"] }`, bad: `{ exlude: ["read"] }` },
    keys: [
      { key: "tools", kind: "tools", runs: usual("tools", true) },
      { key: "workspaceTools", kind: "workspaceTools", runs: usual("workspaceTools", true) },
      { key: "exclude", kind: "exclude", under: "workspaceTools", required: true, runs: usual("exclude", false, true) },
      { key: "contextFiles", kind: "strings", runs: usual("strings", true) },
      { key: "skills", kind: "skills", runs: usual("skills", true) },
      // (a step limit is a whole count of at least one; null reads as not given, decision 280's probe)
      { key: "maxSteps", kind: "count", runs: (v) => v === "valid" || v === "null" || v === "undefined" },
      { key: "as", kind: "harness", runs: usual("harness", true) }] },
  { name: "ClaudeAgent.layer", base: "", call: (o) => `ClaudeAgent.layer(queryStub, ${o})`, generic: true, owned: "systemPrompt",
    keys: [{ key: "cwd", kind: "any", runs: () => true }, { key: "model", kind: "any", runs: () => true }] },
  { name: "Model.withBudget", base: `resource: "llm-steps", perStep: 1`, call: (o) => `Model.withBudget(${o})`,
    keys: [
      { key: "resource", kind: "name", required: true, runs: (v) => v === "valid" || v === "empty" },
      { key: "perStep", kind: "amount", required: true, runs: (v) => v === "valid" || v === "0" }] },
  { name: "Cloudflare host", base: "actors: [impl]", call: (o) => `CF.host(${o})`, provider: "cloudflare",
    keys: [{ key: "actors", kind: "impls", required: true, runs: (v) => v === "valid" || v === "empty" }, { key: "functions", kind: "layer", runs: usual("layer", true) }] },
  { name: "Cluster host", base: `actors: [impl], sqlite: "options.db", runner: { port: 34500 }`, call: (o) => `CL.host(${o})`, provider: "cluster",
    nested: { under: "runner", good: "{ port: 34500 }", bad: "{ prot: 34500 }" },
    keys: [
      { key: "actors", kind: "impls", required: true, runs: (v) => v === "valid" || v === "empty" },
      { key: "functions", kind: "layer", runs: usual("layer", true) },
      { key: "sqlite", kind: "string", required: true, runs: (v) => v === "valid" },
      { key: "port", kind: "port", under: "runner", required: true, runs: (v) => v === "valid" },
      { key: "host", kind: "string", under: "runner", runs: (v) => v === "valid" || v === "undefined" || v === "null" },
      // (Cluster's `http` is `{ port, host? }`: its port is what varies, required once `http` is given)
      { key: "http", kind: "port", required: true, runs: (v) => v === "valid" }] },
  // (its `cleanup`, required since ticket 32, in the base: Golem's REST API, read when an agent starts)
  { name: "Golem host", base: "actors: [impl], cleanup: () => undefined", call: (o) => `GO.host(${o})`, provider: "golem", typesOnly: true,
    keys: [
      { key: "actors", kind: "impls", required: true, runs: (v) => v === "valid" || v === "empty" },
      { key: "functions", kind: "layer", runs: usual("layer", true) },
      { key: "scope", kind: "string", runs: (v) => v === "valid" || v === "undefined" },
      { key: "http", kind: "mount", runs: (v) => v === "valid" || v === "undefined" },
      { key: "receiptRetention", kind: "duration", runs: (v) => v === "valid" || v === "undefined" },
      { key: "maxReceiptRetention", kind: "duration", runs: (v) => v === "valid" || v === "undefined" }] }
]
// (Cluster's `http` is an object of a port: its port is what varies, written `http: { port: <value> }`)
const httpPort = (s: Site, k: Key) => s.provider === "cluster" && k.key === "http"

const site = dimension("site", sites.map((s) => s.name))
const keyShape = dimension("key", ["right", "one edit away", "unrelated", "misspelled one level down", "options not an object", "run-owned"] as const)
const value = dimension("value", values)
const carrier = dimension("carrier", ["literal", "variable", "spread"] as const)
type KeyShape = typeof keyShape.shapes[number]; type Carrier = typeof carrier.shapes[number]

// ---------------------------------------------------------------- the cases and their programs

interface Case { readonly site: Site; readonly key: Key; readonly keyShape: KeyShape; readonly value: V; readonly text: string; readonly carrier: Carrier }
/** Entries of an object's text at its top level (commas inside brackets, braces or strings are not between entries). */
const splitTop = (text: string): Array<string> => {
  const out: Array<string> = []
  let depth = 0, quote = "", from = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (quote) { if (ch === "\\") i++; else if (ch === quote) quote = ""; continue }
    if (ch === `"` || ch === "'" || ch === "`") quote = ch
    else if (ch === "(" || ch === "[" || ch === "{") depth++
    else if (ch === ")" || ch === "]" || ch === "}") depth--
    else if (ch === "," && depth === 0) { out.push(text.slice(from, i).trim()); from = i + 1 }
  }
  out.push(text.slice(from).trim())
  return out.filter((e) => e !== "")
}
const near = (k: string) => k.length > 3 ? k.slice(0, -1) : `${k}s`
const show = (c: Case) => `${c.site.name}: ${c.keyShape === "right" ? `${c.key.under ? `${c.key.under}.` : ""}${c.key.key} = ${c.text} (${c.value})` : c.keyShape}${c.keyShape === "one edit away" || c.keyShape === "unrelated" ? ` (${c.key.key})` : ""}, ${c.carrier}`
/** The options' entries (text), and the key a refusal must name. */
const entries = (c: Case): { readonly inner: string; readonly names: string } => {
  const base = c.site.base
  // (the case's key replaces its entry in the base)
  const without = (k: string) => splitTop(base).filter((e) => e.trim() !== "" && !e.trim().startsWith(`${k}:`)).join(", ")
  const join = (b: string, e: string) => [b, e].filter((x) => x.trim() !== "").join(", ")
  switch (c.keyShape) {
    case "right": {
      if (c.key.under) {
        const nestedBase = c.key.under === "runner" ? (c.key.key === "port" ? "" : "port: 34500") : ""
        return { inner: join(without(c.key.under), `${c.key.under}: { ${join(nestedBase, `${c.key.key}: ${c.text}`)} }`), names: c.key.key }
      }
      if (httpPort(c.site, c.key)) return { inner: join(base, `http: { port: ${c.text} }`), names: "port" }
      return { inner: join(without(c.key.key), `${c.key.key}: ${c.text}`), names: c.key.key }
    }
    case "one edit away": return { inner: join(base, `${near(c.key.key)}: ${reps(c.key.kind, "valid")[0] ?? `"x"`}`), names: near(c.key.key) }
    case "unrelated": return { inner: join(base, `zzOption: 1`), names: "zzOption" }
    case "misspelled one level down": { const n = c.site.nested!; return { inner: join(without(n.under), `${n.under}: ${n.bad}`), names: n.bad.match(/\{ (\w+)/)![1]! } }
    case "run-owned": return { inner: join(base, `${c.site.owned}: "s"`), names: c.site.owned! }
    case "options not an object": return { inner: "", names: "options" }
  }
}
const programOf = (c: Case, i: number): { readonly key: string; readonly text: string } => {
  const name = `o${i}`
  const { inner } = entries(c)
  const notObject = c.keyShape === "options not an object"
  const literal = notObject ? `"options"` : `{ ${inner} }`
  const options = c.carrier === "literal" || notObject ? literal
    : c.carrier === "variable" ? "v"
    : (() => { const parts = splitTop(inner); const last = parts.pop() ?? ""; return `{ ...v, ${last} }` })()
  // (a variable `as const`, so its values keep their literal types: widened, "20 millis" is no duration's type)
  const decl = c.carrier === "variable" && !notObject ? `  const v = ${literal} as const\n`
    : c.carrier === "spread" && !notObject ? `  const v = { ${splitTop(inner).slice(0, -1).join(", ")} } as const\n` : ""
  const owned = c.site.owned !== undefined
  const body = owned ? `const l: Layer.Layer<ClaudeAgent.Sdk> = ${c.site.call(options)}; return l` : `return ${c.site.call(options)}`
  return { key: name, text: `export const ${name} = () => {\n${decl}  return () => { ${body} }\n}` }
}

/** The types' verdict a case should get. */
const typesTake = (c: Case): boolean => {
  switch (c.keyShape) {
    case "right": return typeTakes(c.key.kind, c.value, c.text, c.key.required === true)
    case "one edit away": case "unrelated":
      // (a variable's extra key passes TypeScript's excess-key check, the guide's limit, unless it shares no key with
      // the options' type, all of whose keys are optional: TypeScript's weak-type check; a generic takes any key)
      return c.site.generic === true || (c.carrier === "variable" && c.site.base !== "")
    case "misspelled one level down":
      // (each nested level's key misspelled is a required one, exclude or port: then missing, in any carrier)
      return false
    case "run-owned": return false
    case "options not an object": return false
  }
}
/** The run time's verdict a case should get, and the word a refusal must hold. */
const runTakes = (c: Case): boolean => c.keyShape === "right" ? c.key.runs(c.value, c.text) : c.keyShape === "run-owned" || (c.site.generic === true && c.keyShape !== "options not an object")

// ---------------------------------------------------------------- compiling and running

const preamble = (runnable: { readonly cf: string | undefined; readonly cl: string | undefined }) => (forRun: boolean) => [
  `import { Effect, Layer, Schedule, Schema } from ${forRun ? JSON.stringify(import.meta.resolve("effect")) : `"effect"`}`,
  `import { Actor, ClaudeAgent, Fn, Harness, Http, Model, ShemProvider, Timer } from ${forRun ? JSON.stringify(pathToFileURL(join(built, "index.js")).href) : `"shem-under-test"`}`,
  `import * as WorkspaceRemote from ${forRun ? JSON.stringify(pathToFileURL(join(built, "WorkspaceRemote.js")).href) : `"shem-workspace-remote-under-test"`}`,
  forRun ? (runnable.cf ? `import * as CF from ${JSON.stringify(runnable.cf)}` : "const CF: any = {}") : `import * as CF from "shem-cloudflare-under-test"`,
  forRun ? (runnable.cl ? `import * as CL from ${JSON.stringify(runnable.cl)}` : "const CL: any = {}") : `import * as CL from "shem-cluster-under-test"`,
  forRun ? "const GO: any = {}" : `import * as GO from "shem-golem-under-test"`,
  `const Fd = Fn.define("optf", { argument: Schema.Number, result: Schema.Number })`,
  `const Fx = Fn.define("optx", { argument: Schema.Number, result: Schema.Number, error: Schema.String })`,
  `const Ping = Fn.define("optping", { argument: { n: Schema.Number }, result: Schema.Number })`,
  `const Ad = Actor.define("opta", { methods: { m: { result: Schema.Number } } })`,
  `const impl = Actor.implement(Ad)({ methods: { m: ({ succeed }) => [succeed(1)] } })`,
  `const fL = Fn.implement(Fd)((n) => Effect.succeed(n))`,
  `const fetchStub = (async () => new Response("{}")) as typeof fetch`,
  `const signer = async (_body: Uint8Array) => ({ "x-sig": "s" })`,
  `const queryStub: ClaudeAgent.QueryFunction = () => { throw new Error("unused") }`,
  `void [Fd, Fx, Ping, Ad, impl, fL, fetchStub, signer, queryStub, Layer, Schedule, Harness, Model, Http, WorkspaceRemote, CF, CL, GO, Timer]`,
  `export { Actor, Harness, Fn }`
]
const BATCH = 300
const parallel = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)))
const compileBatch = (dir: string, pre: (forRun: boolean) => ReadonlyArray<string>, programs: ReadonlyArray<{ readonly key: string; readonly text: string; readonly show: string }>) =>
  new Promise<ReadonlyArray<ReadonlyArray<string>>>((done, failed) => {
    mkdirSync(dir, { recursive: true })
    const head = pre(false)
    const lines = [...head]
    const at: Array<readonly [number, number]> = []
    for (const p of programs) { lines.push(`// ${p.show}`); const from = lines.length + 1; lines.push(...p.text.split("\n")); at.push([from, lines.length]) }
    const shemSrc = join(source, "src/shem"), effect = join(source, "node_modules/effect/dist")
    writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }))
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
      compilerOptions: {
        strict: true, target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", skipLibCheck: true, noEmit: true,
        types: ["node"], typeRoots: [join(source, "node_modules/@types")],
        paths: {
          "shem-under-test": [join(shemSrc, "index.ts")], shem: [join(shemSrc, "index.ts")], "shem/provider": [join(shemSrc, "Provider.ts")],
          "shem/meta": [join(shemSrc, "Meta.ts")], "shem/internal/*": [join(shemSrc, "internal/*.ts")],
          "shem-workspace-remote-under-test": [join(shemSrc, "WorkspaceRemote.ts")],
          "shem-cloudflare-under-test": [join(code, "shem-cloudflare/src/shem-cloudflare.ts")],
          "shem-golem-under-test": [join(code, "shem-golem/src/shem-golem.ts")],
          "shem-cluster-under-test": [join(code, "shem-cluster/src/shem-cluster.ts")],
          effect: [join(effect, "index.d.ts")], "effect/*": [join(effect, "*/index.d.ts"), join(effect, "*.d.ts")]
        }
      },
      files: ["programs.ts"]
    }, null, 2))
    writeFileSync(join(dir, "programs.ts"), lines.join("\n") + "\n")
    writeFileSync(join(dir, "programs.run.ts"), [...pre(true), ...lines.slice(head.length)].join("\n") + "\n")
    const child = spawn(tsc, ["-p", ".", "--pretty", "false"], { cwd: dir })
    let out = ""
    child.stdout.on("data", (d) => { out += d }); child.stderr.on("data", (d) => { out += d })
    child.on("error", failed)
    child.on("close", (status) => {
      const errors = at.map(() => [] as Array<string>)
      const stray: Array<string> = []
      for (const m of out.matchAll(/^([^\n(]+)\((\d+),\d+\): error (TS\d+: [^\n]*)/gm)) {
        const line = Number(m[2])
        const i = m[1]!.endsWith("programs.ts") ? at.findIndex(([a, b]) => line >= a && line <= b) : -1
        if (i < 0) stray.push(m[0]); else errors[i]!.push(`line ${line - at[i]![0] + 1}: ${m[3]!}`)
      }
      if (stray.length > 0 || (status !== 0 && errors.every((e) => e.length === 0))) failed(new Error(`errors outside the programs (in ${dir}):\n${(stray.length > 0 ? stray : [out.slice(0, 2000)]).slice(0, 10).join("\n")}`))
      else done(errors)
    })
  })

/** Bundle a provider's sources (esbuild, as its own build does) against the Shem under test, so its `host` runs here. */
const bundle = (dir: string, p: "cloudflare" | "cluster"): string | undefined => {
  const esbuild = join(code, "shem-cloudflare/node_modules/.bin/esbuild")
  if (!existsSync(esbuild)) return undefined
  const stub = join(dir, "cf-stub.mjs")
  writeFileSync(stub, "export class DurableObject { constructor(state, env) { this.ctx = state; this.env = env } }\nexport class WorkerEntrypoint {}\nexport const env = {}\n")
  // (their own dependencies, from their own folders)
  mkdirSync(join(dir, "node_modules"), { recursive: true })
  for (const [n, from] of [["@effect", "shem-cluster"]] as const) if (!existsSync(join(dir, "node_modules", n)) && existsSync(join(code, from, "node_modules", n))) symlinkSync(join(code, from, "node_modules", n), join(dir, "node_modules", n))
  // (`effect` itself the Shem's, one copy for both: this folder sits beside the suite's own node_modules only if linked)
  if (!existsSync(join(dir, "node_modules", "effect"))) symlinkSync(dirname(dirname(fileURLToPath(import.meta.resolve("effect")))), join(dir, "node_modules", "effect"))
  const out = join(dir, `${p}.mjs`)
  // (each of Shem's own modules a provider imports by its package path, `shem/internal/<name>` every one there is:
  // esbuild's alias for `shem` also takes any path under it, so one not named here became `index.js/internal/<name>`)
  const internal = readdirSync(join(built, "internal")).filter((f) => f.endsWith(".js")).map((f) => `--alias:shem/internal/${f.slice(0, -3)}=${join(built, "internal", f)}`)
  const r = spawnSync(esbuild, [join(code, `shem-${p}/src/shem-${p}.ts`), "--bundle", "--format=esm", "--platform=node", "--target=es2022", `--outfile=${out}`,
    `--alias:shem=${join(built, "index.js")}`, `--alias:shem/provider=${join(built, "Provider.js")}`, ...internal,
    `--alias:shem/meta=${join(built, "Meta.js")}`, `--alias:cloudflare:workers=${stub}`, "--external:effect", "--external:effect/*", `--external:${built}/*`, "--external:@effect/*", "--log-level=error"], { encoding: "utf8" })
  return r.status === 0 ? pathToFileURL(out).href : undefined
}

// ---------------------------------------------------------------- known causes

/** Root causes found and reported, in code this pass could not change (`Http.ts`, the providers' sources; regressions
 *  in test/adversarial109-policy.ts): each prints as a marked (`# TODO`) check, the rest of the property guarding all else. */
// (none left: the four found by pass 109's options suite, the HMAC helpers' values, Http.provider's, and Cloudflare's and
// Cluster's host values, are fixed; their regressions are hard checks in test/adversarial109-policy.ts)
const KNOWN: ReadonlyArray<{ readonly bucket: string; readonly note: string; readonly test: (group: string) => boolean }> = []

// ---------------------------------------------------------------- the pass

const caseRows = (): ReadonlyArray<Case> => {
  const r = rng(seedOf(`${seed}/options/sites`))
  const out: Array<Case> = []
  for (const s of sites) {
    const shapes = keyShape.shapes.filter((k) => (k !== "misspelled one level down" || s.nested) && (k !== "run-owned" || s.owned))
    // (every key, value and carrier of the site, each value's every representative; the other key shapes with every carrier)
    for (const k of s.keys) for (const v of values) for (const text of reps(k.kind, v)) for (const cr of carrier.shapes)
      // (a nested key or Cluster's http port is written inside its level: its carriers are the outer object's)
      out.push({ site: s, key: k, keyShape: "right", value: v, text, carrier: cr })
    for (const ks of shapes.filter((k) => k !== "right")) for (const cr of carrier.shapes) {
      const k = s.keys[Math.floor(r() * s.keys.length)]!
      out.push({ site: s, key: k, keyShape: ks, value: "valid", text: reps(k.kind, "valid")[0] ?? `"x"`, carrier: cr })
    }
  }
  return out
}

/** The tools and system prompt of a loop harness's first step, per options: what each option, and each default, says. */
const HPing = Fn.define("optsping", { argument: { n: Schema.Number }, result: Schema.Number })
const loopHonoured = async (): Promise<ReadonlyArray<string>> => {
  const ws = ["upload", "read", "write", "edit", "list", "exec"]
  const cases: ReadonlyArray<readonly [string, unknown, (tools: ReadonlyArray<string>, system: string) => string | undefined]> = [
    ["defaults", undefined, (t, sys) => ws.every((w) => t.includes(w)) && sys.includes("AGENTS-TEXT") ? undefined : "default: every workspace tool and AGENTS.md"],
    ["null as not given", { workspaceTools: null, tools: null, contextFiles: null, skills: null, maxSteps: null }, (t, sys) => ws.every((w) => t.includes(w)) && sys.includes("AGENTS-TEXT") ? undefined : "null reads as not given"],
    ["workspaceTools false", { workspaceTools: false }, (t) => ws.some((w) => t.includes(w)) ? "a workspace tool offered" : undefined],
    ["exclude read", { workspaceTools: { exclude: ["read"] } }, (t, sys) => t.includes("read") || !t.includes("write") ? "exclude: read offered, or write not" : sys.includes("AGENTS-TEXT") ? undefined : "context files read without the read tool"],
    ["contextFiles", { contextFiles: ["NOTES.md"] }, (_t, sys) => sys.includes("NOTES-TEXT") && !sys.includes("AGENTS-TEXT") ? undefined : "contextFiles: NOTES.md only"],
    ["contextFiles empty", { contextFiles: [] }, (_t, sys) => sys.includes("AGENTS-TEXT") ? "contextFiles []: AGENTS.md read" : undefined],
    ["skills", { skills: [{ name: "deploy", description: "ships it", path: "skills/deploy.md" }] }, (_t, sys) => sys.includes("deploy: ships it (skills/deploy.md)") ? undefined : "skills: listed"],
    ["tools", { tools: [HPing] }, (t) => t.includes("optsping") ? undefined : "tools: offered"]
  ]
  const out: Array<string> = []
  for (const [label, options, check] of cases) {
    let seen: { tools: ReadonlyArray<string>; system: string } | undefined
    const model = Model.scripted((a) => { seen ??= { tools: a.tools.map((t) => t.name), system: a.system ?? "" }; return { text: "done" } })
    const env = Layer.mergeAll(
      ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer)),
      ShemProvider.host((Harness.loop as (o?: unknown) => never)(options)).pipe(Layer.provide(Layer.mergeAll(model, Fn.implement(HPing)(({ n }) => Effect.succeed(n)))))
    ).pipe(Layer.provideMerge(ShemProvider.memory)) as unknown as Layer.Layer<never>
    const r = await Effect.runPromise(Effect.exit(Effect.gen(function* () {
      const w = yield* Actor.create(Workspace.Workspace)({ name: "opts" })
      yield* w.upload({ files: { "AGENTS.md": "AGENTS-TEXT", "NOTES.md": "NOTES-TEXT" } })
      const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: Actor.idOf(w) })
      yield* Ch.runDrain(h.prompt({ text: "go" }))
    }).pipe(Effect.provide(env), Effect.timeout("10 seconds")) as Effect.Effect<void, unknown>))
    if (r._tag === "Failure") { out.push(`${label}: the prompt failed: ${String(r.cause).slice(0, 200)}`); continue }
    const why = seen ? check(seen.tools, seen.system) : "no step"
    if (why) out.push(`${label}: ${why} (tools ${seen?.tools.join(",")}; system ${JSON.stringify(seen?.system.slice(0, 200))})`)
  }
  return out
}

export const optionsObjects = Effect.promise(async () => {
  const started = Date.now()
  const dir = process.env.SHEM_PROPERTY_SCRATCH
    ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), tempDir(join(process.env.SHEM_PROPERTY_SCRATCH, "options-sites-")))
    : tempDir(join(tmpdir(), "shem-options-sites-"))
  const runnable = { cf: bundle(dir, "cloudflare"), cl: bundle(dir, "cluster") }
  if (!runnable.cf || !runnable.cl) console.log(`# options objects: ${!runnable.cf ? "Cloudflare's" : ""}${!runnable.cf && !runnable.cl ? " and " : ""}${!runnable.cl ? "Cluster's" : ""} host could not be bundled: checked by the types only`)
  const cases = caseRows()
  const coverage = new Coverage("options objects", [site, keyShape, value, carrier])
  const programs = cases.map((c, i) => ({ ...programOf(c, i), show: show(c) }))
  const pre = preamble(runnable)
  const batches: Array<typeof programs> = []
  for (let i = 0; i < programs.length; i += BATCH) batches.push(programs.slice(i, i + BATCH))
  const results: Array<ReadonlyArray<ReadonlyArray<string>>> = new Array(batches.length)
  let next = 0
  await Promise.all(Array.from({ length: parallel }, async () => { while (next < batches.length) { const b = next++; results[b] = await compileBatch(join(dir, `b${b}`), pre, batches[b]!) } }))
  const errors = results.flat()
  const tscMs = Date.now() - started
  const modules: Record<string, any> = {}
  for (let b = 0; b < batches.length; b++) Object.assign(modules, await import(pathToFileURL(join(dir, `b${b}`, "programs.run.ts")).href))
  const groups = new Map<string, Array<string>>()
  const add = (g: string, d: string) => groups.set(g, [...(groups.get(g) ?? []), d])
  let typed = 0, ran = 0
  for (const [i, c] of cases.entries()) {
    coverage.saw({ site: c.site.name, key: c.keyShape, value: c.value, carrier: c.carrier })
    const accepted = errors[i]!.length === 0
    const want = typesTake(c)
    typed++
    if (accepted !== want) add(`types: ${c.site.name} ${want ? "refuses" : "accepts"} ${c.keyShape === "right" ? `${c.key.key} ${c.value}` : c.keyShape}`, `${show(c)}\n    tsc: ${accepted ? "accepted" : errors[i]![0]}`)
    if (c.site.typesOnly || (c.site.provider === "cloudflare" && !runnable.cf) || (c.site.provider === "cluster" && !runnable.cl)) continue
    ran++
    let threw: string | undefined
    try { modules[`o${i}`]()() } catch (e) { threw = e instanceof Error ? e.message : String(e) }
    const takes = runTakes(c)
    const { names } = entries(c)
    if (takes && threw !== undefined) add(`run: ${c.site.name} refuses ${c.keyShape === "right" ? `${c.key.key} ${c.value}` : c.keyShape}`, `${show(c)}\n    threw: ${threw.slice(0, 200)}`)
    else if (!takes && threw === undefined) add(`run: ${c.site.name} takes ${c.keyShape === "right" ? `${c.key.key} ${c.value}` : c.keyShape}`, `${show(c)}`)
    else if (!takes && threw !== undefined && !threw.includes(names)) add(`run: ${c.site.name} refuses ${c.keyShape === "right" ? `${c.key.key} ${c.value}` : c.keyShape} without naming ${names}`, `${show(c)}\n    threw: ${threw.slice(0, 200)}`)
  }
  // honoured: an HMAC signature made with valid options verifies with them, and not with another secret
  const { Http } = await import(pathToFileURL(join(built, "index.js")).href)
  const body = new TextEncoder().encode(`{"n":1}`)
  for (const prefix of [undefined, "", "sha256="]) {
    const o = { header: "x-signature", secret: "s3cret", ...(prefix === undefined ? {} : { prefix }) }
    const headers = await Http.signHmacSha256(o)(body)
    const req = new Request("http://x/", { method: "POST", headers, body })
    const okSame = await Effect.runPromise(Http.hmacSha256(o)(req, body))
    const okOther = await Effect.runPromise(Http.hmacSha256({ ...o, secret: "other" })(req, body))
    if (!okSame || okOther) add("honoured: an HMAC signature verifies with the options it was made with, and only those", `prefix ${JSON.stringify(prefix)}: same ${okSame}, another secret ${okOther}`)
  }
  // honoured: a loop harness's options decide its first step (the tools offered, the system prompt), defaults applied
  for (const h of await loopHonoured()) add("honoured: a loop harness's options (and their defaults) decide its first step", h)
  coverage.report()
  const name = "options objects: tsc takes exactly the documented keys and value types; the run time refuses every unknown key and unusable value (naming it), takes the rest, and honours them"
  const unknown = [...groups].filter(([g]) => !KNOWN.some((k) => k.test(g)))
  if (unknown.length === 0) console.log(`ok - ${name} (every declared shape: ${cases.length} cases, ${ran} run)`)
  else { markFailed(); console.log(`not ok - ${name}\n  ${unknown.map(([g, ds]) => `${g} (${ds.length})\n    e.g. ${ds[0]!.split("\n").join("\n    ")}`).join("\n  ")}`) }
  for (const k of KNOWN) {
    const met = [...groups].filter(([g]) => k.test(g))
    if (met.length === 0) console.log(`ok - ${name} [${k.bucket}] # TODO known, not met in these runs (once fixed, remove the mark)`)
    else console.log(`not ok - ${name} [${k.bucket}] # TODO known: ${k.note}\n  ${met.length} group(s): ${met.slice(0, 6).map(([g, ds]) => `${g} (${ds.length}), e.g. ${ds[0]!.split("\n")[0]}`).join("\n  ")}`)
  }
  if (debug) console.error(`# options objects in ${dir}`)
  console.log(`# options objects: ${cases.length} programs compiled in ${tscMs} ms (${batches.length} batches), ${typed} type verdicts, ${ran} run; ${Date.now() - started} ms`)
})
