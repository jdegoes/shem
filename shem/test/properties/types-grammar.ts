/**
 * Property suite: the type grammar. Generated TypeScript programs over
 * Shem's API, checked by the compiler (the type oracle) and, where a program
 * runs, by `TestRuntime` or memory (the run-time oracle). The type-level
 * patterns of decisions 183-284 (scratch analysis, proposals A1-A4):
 *
 * - A4, context validity (with argument optionality): a handler placed in
 *   one node kind (the actor, an invocation, a request, a mode) and turn
 *   (a one-turn method, start, response, ended, emitted, received, stop)
 *   does one operation (emit, succeed, fail, a request of a call, enter,
 *   trigger, interrupt, send, the `...For` forms, a self-trigger), with an
 *   argument given, left out or
 *   undefined, over signatures whose parts are numbers, void, undefined,
 *   never, null, unknown or unions of them. Each program is compiled, then
 *   built and run on `TestRuntime` twice, with the operation and without
 *   it (a stop handler is also reached the other way: by an
 *   interruption, a linked call's end, a mode replaced). The run time
 *   refuses it (the build throws, or a defect is new), takes it (the trace
 *   changes: the client's inbox, function calls, defects, nodes) or ignores
 *   it. tsc must accept exactly what the run time takes and the guide's
 *   rules allow (`a4Rule`: values of their part's type; `succeed` and the
 *   like left out only for a void member; arguments left out where voidish
 *   or with a void member; a node's own handles only). Accepted but refused
 *   is a hole; refused but taken (and allowed), an over-refusal; accepted
 *   but ignored, an operation offered where it is meaningless.
 * - A1, union distribution: actor and function definitions differing on
 *   one axis (argument, result, constructor, method set, streaming, error,
 *   name), and slots (`c ? Call.one(G) : Call.many(G)`, linked, optional,
 *   `Call.one(c ? G : H)`), at a position (clients, constructors,
 *   messages, fromId, Invocation.attach, tools, TestRuntime, handlers'
 *   triggers, provider evidence, slots' requests, triggers, startWith and
 *   handlers). A union is
 *   accepted only if each member is accepted alone (a void member takes
 *   any value, decision 245; a handler table needs one member to have the
 *   slot); a union provides no evidence; an accepted program that runs is
 *   run on each choice.
 * - A2, generic abstraction: each A1 function position lifted into a helper
 *   generic over the signature (its argument a parameter), used at once at
 *   the same types: the verdict must not change, and a refusal must never
 *   be laundered.
 * - A3, identity and forgery: implementations, definitions, ids and handles
 *   mutated (spread, relabelled, assigned, renamed, written out, a bare id):
 *   tsc refuses the mutant, or the run time treats it as the original.
 *
 * Disagreements the guide or the decisions document are counted as limits;
 * root causes already found (regressions in test/adversarial-gen-types.ts)
 * are checked on their own, marked `# TODO` (as `common.ts` marks them), so
 * the rest of each property still guards everything else.
 *
 * Programs are written to a scratch folder (`SHEM_PROPERTY_SCRATCH`, or a
 * fresh one under the system's temporary folder), compiled in batches by
 * `tsc --noEmit` against Shem's sources (`src/`), a few at once, and run
 * by Node, which strips their types (Node 22.6 or later), against the Shem
 * this suite was built with. `SHEM_SOURCE` names the `code/shem` folder
 * whose sources are compiled (default: three levels above this file, as
 * from `dist/test/properties`); `SHEM_TYPES_ONLY` runs one property (`A4`,
 * `A1` with A2, `A3`); `SHEM_TYPES_A3_CODES=1` compiles A3's programs and
 * prints each one's diagnostics, judging nothing (the measurement its table
 * of expected diagnostics is written from; `SHEM_TYPES_A3_MUTATION=<m>`
 * measures only that mutation's cases); `SHEM_TYPES_BATCH` sets the programs per tsc run;
 * `SHEM_PROPERTY_RUNS` and `SHEM_PROPERTY_SEED` the size and the seed.
 */
import { Effect } from "effect"
import { spawn } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { markFailed, seed } from "./common.js"
import { combinations, Coverage, dimension, pairwise, rng, seedOf } from "./shapes.js"
import type { Dimension, Row } from "./shapes.js"
import { tempDir } from "../temp.js"

const here = dirname(fileURLToPath(import.meta.url))
const source = process.env.SHEM_SOURCE ?? resolve(here, "../../..")
const code = resolve(source, "..")
const tsc = join(source, "node_modules/.bin/tsc")
/** The Shem a generated program runs against: the one built beside this suite. */
const shemUrl = pathToFileURL(resolve(here, "../../src/shem/index.js")).href
const effectUrl = import.meta.resolve("effect")
const debug = process.env.SHEM_PROPERTY_DEBUG !== undefined
/** One property only (`A4`, `A1`, ...), for a quicker look. */
const only = process.env.SHEM_TYPES_ONLY

let failures = 0
/** The summary's totals: programs compiled, cases judged, agreeing, and at documented limits. */
const totals = { programs: 0, cases: 0, agree: 0, limits: 0, disagree: 0 }
const ok = (name: string) => console.log(`ok - ${name}`)
const notOk = (name: string, detail: string) => { failures++; console.log(`not ok - ${name}\n  ${detail.split("\n").join("\n  ")}`) }
/** A harness error: no verdict could be given (ticket 114); the file exits 2. */
let harness = false
const harnessError = (name: string, detail: string) => { harness = true; console.log(`harness error - ${name}\n  ${detail.split("\n").join("\n  ")}`) }

// ---------------------------------------------------------------- the oracles' plumbing

/** One generated program: its declarations (TypeScript, a block exporting a builder), and a description. */
interface Program { readonly key: string; readonly text: string; readonly show: string }

const scratch = () => process.env.SHEM_PROPERTY_SCRATCH
  ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), tempDir(join(process.env.SHEM_PROPERTY_SCRATCH, "types-grammar-")))
  : tempDir(join(tmpdir(), "shem-types-grammar-"))

const preamble = [
  `import { Effect, Layer, Schema } from "effect"`,
  `import { Actor, Call, Fn, Http, Invocation, Method, Mode, ShemProvider, TestRuntime, Timer } from "shem-under-test"`,
  // (each provider's host, a union position: compiled from its sources, never run)
  `import * as CF from "shem-cloudflare-under-test"`,
  `import * as GO from "shem-golem-under-test"`,
  `import * as CL from "shem-cluster-under-test"`,
  `void [CF, GO, CL, Http, Timer, Mode]`,
  `export { Actor, Call, Fn, Invocation, Method, Mode, ShemProvider, TestRuntime, Schema }`
]

/** Programs per tsc run: a few hundred keep each run's memory and time in bounds. */
const BATCH = Number(process.env.SHEM_TYPES_BATCH) > 0 ? Number(process.env.SHEM_TYPES_BATCH) : 250
const parallel = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)))

/** Compile one batch in its own folder: each program's errors. */
const compileBatch = (dir: string, programs: ReadonlyArray<Program>): Promise<ReadonlyArray<ReadonlyArray<string>>> => {
  mkdirSync(dir, { recursive: true })
  const lines = [...preamble]
  const at: Array<readonly [number, number]> = []
  for (const p of programs) {
    lines.push(`// ${p.show.split("\n").join(" ")}`)
    const from = lines.length + 1
    lines.push(...p.text.split("\n"))
    at.push([from, lines.length])
  }
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }))
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      strict: true, target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", skipLibCheck: true, noEmit: true,
      types: ["node"], typeRoots: [join(source, "node_modules/@types")],
      paths: {
        "shem-under-test": [join(source, "src/shem/index.ts")], shem: [join(source, "src/shem/index.ts")], "shem/provider": [join(source, "src/shem/Provider.ts")],
        "shem/meta": [join(source, "src/shem/Meta.ts")], "shem/internal/*": [join(source, "src/shem/internal/*.ts")],
        "shem-cloudflare-under-test": [join(code, "shem-cloudflare/src/shem-cloudflare.ts")],
        "shem-golem-under-test": [join(code, "shem-golem/src/shem-golem.ts")],
        "shem-cluster-under-test": [join(code, "shem-cluster/src/shem-cluster.ts")],
        effect: [join(source, "node_modules/effect/dist/index.d.ts")], "effect/*": [join(source, "node_modules/effect/dist/*/index.d.ts"), join(source, "node_modules/effect/dist/*.d.ts")]
      }
    },
    files: ["programs.ts"]
  }, null, 2))
  writeFileSync(join(dir, "programs.ts"), lines.join("\n") + "\n")
  // (the copy Node runs: the same text, importing the Shem built beside this suite)
  writeFileSync(join(dir, "programs.run.ts"), lines.join("\n").replace(`"shem-under-test"`, JSON.stringify(shemUrl)).replace(`from "effect"`, `from ${JSON.stringify(effectUrl)}`)
    .replace(/^import \* as (CF|GO|CL) from "[^"]+"$/gm, "const $1: any = {}") + "\n")
  return new Promise((done, failed) => {
    const child = spawn(tsc, ["-p", ".", "--pretty", "false"], { cwd: dir })
    let out = ""
    child.stdout.on("data", (d) => { out += d })
    child.stderr.on("data", (d) => { out += d })
    child.on("error", failed)
    child.on("close", (status) => {
      const errors = at.map(() => [] as Array<string>)
      const stray: Array<string> = []
      for (const m of out.matchAll(/^([^\n(]+)\((\d+),(\d+)\): error (TS\d+: [^\n]*)/gm)) {
        const line = Number(m[2])
        const i = m[1]!.endsWith("programs.ts") ? at.findIndex(([a, b]) => line >= a && line <= b) : -1
        // (the column kept: A3 checks a mutant's own refusal is at the mutated expression, ticket 114)
        if (i < 0) stray.push(m[0]); else errors[i]!.push(`line ${line - at[i]![0] + 1}, column ${m[3]!}: ${m[4]!}`)
      }
      if (stray.length > 0 || (status !== 0 && errors.every((e) => e.length === 0))) failed(new Error(`the type oracle's file has errors outside its programs (in ${dir}):\n${(stray.length > 0 ? stray : [out.slice(0, 2000)]).slice(0, 10).join("\n")}`))
      else done(errors)
    })
  })
}

/** Compile the programs in batches (a few at once): each program's errors (none: accepted), and the modules to run. */
const compile = (dir: string, name: string, programs: ReadonlyArray<Program>) => Effect.promise(async () => {
  const started = Date.now()
  totals.programs += programs.length
  const batches: Array<ReadonlyArray<Program>> = []
  for (let i = 0; i < programs.length; i += BATCH) batches.push(programs.slice(i, i + BATCH))
  const results: Array<ReadonlyArray<ReadonlyArray<string>>> = new Array(batches.length)
  let next = 0
  await Promise.all(Array.from({ length: parallel }, async () => {
    while (next < batches.length) { const b = next++; results[b] = await compileBatch(join(dir, `${name}-${b}`), batches[b]!) }
  }))
  const modules: Record<string, any> = {}
  for (let b = 0; b < batches.length; b++) Object.assign(modules, await import(pathToFileURL(join(dir, `${name}-${b}`, "programs.run.ts")).href))
  return { errors: results.flat(), modules, ms: Date.now() - started, batches: batches.length }
})

// ---------------------------------------------------------------- the trace a run leaves

/** What a run on `TestRuntime` shows: the client's inbox, the function calls made, the defects, the actors' nodes. */
interface Trace { readonly inbox: ReadonlyArray<string>; readonly calls: ReadonlyArray<string>; readonly defects: ReadonlyArray<string>; readonly paths: ReadonlyArray<string>; readonly dropped: ReadonlyArray<string> }
/** Handle ids and created keys are fresh per run: each is renamed by its first appearance. */
const normalizer = () => {
  const seen = new Map<string, string>()
  return (s: string) => s.replace(/\b(i-[0-9a-f-]{8,}|create:[0-9a-f-]{8,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/g, (x) => {
    if (!seen.has(x)) seen.set(x, `#${seen.size}`)
    return seen.get(x)!
  })
}
const traceOf = (rt: any, calls: ReadonlyArray<unknown>): Trace => {
  const n = normalizer()
  let paths: Array<string> = []
  try { paths = (rt.ids() as Array<any>).flatMap((id) => (rt.paths(id) as Array<string>).map((p) => `${id.actor}:${p}`)).map(n) } catch { paths = ["(unreadable)"] }
  return {
    inbox: (rt.inbox as Array<string>).map(n), calls: calls.map((c) => JSON.stringify(c) ?? "undefined"),
    defects: (rt.defects as Array<string>).map(n), paths, dropped: (rt.dropped as Array<string>).map(n)
  }
}
type Verdict =
  | { readonly k: "refused"; readonly how: string }
  | { readonly k: "taken"; readonly how: string }
  | { readonly k: "ignored" }

// ================================================================ A4: context validity

/** A part of a signature, as its Schema. `absent`: the key left out (void for a result, nothing for an argument). */
type Part = "absent" | "number" | "void" | "undefined" | "numOrUndef" | "voidOrNum" | "never" | "null" | "unknown"
const parts: ReadonlyArray<Part> = ["number", "absent", "void", "undefined", "numOrUndef", "voidOrNum", "never", "null", "unknown"]
const schemaOf = (p: Part): string => ({
  absent: "Schema.Void", number: "Schema.Number", void: "Schema.Void", undefined: "Schema.Undefined",
  numOrUndef: "Schema.Union([Schema.Number, Schema.Undefined])", voidOrNum: "Schema.Union([Schema.Number, Schema.Void])",
  never: "Schema.Never", null: "Schema.Null", unknown: "Schema.Unknown"
})[p]
/** A value of a part's type (of number where it has none, so the program is wrong there). */
const valueOf = (p: Part): string => p === "void" || p === "undefined" || p === "absent" ? "undefined" : p === "null" ? "null" : "1"

type Ctx =
  | "actor.method" | "actor.start" | "actor.response" | "actor.ended" | "actor.emitted" | "actor.stop"
  | "inv.start" | "inv.response" | "inv.received" | "inv.emitted" | "inv.stop.interrupt" | "inv.stop.linked"
  | "req.start" | "req.response" | "req.received" | "req.emitted" | "req.stop.interrupt" | "req.stop.linked"
  | "mode.start" | "mode.response" | "mode.emitted" | "mode.stop.replaced" | "mode.stop.linked"
const ctxs: ReadonlyArray<Ctx> = [
  "actor.method", "actor.start", "actor.response", "actor.ended", "actor.emitted", "actor.stop", "inv.start", "inv.response", "inv.received",
  "inv.emitted", "inv.stop.interrupt", "inv.stop.linked", "req.start", "req.response", "req.received", "req.emitted",
  "req.stop.interrupt", "req.stop.linked", "mode.start", "mode.response", "mode.emitted", "mode.stop.replaced", "mode.stop.linked"
]
type Op =
  | "succeed" | "succeedNone" | "succeedUndefined" | "fail" | "emit" | "emitNone"
  | "call" | "callNone" | "request" | "requestNone" | "trigger" | "enter" | "enterNone"
  | "interruptCaller" | "interruptCallee" | "emitForCaller" | "succeedForCaller" | "failForCaller" | "send"
  | "succeedForServing" | "interruptServing" | "selfCall" | "failNone" | "sleep" | "sleepNone"
const opsList: ReadonlyArray<Op> = [
  "succeed", "succeedNone", "succeedUndefined", "fail", "emit", "emitNone", "call", "callNone", "request", "requestNone", "trigger",
  "enter", "enterNone", "interruptCaller", "interruptCallee", "emitForCaller", "succeedForCaller", "failForCaller", "send",
  "succeedForServing", "interruptServing", "selfCall", "failNone", "sleep", "sleepNone"
]
/** How the called call's key is spelled: plain, a numeric-looking string, a constant's (computed), and a pattern
 *  record spread among literal keys (decision 289's key shapes; since decision 313 a calls record's keys are string
 *  literals, so a number key or a pattern is refused wherever it is given, `types-slots.ts`, `literal-only`). */
type ChildKey = "plain" | "01" | "constant" | "pattern spread"
const childKeys: ReadonlyArray<ChildKey> = ["plain", "01", "constant", "pattern spread"]
/** The called call's entry in a calls record, and the key a request names. */
const childOf = (k: ChildKey): { readonly entry: string; readonly key: string } => ({
  plain: { entry: "c: Call.one(F)", key: `"c"` }, "01": { entry: `"01": Call.one(F)`, key: `"01"` },
  constant: { entry: "[E.C]: Call.one(F)", key: "E.C" },
  // (a pattern-keyed record spread among other keys: TypeScript drops a spread's index signatures, the guide's limit)
  "pattern spread": { entry: "...pat(Call.one(F))", key: `"c1"` }
})[k]
/** One A4 case: where the handler is, what it does, the node's own signature (its result, error, elements), and the
 *  argument part of what it calls or enters. */
interface A4 {
  readonly ctx: Ctx; readonly op: Op
  readonly result: Part; readonly error: boolean; readonly emits: boolean; readonly receives: boolean
  readonly arg: Part; readonly childKey: ChildKey
}
const showA4 = (c: A4) => `A4 ${c.ctx} ${c.op} (result ${c.result}${c.error ? ", error" : ""}${c.emits ? ", emits" : ""}${c.receives ? ", receives" : ""}; called argument ${c.arg}; child key ${c.childKey})`
/** A4's dimensions, as declared shapes (decision 289): every pair of them is generated. */
const a4Dims = {
  ctx: dimension("context", ctxs), op: dimension("op", opsList), result: dimension("result", parts), error: dimension("error", ["no", "yes"] as const),
  emits: dimension("emits", ["no", "yes"] as const), receives: dimension("receives", ["no", "yes"] as const), arg: dimension("argument", parts),
  childKey: dimension("child key", childKeys)
}
const a4Case = (r: Row): A4 => ({ ctx: r["context"] as Ctx, op: r["op"] as Op, result: r["result"] as Part, error: r["error"] === "yes", emits: r["emits"] === "yes",
  receives: r["receives"] === "yes", arg: r["argument"] as Part, childKey: r["child key"] as ChildKey })
const nodeOf = (c: Ctx) => c.slice(0, c.indexOf(".")) as "actor" | "inv" | "req" | "mode"

/** The operation's text (an array of outputs), in a handler whose context is `cx`. Since decision 373 a request names
 *  the call it starts (`request.<call>`): `call` spells it by the key as written (`cx.request["01"]`, `cx.request[E.C]`),
 *  `request` by property where the key allows (`cx.request.c`); a sleep is the request of the `z` call. Since decision
 *  380 a trigger names its call as a request does: `trigger` sends to the called call (`cx.trigger.c`) and hears nothing
 *  back, and `selfCall` triggers the actor's own `hold` through the call `h` declaring it (`cx.trigger.h(…, cx.self)`). */
const opText = (c: A4): string => {
  const own = nodeOf(c.ctx) === "actor" && c.ctx !== "actor.method" ? "1" : valueOf(c.result)
  const arg = valueOf(c.arg)
  const key = childOf(c.childKey).key
  const prop = c.childKey === "plain" ? `cx.request.c` : `cx.request[${key}]`
  const fire = c.childKey === "plain" ? `cx.trigger.c` : `cx.trigger[${key}]`
  switch (c.op) {
    case "succeed": return `[cx.succeed(${own})]`
    case "succeedNone": return `[cx.succeed()]`
    case "succeedUndefined": return `[cx.succeed(undefined)]`
    case "fail": return `[cx.fail("e")]`
    case "emit": return `[cx.emit(1)]`
    case "emitNone": return `[cx.emit()]`
    case "call": return `[cx.request[${key}](${arg})]`
    case "callNone": return `[cx.request[${key}]()]`
    case "sleep": return `[cx.request.z({ millis: 1 })]`
    case "sleepNone": return `[cx.request.z()]`
    case "request": return `[${prop}(${arg})]`
    case "requestNone": return `[${prop}()]`
    case "trigger": return `[${fire}(${arg})]`
    case "enter": return `[cx.enter("a", ${arg})]`
    case "enterNone": return `[cx.enter("a")]`
    case "interruptCaller": return `[cx.interrupt(cx.caller)]`
    case "interruptCallee": return `[cx.interrupt(cx.callee)]`
    case "emitForCaller": return `[cx.emitFor(cx.caller, 1)]`
    case "succeedForCaller": return `[cx.succeedFor(cx.caller, ${own})]`
    case "failForCaller": return `[cx.failFor(cx.caller, "e")]`
    case "failNone": return `[cx.fail()]`
    case "send": return `[cx.send(cx.callee, 1)]`
    case "succeedForServing": return `Object.values(cx.serving.hold).map((h) => cx.succeedFor(h, 7))`
    case "interruptServing": return `Object.values(cx.serving.hold).map((h) => cx.interrupt(h))`
    case "selfCall": return `[cx.trigger.h(undefined, cx.self)]`
  }
}

/** Whether a part's type has a void member (a parameter so typed may be left out: TypeScript's rule). */
const voidMember = (p: Part) => p === "absent" || p === "void" || p === "voidOrNum"
/** Whether a part is voidish (Shem's `Voidish`: void or undefined, an argument that may be left out, `ArgsOf`). */
const voidish = (p: Part) => p === "absent" || p === "void" || p === "undefined"
/** Whether a part's type has undefined (a value written out as `undefined` fits it). */
const hasUndefined = (p: Part) => voidMember(p) || p === "undefined" || p === "numOrUndef" || p === "unknown"
/** Whether a part's type has the value `valueOf(p)` gives (none for never). */
const hasValue = (p: Part) => p !== "never"

/**
 * The rules the guide states independently of what a run shows: a value must
 * be of its part's type; `succeed`, `fail`, `emit` and the `...For` forms
 * take their value unconditionally, so it is left out only where its type
 * has a void member (decisions 212, 254: "`undefined` alone still does
 * not"); a call's, request's or mode's argument is left out where it is
 * voidish or has a void member (`ArgsOf`, `ArgsAll`, `ModeArgs`, decision
 * 255); a node has only its own handles (`caller`: an invocation, `callee`:
 * a request; `succeed` at the actor itself is refused); `serving` is the
 * actor's. Why a case breaks them, or undefined.
 */
/** A rule of the program's skeleton, whatever its operation (its control is refused too): the actor's own stopping turn
 *  (it never runs: refused, by the types or when built). */
const skeletonRule = (c: A4): string | undefined =>
  c.ctx === "actor.stop" ? "an actor has no stopping turn" : undefined
const a4Rule = (c: A4): string | undefined => {
  const skeleton = skeletonRule(c)
  if (skeleton !== undefined) return skeleton
  // (a one-turn method's emit, succeed, fail and caller act on that method's invocation, `TurnOps`)
  const node = c.ctx === "actor.method" ? "inv" : nodeOf(c.ctx)
  const emits = node !== "actor" && c.emits
  switch (c.op) {
    case "succeed": return node === "actor" ? "succeed at the actor" : hasValue(c.result) ? undefined : "a result typed never"
    case "succeedNone": return node === "actor" ? "succeed at the actor" : voidMember(c.result) ? undefined : "a result left out without a void member"
    case "succeedUndefined": return node === "actor" ? "succeed at the actor" : hasUndefined(c.result) ? undefined : "undefined for a result without it"
    case "fail": return node === "actor" || node === "mode" || !c.error ? "fail where no error is declared" : undefined
    case "failNone": return "an error left out"
    case "emit": return emits ? undefined : "emit where nothing is emitted"
    case "emitNone": return "an element left out"
    case "call": case "request": case "trigger": case "enter": return hasValue(c.arg) ? undefined : "an argument typed never"
    case "callNone": case "requestNone": case "enterNone": return voidish(c.arg) || voidMember(c.arg) ? undefined : "an argument left out that is neither voidish nor has a void member"
    case "interruptCaller": return node === "inv" ? undefined : "no caller"
    case "emitForCaller": return node !== "inv" ? "no caller" : c.emits ? undefined : "emit where nothing is yielded"
    case "succeedForCaller": return node !== "inv" ? "no caller" : hasValue(c.result) ? undefined : "a result typed never"
    case "failForCaller": return node !== "inv" ? "no caller" : c.error ? undefined : "fail where no error is declared"
    case "interruptCallee": return node === "req" ? undefined : "no callee"
    case "send": return node !== "req" ? "no callee" : c.receives ? undefined : "send where nothing is received"
    case "succeedForServing": case "interruptServing": return nodeOf(c.ctx) === "actor" ? undefined : "serving is the actor's"
    case "selfCall": return undefined
    case "sleep": return undefined
    case "sleepNone": return "a sleep's argument ({ millis }) left out"
  }
}

/** The program of a case: a builder `(W) => { P, Q, impls }`, the operation done only when W. */
const a4Program = (c: A4, i: number, tag: "" | "c" | "s" = ""): Program => {
  const control = tag === "c"
  const name = `a4n${i}${tag}`
  const fnArg = c.arg === "absent" ? "" : `argument: ${schemaOf(c.arg)}, `
  const sig = (base: string) => `{ ${base}${c.result === "absent" ? "" : `result: ${schemaOf(c.result)}, `}${c.error ? `error: Schema.Literal("e"), ` : ""}${c.emits ? "emits: Schema.Number, " : ""}${c.receives ? "receives: Schema.Number, " : ""}}`
  const op = control ? "[]" : opText(c)
  const OP = `...(W ? ${op} : [])`
  // (a node's calls: the called one under the case's key, K, a sleep, and the actor's own hold, which a self-trigger
  // names; and its modes: one, entered with the argument)
  const CALLS = `${childOf(c.childKey).entry}, k: Call.one(K), z: Call.one(Timer.Sleep), h: Call.one(P.methods.hold)`
  const MODES = `modes: { a: ${c.arg === "absent" ? "Schema.Void" : schemaOf(c.arg)} }`
  // (a node's parts: its calls (and more), its startWith if any, its modes, its handlers)
  const node_ = (calls: string, on: string, startWith = "") => `calls: KIDS({ ${calls} }), ${startWith}${MODES}, on: { ${on} }`
  // (an emitting call, for the emitted contexts: Y's method emits one element, then stays open)
  const YS = ", ys: Call.one(Y.methods.s)"
  const callYs = `cx.request.ys(1, Actor.idFor(Y)())`
  const node = nodeOf(c.ctx)
  const forward = node === "req" || node === "mode"
  const goSig = forward ? `{ argument: Schema.Number, result: Schema.String, emits: Schema.String }` : sig("argument: Schema.Number, ")
  const lines: Array<string> = [
    `export const ${name} = (W: boolean) => {`,
    `  const F = Fn.define("${name}f", { ${fnArg}result: Schema.Number })`,
    // (what the program's own scaffolding calls: always a number)
    `  const K = Fn.define("${name}k", { argument: Schema.Number, result: Schema.Number })`,
    `  const P = Actor.define("${name}", { methods: { go: ${goSig}, poke: {}, hold: { result: Schema.Number } } })`,
    `  const Y = Actor.define("${name}y", { methods: { s: { argument: Schema.Number, result: Schema.Number, emits: Schema.Number } } })`,
    `  const y = Actor.implement(Y)({ methods: { s: Method.implement(Y.methods.s)({ on: { start: (cx) => [cx.emit(1)] } }) } })`,
    `  const E = { C: "c" } as const`,
    "  const pat = <S,>(s: S): Record<`c${string}`, S> => ({ c1: s })",
    `  const KIDS = <T,>(t: T) => t`,
    `  void [E, pat]`
  ]
  // (the actor's own parts; `go` as the context needs it)
  let root = "", go = "Method.implement(P.methods.go)({})", extra = "", rootCalls = CALLS
  const hold = `hold: Method.implement(P.methods.hold)({})`
  const poke = `poke: (cx) => [cx.request.k(3)]`
  const inv = (calls: string, on: string, startWith = "") => `Method.implement(P.methods.go)({ ${node_(calls, on, startWith)} })`
  switch (c.ctx) {
    case "actor.method": go = `(cx) => [${OP}]`; break
    case "actor.start": root = `on: { start: (cx) => [${OP}] }, `; break
    case "actor.response": root = `on: { start: (cx) => [cx.request.k(3)], response: { k: (cx) => [${OP}] } }, `; break
    case "actor.ended": root = `on: { ended: { go: (cx) => [${OP}] } }, `; break
    case "actor.emitted": root = `on: { start: (cx) => [${callYs}], emitted: { ys: (cx) => [${OP}] } }, `; rootCalls = `${CALLS}${YS}`; break
    case "actor.stop": root = `on: { stop: (cx) => [${OP}] }, `; break
    case "inv.emitted": go = inv(`${CALLS}${YS}`, `start: (cx) => [${callYs}], emitted: { ys: (cx) => [${OP}] }`); break
    case "inv.start": go = inv(CALLS, `start: (cx) => [${OP}]`); break
    case "inv.response": go = inv(CALLS, `start: (cx) => [cx.request.k(3)], response: { k: (cx) => [${OP}] }`); break
    case "inv.received": go = inv(CALLS, `received: (cx) => [${OP}]`); break
    case "inv.stop.interrupt": go = inv(CALLS, `stop: (cx) => [${OP}]`); break
    case "inv.stop.linked": go = inv(`${CALLS}, l: Call.linked(K)`, `stop: (cx) => [${OP}]`, `startWith: { l: () => 3 }, `); break
    default: {
      // a request (to Q's method, which never ends by itself) or a mode, under an invocation that forwards what it hears
      // (for a request's received turn, Q's method emits an element when it starts, if it emits)
      const qEmits = c.ctx === "req.received" && c.emits ? "start: (cx) => [cx.emit(1)], " : ""
      const qOn = `${qEmits}${c.receives ? `received: (cx) => [cx.request.k(9)]` : ""}`
      extra = `  const Q = Actor.define("${name}q", { methods: { m: ${sig("argument: Schema.Number, ")} } })\n  const q = Actor.implement(Q)({ methods: { m: Method.implement(Q.methods.m)(${qOn ? `{ ${c.receives ? "calls: { k: Call.one(K) }, " : ""}on: { ${qOn} } }` : "{}"}) } })`
      const emitOpt = c.emits ? "emit: Schema.Number, " : ""
      const emitted = c.ctx === "req.emitted" || c.ctx === "mode.emitted"
      const own =
        c.ctx === "req.start" || c.ctx === "mode.start" ? `start: (cx) => [${OP}]`
        : c.ctx === "req.response" || c.ctx === "mode.response" ? `start: (cx) => [cx.request.k(3)], response: { k: (cx) => [${OP}] }`
        : emitted ? `start: (cx) => [${callYs}], emitted: { ys: (cx) => [${OP}] }`
        : c.ctx === "req.received" ? `received: (cx) => [${OP}]`
        : `stop: (cx) => [${OP}]`
      const linked = c.ctx.endsWith(".linked")
      const inner = node_(`${CALLS}${emitted ? YS : ""}${linked ? ", l: Call.linked(K)" : ""}`, own, linked ? `startWith: { l: () => 3 }, ` : "")
      const fwd = c.emits ? `, emitted: { ${node === "req" ? "r" : "a"}: (cx) => [cx.emit(JSON.stringify(cx.element) ?? "undefined")] }` : ""
      if (node === "req") {
        go = `Method.implement(P.methods.go)({ calls: { r: Call.one(Call.handled(Q.methods.m, { ${emitOpt}${inner} })) }, `
          + `on: { start: (cx) => [cx.request.r(1, Actor.idFor(Q)())], response: { r: (cx) => [cx.succeed(JSON.stringify(cx.response))] }${fwd} } })`
      } else {
        const resultOpt = c.result === "absent" ? "" : `result: ${schemaOf(c.result)}, `
        const replaced = c.ctx === "mode.stop.replaced"
        const doneA = `a: (cx) => [cx.succeed(JSON.stringify(cx.response))]`
        go = `Method.implement(P.methods.go)({ calls: { k: Call.one(K) }, modes: { a: Mode.make({ ${resultOpt}${emitOpt}${inner} }), z: Schema.Number }, `
          + `on: { start: (cx) => [cx.enter("a")${replaced ? `, cx.request.k(3)` : ""}], response: { ${doneA}${replaced ? `, k: (cx) => [cx.enter("z", 2)]` : ""} }${fwd} } })`
      }
    }
  }
  if (extra) lines.push(extra)
  lines.push(`  const p = Actor.implement(P)({ ${root}calls: KIDS({ ${rootCalls} }), ${MODES}, methods: { go: ${go}, ${poke}, ${hold} } })`)
  lines.push(`  return { P, F, K, p, y${extra ? ", Q, q" : ""} } as const`, `}`)
  return { key: name, text: lines.join("\n"), show: showA4(c) }
}

/** The contexts whose handler is the same, reached another way (a stopping turn: by an interruption from outside, by a
 *  linked child's end, by a mode replaced): the run time takes an operation if any of them takes it. */
const family = (ctx: Ctx): ReadonlyArray<Ctx> =>
  ctx.startsWith("inv.stop") ? ["inv.stop.interrupt", "inv.stop.linked"]
  : ctx.startsWith("req.stop") ? ["req.stop.interrupt", "req.stop.linked"]
  : ctx.startsWith("mode.stop") ? ["mode.stop.replaced", "mode.stop.linked"] : [ctx]

/** The runs a context gets: each from a fresh runtime, the probe's triggers. */
const a4Triggers = (c: A4): ReadonlyArray<(rt: any, P: any) => void> => {
  const id = (P: any) => ({ actor: P.name, key: "arg:" })
  const goArg = 1
  const hold = (rt: any, P: any) => { rt.invoke(id(P), P.methods.hold, undefined); rt.run() }
  switch (c.ctx) {
    case "actor.method": return [(rt, P) => { hold(rt, P); rt.invoke(id(P), P.methods.go, goArg); rt.run() }]
    case "actor.start": case "actor.response": case "actor.emitted": case "actor.stop": return [(rt, P) => { hold(rt, P); rt.invoke(id(P), P.methods.poke, undefined); rt.run() }]
    case "actor.ended": return [(rt, P) => { hold(rt, P); const h = rt.invoke(id(P), P.methods.go, goArg); rt.run(); rt.interrupt(h); rt.run() }]
    case "inv.received": return [(rt, P) => { const h = rt.invoke(id(P), P.methods.go, goArg); rt.run(); rt.send(h, 5); rt.run() }]
    case "inv.stop.interrupt": case "req.stop.interrupt": return [(rt, P) => { const h = rt.invoke(id(P), P.methods.go, goArg); rt.run(); rt.interrupt(h); rt.run() }]
    default: return [(rt, P) => { hold(rt, P); rt.invoke(id(P), P.methods.go, goArg); rt.run() }]
  }
}

/** Run a built case on a fresh runtime: its trace, or what threw. */
const runOnce = (built: any, trigger: (rt: any, P: any) => void, TestRuntime: any): Trace | { readonly threw: string } => {
  const rt = new TestRuntime()
  const calls: Array<unknown> = []
  try {
    rt.register(built.p)
    rt.register(built.y)
    if (built.q) rt.register(built.q)
    rt.provide(built.F, (x: unknown) => { calls.push(x); return { ok: true, result: 0 } })
    rt.provide(built.K, (x: unknown) => { calls.push(`k ${x}`); return { ok: true, result: 0 } })
    trigger(rt, built.P)
  } catch (e) { return { threw: e instanceof Error ? e.message : String(e) } }
  return traceOf(rt, calls)
}
const sameTrace = (a: Trace, b: Trace) => JSON.stringify(a) === JSON.stringify(b)

/** The run time's verdict on a program (its builder, with and without the operation), over its triggers. */
const runtimeVerdict = (builder: (w: boolean) => unknown, triggers: ReadonlyArray<(rt: any, P: any) => void>, TestRuntime: any): Verdict => {
  let base: any, withOp: any
  try { base = builder(false) } catch (e) { return { k: "refused", how: `build: ${e instanceof Error ? e.message : String(e)}` } }
  try { withOp = builder(true) } catch (e) { return { k: "refused", how: `build: ${e instanceof Error ? e.message : String(e)}` } }
  let taken: string | undefined
  for (const t of triggers) {
    const b = runOnce(base, t, TestRuntime), o = runOnce(withOp, t, TestRuntime)
    if ("threw" in o) return { k: "refused", how: `threw: ${o.threw}` }
    if ("threw" in b) return { k: "taken", how: `the run without it threw (${b.threw})` }
    const fresh = o.defects.filter((d) => !b.defects.includes(d))
    if (fresh.length > 0) return { k: "refused", how: `defect: ${fresh[0]}` }
    if (!sameTrace(b, o)) taken = `${JSON.stringify(b)}\n  -> ${JSON.stringify(o)}`
  }
  return taken === undefined ? { k: "ignored" } : { k: "taken", how: taken }
}
/** Verdicts over a family's programs: refused if any refuses, else taken if any takes. */
const combine = (vs: ReadonlyArray<Verdict>): Verdict => vs.find((v) => v.k === "refused") ?? vs.find((v) => v.k === "taken") ?? { k: "ignored" }


// ================================================================ A1: union distribution

/** An actor's or a function's shape: the parts an axis varies. */
interface Shape {
  readonly name: string; readonly arg: "Number" | "String" | "absent"; readonly res: "Number" | "String"
  readonly method: "m" | "n"; readonly make: "Number" | "String" | "absent"; readonly emits: boolean; readonly error: boolean
}
type Axis = "argType" | "argVoid" | "resultType" | "methodSet" | "makeVoid" | "makeType" | "streams" | "name" | "error"
const actorAxes: ReadonlyArray<Axis> = ["argType", "argVoid", "resultType", "methodSet", "makeVoid", "makeType", "streams", "name", "error"]
const fnAxes: ReadonlyArray<Axis> = ["argType", "argVoid", "resultType", "streams", "name", "error"]
const vary = (s: Shape, a: Axis): Shape => {
  switch (a) {
    case "argType": return { ...s, arg: s.arg === "String" ? "Number" : "String" }
    case "argVoid": return { ...s, arg: s.arg === "absent" ? "Number" : "absent" }
    case "resultType": return { ...s, res: s.res === "String" ? "Number" : "String" }
    case "methodSet": return { ...s, method: s.method === "m" ? "n" : "m" }
    case "makeVoid": return { ...s, make: s.make === "absent" ? "Number" : "absent" }
    case "makeType": return { ...s, make: s.make === "String" ? "Number" : "String" }
    case "streams": return { ...s, emits: !s.emits }
    case "name": return { ...s, name: `${s.name}x` }
    case "error": return { ...s, error: !s.error }
  }
}
const sigText = (s: Shape) => `${s.arg === "absent" ? "" : `argument: Schema.${s.arg}, `}result: Schema.${s.res}${s.error ? `, error: Schema.Literal("e")` : ""}${s.emits ? ", emits: Schema.Number" : ""}`
const actorText = (s: Shape) => `Actor.define("${s.name}", { ${s.make === "absent" ? "" : `make: { k: Schema.${s.make} }, `}methods: { ${s.method}: { ${sigText(s)} }, o: { result: Schema.Number } } })`
const implText = (d: string, s: Shape) => `Actor.implement(${d})({ methods: { ${s.method}: (cx) => [${s.emits ? "cx.emit(1), " : ""}cx.succeed(${s.res === "Number" ? "1" : `"s"`})], o: (cx) => [cx.succeed(2)] } })`
const fnText = (s: Shape) => `Fn.define("${s.name}", { ${sigText(s)} })`
const argOf = (s: Shape) => s.arg === "absent" ? "" : s.arg === "Number" ? "1" : `"s"`
const makeOf = (s: Shape) => s.make === "absent" ? "" : s.make === "Number" ? "{ k: 1 }" : `{ k: "s" }`
const resultOf = (s: Shape) => s.res === "Number" ? "1" : `"s"`

/** Where a union may stand. `all`: a union is accepted only if each member is; `none`: it is never accepted (it
 *  provides no evidence); `runs`: an accepted program is run on each choice. */
interface Position { readonly name: string; readonly kind: "actor" | "fn"; readonly rule: "all" | "none" | "any"; readonly runs?: boolean
  /** A slot position: the union is of slots (`c ? Call.one(D1) : Call.many(D1)`), or of a slot's definition. */
  readonly slot?: true
  /** The body, given the definition (`D`), its implementation (`I`), and the values (of the member `from`). */
  readonly body: (x: { readonly D: string; readonly I: string; readonly A: string; readonly MK: string; readonly MK1: string; readonly R1: string; readonly S: string; readonly SW: string }) => string }
const positions: ReadonlyArray<Position> = [
  { name: "Actor.idFor", kind: "actor", rule: "all", body: (x) => `return Actor.idFor(${x.D})(${x.MK})` },
  { name: "Actor.client, then a method", kind: "actor", rule: "all", body: (x) => `return Effect.gen(function* () { const cl = Actor.client(${x.D})(${x.MK}); return cl.m(${x.A}) })` },
  { name: "Actor.create, then a method", kind: "actor", rule: "all", body: (x) => `return Effect.gen(function* () { const cl = yield* Actor.create(${x.D})(${x.MK}); return cl.m(${x.A}) })` },
  { name: "Actor.messages", kind: "actor", rule: "all", body: (x) => `return Actor.messages(${x.D}).m(${x.A})` },
  { name: "Actor.fromId, then a method", kind: "actor", rule: "all", body: (x) => `return Effect.gen(function* () { const cl = Actor.fromId(${x.D})(Actor.idFor(D1)(${x.MK1})); return cl.m(${x.A}) })` },
  { name: "TestRuntime.create and invoke", kind: "actor", rule: "all", runs: true,
    body: (x) => `const rt = new TestRuntime().register(${x.I}); const id = rt.create(${x.D})(${x.MK}); rt.invoke(id, ${x.D}.methods.m, ${x.A || "undefined"}); rt.run(); return rt.inbox` },
  { name: "TestRuntime.messageClient", kind: "actor", rule: "all", body: (x) => `const rt = new TestRuntime().register(${x.I}); return rt.messageClient(${x.D}, rt.create(${x.D})(${x.MK}))({ _tag: "m", argument: ${x.A || "undefined"} })` },
  // (since decision 380 a trigger names its call: the method's call, then its trigger to the actor's id)
  { name: "a handler's trigger.<call> to a method", kind: "actor", rule: "all", body: (x) => `return Actor.implement(H)({ calls: { t: Call.one(${x.D}.methods.m) }, on: { start: (cx) => [cx.trigger.t(${x.A || "undefined"}, Actor.idFor(${x.D})(${x.MK}))] }, methods: { z: () => [] } })` },
  { name: "Actor.tools", kind: "actor", rule: "all", body: (x) => `return Actor.tools(${x.D})(Actor.idFor(D1)(${x.MK1}))` },
  { name: "Actor.messageClient", kind: "actor", rule: "all", body: (x) => `return Effect.gen(function* () { const cl = Actor.client(D1)(${x.MK1}); return Actor.messageClient(${x.D})(cl) })` },
  { name: "Invocation.attach", kind: "actor", rule: "all", body: (x) => `return Effect.gen(function* () { const cl = Actor.client(D1)(${x.MK1}); const r = yield* cl.o.submit(); return Invocation.attach(${x.D})(r) })` },
  { name: "ShemProvider.host as evidence for the first member", kind: "actor", rule: "none",
    body: (x) => `return Effect.runPromise(Effect.scoped(Effect.provide(Actor.client(D1)(${x.MK1}).o(), ShemProvider.host(${x.I}).pipe(Layer.provideMerge(ShemProvider.memory)))))` },
  { name: "ShemProvider.remote({ actors }) as evidence for the first member", kind: "actor", rule: "none",
    body: (x) => `return Effect.runPromise(Effect.scoped(Effect.provide(Actor.client(D1)(${x.MK1}).o(), ShemProvider.remote({ actors: [${x.D}] }).pipe(Layer.provideMerge(ShemProvider.memory)))))` },
  { name: "Fn.client, then a call", kind: "fn", rule: "all", body: (x) => `return Effect.gen(function* () { const f = Fn.client(${x.D}); return f(${x.A}) })` },
  { name: "Call.one(F), then its trigger", kind: "fn", rule: "all", body: (x) => `return Actor.implement(H)({ calls: { s: Call.one(${x.D}) }, on: { start: (cx) => [cx.trigger.s(${x.A})] }, methods: { z: () => [] } })` },
  { name: "Call.one(F), then its request", kind: "fn", rule: "all", body: (x) => `return Actor.implement(H)({ calls: { s: Call.one(${x.D}) }, on: { start: (cx) => [cx.request.s(${x.A})] }, methods: { z: () => [] } })` },
  { name: "TestRuntime.provide", kind: "fn", rule: "all", body: (x) => `return new TestRuntime().provide(${x.D}, (_x: unknown) => ({ ok: true as const, result: ${x.R1} }))` },
  { name: "Fn.toolkit", kind: "fn", rule: "all", body: (x) => `return Fn.toolkit(${x.D})` },
  { name: "Fn.implement", kind: "fn", rule: "all", body: (x) => `return Fn.implement(${x.D})((_a: unknown) => Effect.succeed(${x.R1}) as never)` },
  { name: "a slot, then its request", kind: "fn", rule: "all", slot: true, runs: true, body: (x) => `return Actor.implement(H)({ calls: { s: ${x.S} }, ${x.SW}on: { start: (cx) => [cx.request.s(${x.A})] }, methods: { z: () => [] } })` },
  // (since decision 380 a slot's trigger sends what the slot holds: a union slot is sound, so it keeps the rule)
  { name: "a slot, then its trigger", kind: "fn", rule: "all", slot: true, runs: true, body: (x) => `return Actor.implement(H)({ calls: { s: ${x.S} }, ${x.SW}on: { start: (cx) => [cx.trigger.s(${x.A})] }, methods: { z: () => [] } })` },
  { name: "a slot, its startWith", kind: "fn", rule: "all", slot: true, runs: true, body: (x) => `return Actor.implement(H)({ calls: { s: ${x.S} }, ${x.SW}methods: { z: () => [] } })` },
  { name: "a slot, a response handler", kind: "fn", rule: "any", slot: true, runs: true, body: (x) => `return Actor.implement(H)({ calls: { s: ${x.S} }, ${x.SW}on: { response: { s: (cx) => [] } }, methods: { z: () => [] } })` },
  { name: "a slot, an emitted handler", kind: "fn", rule: "any", slot: true, runs: true, body: (x) => `return Actor.implement(H)({ calls: { s: ${x.S} }, ${x.SW}on: { emitted: { s: (cx) => [] } }, methods: { z: () => [] } })` },
  { name: "a slot, its handle's interrupt", kind: "fn", rule: "all", slot: true, runs: true, body: (x) => `return Actor.implement(H)({ calls: { s: ${x.S} }, ${x.SW}on: { start: (cx) => Object.values(cx.calls).flatMap((h) => h === undefined ? [] : "handle" in h ? [cx.interrupt(h.handle as never)] : [cx.interrupt(h as never)]) }, methods: { z: () => [] } })` },
  { name: "a slot, hosted beside D1's implementation", kind: "fn", rule: "all", slot: true, body: (x) => `return Effect.runPromise(Effect.scoped(Effect.provide(Actor.client(H)().z(), ShemProvider.host(Actor.implement(H)({ calls: { s: ${x.S} }, ${x.SW}methods: { z: () => [] } })).pipe(Layer.provide(Fn.implement(D1)((_a: unknown) => Effect.die("unused") as never)), Layer.provideMerge(ShemProvider.memory)))))` },
  { name: "ShemProvider.remote({ functions }) as evidence for the first member", kind: "fn", rule: "none",
    body: (x) => `return Effect.runPromise(Effect.scoped(Effect.provide(Effect.context<Fn.AvailableOf<Fn.SignatureOf<typeof D1>>>(), ShemProvider.remote({ functions: [${x.D}] }).pipe(Layer.provideMerge(ShemProvider.memory)))))` },
  // (pass 109: the client calls that are one value's, trigger and triggerAt; remote over Http.provider; each provider's host)
  { name: "Actor.client, then a method's trigger", kind: "actor", rule: "all", body: (x) => `return Effect.gen(function* () { const cl = Actor.client(${x.D})(${x.MK}); return cl.m.trigger(${x.A}) })` },
  { name: "Actor.client, then a method's triggerAt", kind: "actor", rule: "all", body: (x) => `return Effect.gen(function* () { const cl = Actor.client(${x.D})(${x.MK}); return cl.m.triggerAt(new Date(0)${x.A ? `, ${x.A}` : ""}) })` },
  { name: "Fn.client, then trigger", kind: "fn", rule: "all", body: (x) => `return Effect.gen(function* () { const f = Fn.client(${x.D}); return f.trigger(${x.A}) })` },
  { name: "Fn.client, then triggerAt", kind: "fn", rule: "all", body: (x) => `return Effect.gen(function* () { const f = Fn.client(${x.D}); return f.triggerAt(new Date(0)${x.A ? `, ${x.A}` : ""}) })` },
  { name: "ShemProvider.remote({ actors }) over Http.provider as evidence for the first member", kind: "actor", rule: "none",
    body: (x) => `return Effect.runPromise(Effect.scoped(Effect.provide(Actor.client(D1)(${x.MK1}).o(), ShemProvider.remote({ actors: [${x.D}] }).pipe(Layer.provideMerge(Http.provider("http://a1.invalid"))))))` },
  { name: "ShemProvider.remote({ functions }) over Http.provider as evidence for the first member", kind: "fn", rule: "none",
    body: (x) => `return Effect.runPromise(Effect.scoped(Effect.provide(Effect.context<Fn.AvailableOf<Fn.SignatureOf<typeof D1>>>(), ShemProvider.remote({ functions: [${x.D}] }).pipe(Layer.provideMerge(Http.provider("http://a1.invalid"))))))` },
  { name: "Cloudflare's host", kind: "actor", rule: "all", body: (x) => `return CF.host({ actors: [${x.I}] })` },
  { name: "Cluster's host", kind: "actor", rule: "all", body: (x) => `return CL.host({ actors: [${x.I}], sqlite: "a1.db", runner: { port: 1 } })` },
  { name: "Golem's host", kind: "actor", rule: "all", body: (x) => `return GO.host({ actors: [${x.I}], cleanup: () => undefined })` }
]

/** `sameName`: the two definitions share a name (else the second's is its own). */
interface A1 { readonly position: number; readonly axis: Axis; readonly base: Shape; readonly from: 1 | 2; readonly sameName: boolean; readonly pair: Pair }
/** A slot position's union: of slot kinds over D1, of D1's and D2's slots, or inside one slot. */
type Pair = "oneMany" | "oneLinked" | "linkedOne" | "manyLinked" | "oneOther" | "manyOther" | "inner" | "optional"
const pairs: ReadonlyArray<Pair> = ["oneMany", "oneLinked", "linkedOne", "manyLinked", "oneOther", "manyOther", "inner", "optional"]
const slotOf = (pair: Pair, m: "1" | "2" | "U"): { readonly S: string; readonly linked: boolean } => {
  const two = (a: string, b: string, la: boolean, lb: boolean) => m === "1" ? { S: a, linked: la } : m === "2" ? { S: b, linked: lb } : { S: `(c ? ${a} : ${b})`, linked: la || lb }
  switch (pair) {
    case "oneMany": return two("Call.one(D1)", "Call.many(D1)", false, false)
    case "oneLinked": return two("Call.one(D1)", "Call.linked(D1)", false, true)
    case "linkedOne": return two("Call.linked(D1)", "Call.one(D1)", true, false)
    case "manyLinked": return two("Call.many(D1)", "Call.linked(D1)", false, true)
    case "oneOther": return two("Call.one(D1)", "Call.one(D2)", false, false)
    case "manyOther": return two("Call.many(D1)", "Call.many(D2)", false, false)
    case "inner": return { S: `Call.one(${m === "1" ? "D1" : m === "2" ? "D2" : "(c ? D1 : D2)"})`, linked: false }
    case "optional": return two("Call.one(D1)", "undefined", false, false)
  }
}
/** A1's dimensions, as declared shapes (decision 289): per kind of position (actor, function, slot), every pair. */
const a1Common = {
  arg: dimension("argument", ["Number", "absent", "String"] as const), res: dimension("result", ["Number", "String"] as const),
  emits: dimension("emits", ["no", "yes"] as const), error: dimension("error", ["no", "yes"] as const), from: dimension("values of", ["1", "2"] as const),
  sameName: dimension("same name", ["no", "yes"] as const)
}
const a1Make = dimension("make", ["Number", "absent", "String"] as const)
const a1Pair = dimension("pair", pairs)
const a1Groups = (): ReadonlyArray<{ readonly dims: ReadonlyArray<Dimension>; readonly kind: "actor" | "fn" }> => [
  { kind: "actor", dims: [dimension("position", positions.filter((p) => p.kind === "actor").map((p) => p.name)), dimension("axis", actorAxes), ...Object.values(a1Common), a1Make] },
  { kind: "fn", dims: [dimension("position", positions.filter((p) => p.kind === "fn" && !p.slot).map((p) => p.name)), dimension("axis", fnAxes), ...Object.values(a1Common)] },
  { kind: "fn", dims: [dimension("position", positions.filter((p) => p.slot).map((p) => p.name)), dimension("axis", fnAxes), ...Object.values(a1Common), a1Pair] }
]
const a1Cases = (): ReadonlyArray<A1> => {
  const r = rng(seedOf(`${seed}/types-grammar/A1`))
  const out: Array<A1> = []
  for (const g of a1Groups()) for (const row of pairwise(g.dims, r)) {
    coverage.a1.saw(row)
    const position = positions.findIndex((p) => p.name === row["position"])
    out.push({ position, axis: row["axis"] as Axis, from: row["values of"] === "2" ? 2 : 1, sameName: row["same name"] === "yes", pair: (row["pair"] ?? "oneMany") as Pair,
      base: { name: "", arg: row["argument"] as Shape["arg"], res: row["result"] as Shape["res"], method: "m", make: g.kind === "actor" ? row["make"] as Shape["make"] : "absent",
        emits: row["emits"] === "yes", error: row["error"] === "yes" } })
  }
  return [...new Map(out.map((c) => [JSON.stringify(c), c])).values()]
}
const showShape = (s: Shape, kind: "actor" | "fn") => kind === "actor" ? actorText(s) : fnText(s)
const showA1 = (c: A1) => {
  const p = positions[c.position]!
  const s1 = { ...c.base, name: "a" }, s2 = second(s1, c)
  return `A1 ${p.name}${p.slot ? ` (${slotOf(c.pair, "U").S})` : ""}: D1 = ${showShape(s1, p.kind)}, D2 = ${showShape(s2, p.kind)} (varies ${c.axis}); values of D${c.from}`
}
/** The second definition: the first, varied on the case's axis, under its own name unless the case shares it. */
const second = (s1: Shape, c: A1): Shape => { const s2 = vary(s1, c.axis); return c.sameName || c.axis === "name" ? s2 : { ...s2, name: `${s1.name}b` } }
/** "S": a probe, whether one definition's type is a subtype of the other's (a same-named pair: TypeScript reduces the
 *  union to the wider, the guide's limit). */
type Member = "1" | "2" | "U" | "S" | "G1" | "GU"
/** A2: whether a position is lifted into a helper generic over the function's signature (and the argument's value). */
// (not TestRuntime.provide, which refuses a helper generic over a whole signature, the guide's limit; nor a hosted
// program, whose concrete evidence for D1 a helper cannot know is D's)
const liftable = (p: Position) => p.kind === "fn" && p.rule !== "none" && p.name !== "TestRuntime.provide" && !p.name.includes("hosted")
/** Whether a lifted case is lifted for this member: the union only where the union is of slots (a helper over one
 *  signature cannot take a union of definitions: TypeScript infers one member). */
const liftedFor = (c: A1, m: "G1" | "GU") => m === "G1" || (positions[c.position]!.slot === true && ["oneMany", "oneLinked", "linkedOne", "manyLinked", "optional"].includes(c.pair))
const a1Program = (c: A1, i: number, m: Member): Program => {
  const p = positions[c.position]!
  const s1: Shape = { ...c.base, name: `a1n${i}${m}` }, s2 = second(s1, c)
  const vals = c.from === 1 ? s1 : s2
  const sel = (a: string, b: string) => m === "1" || m === "G1" ? a : m === "2" ? b : `(c ? ${a} : ${b})`
  const decls = p.kind === "actor"
    ? [`  const D1 = ${actorText(s1)}`, `  const D2 = ${actorText(s2)}`, `  const i1 = ${implText("D1", s1)}`, `  const i2 = ${implText("D2", s2)}`]
    : [`  const D1 = ${fnText(s1)}`, `  const D2 = ${fnText(s2)}`]
  const body = m === "S" ? `const related: [typeof D1] extends [typeof D2] ? 1 : [typeof D2] extends [typeof D1] ? 1 : 0 = 0 as const; return related`
    : m === "G1" || m === "GU" ? (() => {
      // (A2: the same program inside a helper generic over the signature, its argument a parameter, used at once)
      const base = m === "G1" ? "1" : "U"
      const slot = slotOf(c.pair, base)
      const inner = c.pair === "inner" && p.slot
      const S = inner ? "Call.one(D)" : slot.S.replace(/\bD1\b/g, "D")
      const instance = "D1"
      // (as the guide has a helper generic over a whole signature do: a request's arguments as `Fn.CallArgs<Sg>`, a
      // linked child's start as `Fn.StartOf<Sg>`, any other use of the argument as `Sg["argument"]`)
      const lifted = p.body({ D: "D", I: "", A: "arg_", MK: "", MK1: "", R1: resultOf(s1), S, SW: slot.linked ? `startWith: { s: () => start_ }, ` : "" })
        .replace(`cx.request.s(arg_)`, `cx.request.s(...args_)`).replace(`cx.trigger.s(arg_)`, `cx.trigger.s(...args_)`)
      // (each passed only where the program uses it: the concrete program checks it nowhere else)
      const A = argOf(vals)
      const params = [
        /\barg_\b/.test(lifted) ? [`arg_: Sg["argument"]`, A || "undefined"] : undefined,
        /\.\.\.args_\b/.test(lifted) ? [`args_: Fn.CallArgs<Sg>`, `[${A}]`] : undefined,
        // (a start for a child taking nothing is `undefined`: concretely `() => 1` fits a function returning void,
        // which a value passed to the helper does not)
        /\bstart_\b/.test(lifted) ? [`start_: Fn.StartOf<Sg>`, s1.arg === "absent" ? "undefined" : A || "undefined"] : undefined
      ].filter((x): x is Array<string> => x !== undefined)
      return `const helper = <Sg extends Fn.Signature>(D: Fn.Fn<Sg>${params.map(([d]) => `, ${d}`).join("")}) => { ${lifted} }; return helper(${instance}${params.map(([, v]) => `, ${v}`).join("")})`
    })()
    : (() => {
      const slot = slotOf(c.pair, m as "1" | "2" | "U")
      return p.body({ D: sel("D1", "D2"), I: sel("i1", "i2"), A: argOf(vals), MK: makeOf(vals), MK1: makeOf(s1), R1: resultOf(s1), S: slot.S, SW: slot.linked ? `startWith: { s: () => ${argOf(vals) || "undefined"} }, ` : "" })
    })()
  const text = [`export const a1n${i}${m} = (c: boolean) => {`, ...decls, `  const H = Actor.define("a1n${i}${m}h", { methods: { z: {} } })`, `  return () => { ${body} }`, `}`].join("\n")
  return { key: `a1n${i}${m}`, text, show: `${showA1(c)} [member ${m}]` }
}

/** A2's documented limits (the guide, "Checked at compile time", and decisions 205, 221, 225, 270, 272, 277). */
// (the positions lifted leave out those the guide names, TestRuntime.provide and hosting)
// (since decision 380 a handler's trigger names its call, `trigger.s(...args)`, as a request does: no limit of its own)
const a2Limit = (c: A1, laundered: boolean, _generic: ReadonlyArray<string>): string | undefined =>
  !laundered && /then (trigger|triggerAt)$/.test(positions[c.position]!.name)
    ? "the guide (Checked at compile time): a helper generic over a whole signature cannot know it answers one value (it may stream), so its client has no trigger or triggerAt"
    : undefined

/** Disagreements the guide or the decisions document as limits: counted, not failed. */
const a1Limit = (c: A1, why: string, related: boolean): string | undefined => {
  if (c.sameName && related) return "the guide (Checked at compile time): two definitions of one name, one a subtype of the other, are told apart only when it runs; a union of the two reads as the wider"
  // (evidence is keyed by a definition's name: names that are not one literal share it, the guide's limit)
  // (decision 380: decision 373's limit, a union of F's call and another's declaring F for `trigger(F)`, is gone: a
  // trigger names its call, and sends the definition that call holds)
  if (why === "evidence" && c.axis === "name") return "the guide (Checked at compile time): evidence is keyed by a definition's name; definitions whose names are not one literal (a union, `c ? \"a\" : \"b\"`) share it"
  return undefined
}

const a1 = (dir: string) => Effect.gen(function* () {
  const unique = a1Cases()
  const members: ReadonlyArray<Member> = ["1", "2", "U", "S", "G1", "GU"]
  const programs = unique.flatMap((c, i) => members.map((m) => a1Program(c, i, m)))
  const lifted = { cases: 0, same: 0 }
  const a2Limits = new Map<string, number>()
  const a2Groups = new Map<string, Array<string>>()
  const compiled = yield* compile(dir, "a1", programs)
  console.log(`# A1: tsc read ${programs.length} programs (${unique.length} cases, each as its two members, their union and a subtype probe) in ${compiled.ms} ms (${compiled.batches} batches)`)
  const counts = { agree: 0, broken: 0, runs: 0, takesAny: 0, runFailed: 0, runLimited: 0 }
  const perPosition = new Map<string, { n: number; ok1: number; ok2: number; oku: number; e: string }>()
  const limits = new Map<string, number>()
  const groups = new Map<string, Array<string>>()
  const add = (g: string, detail: string) => groups.set(g, [...(groups.get(g) ?? []), detail])
  unique.forEach((c, i) => {
    const p = positions[c.position]!
    const [e1, e2, eu, es, eg1, egu] = [0, 1, 2, 3, 4, 5].map((k) => compiled.errors[i * 6 + k]!)
    if (liftable(p)) for (const [label, concrete, generic] of ([["first member", e1!, eg1!], ["union", eu!, egu!]] as const).filter((x) => liftedFor(c, x[0] === "union" ? "GU" : "G1"))) {
      lifted.cases++
      const [okc, okg] = [concrete.length === 0, generic.length === 0]
      if (okc === okg) { lifted.same++; continue }
      const how = okg ? "laundered (refused concretely, accepted in the helper)" : "refused in the helper (accepted concretely)"
      const limit = a2Limit(c, okg, generic)
      if (limit) { a2Limits.set(limit, (a2Limits.get(limit) ?? 0) + 1); continue }
      const g = `${how}: ${p.name}${p.slot ? ` (${c.pair})` : ""}, the ${label}`
      a2Groups.set(g, [...(a2Groups.get(g) ?? []), `${showA1(c)}\n    concrete: ${okc ? "accepted" : concrete[0]}\n    in the helper: ${okg ? "accepted" : generic[0]}`])
    }
    const related = es!.length > 0
    const st = perPosition.get(p.name) ?? { n: 0, ok1: 0, ok2: 0, oku: 0, e: "" }
    perPosition.set(p.name, { n: st.n + 1, ok1: st.ok1 + (e1!.length === 0 ? 1 : 0), ok2: st.ok2 + (e2!.length === 0 ? 1 : 0), oku: st.oku + (eu!.length === 0 ? 1 : 0), e: st.e || (e1!.length > 0 && c.from === 1 ? e1![0]! : "") })
    const [ok1, ok2, oku] = [e1!.length === 0, e2!.length === 0, eu!.length === 0]
    let why: string | undefined
    if (p.rule === "none" && oku) why = "evidence"
    // (a member whose part is void takes any value beside a member taking one, `TakesAny`, decision 245: its
    // `Schema.Void` accepts anything; refused alone, it is accepted in the union)
    const takesAny = (e: ReadonlyArray<string>) => e.length > 0 && e.every((x) => /is not assignable to parameter of type 'void'/.test(x))
    if (p.rule === "none" && oku) why = "evidence"
    else if (p.rule === "all" && oku && !((ok1 || takesAny(e1!)) && (ok2 || takesAny(e2!)))) why = "distribution"
    else if (p.rule === "any" && oku && !(ok1 || ok2)) why = "neither member"
    else if (p.rule === "all" && oku && !(ok1 && ok2)) counts.takesAny++
    // the first member's program, with its own values, must compile (the evidence positions' control)
    if (p.rule === "none" && c.from === 1 && !ok1 && c.axis !== "name") add(`control: ${p.name} refuses its first member`, `${showA1(c)}\n    ${e1![0]}`)
    if (why === undefined) counts.agree++
    else {
      const limit = a1Limit(c, why, related)
      if (limit) limits.set(limit, (limits.get(limit) ?? 0) + 1)
      else { counts.broken++; add(`${why}: ${p.name} (varies ${c.axis})`, `${showA1(c)}\n    tsc: member 1 ${ok1 ? "accepted" : e1![0]}; member 2 ${ok2 ? "accepted" : e2![0]}; the union accepted`) }
    }
    // accepted programs that run: each choice, on TestRuntime
    if (p.runs) for (const [k, m] of members.entries()) {
      if (m === "S" || m === "G1" || m === "GU" || compiled.errors[i * 6 + k]!.length > 0) continue
      for (const choice of m === "U" ? [true, false] : [true]) {
        counts.runs++
        try { compiled.modules[`a1n${i}${m}`](choice)() }
        catch (e) {
          if (m === "U" && c.sameName && related) { const l = a1Limit(c, "run", true)!; limits.set(l, (limits.get(l) ?? 0) + 1); counts.runLimited++; continue }
          counts.runFailed++
          add(`run: ${p.name} accepted but throws (member ${m})`, `${showA1(c)}, c = ${choice}\n    ${e instanceof Error ? e.message : String(e)}`)
        }
      }
    }
  })
  totals.cases += unique.length + counts.runs; totals.agree += counts.agree + counts.runs - counts.runFailed - counts.runLimited; totals.limits += [...limits.values()].reduce((a, b) => a + b, 0)
  totals.disagree += counts.broken + counts.runFailed
  console.log(`# A1: ${unique.length} cases; ${counts.agree} agree, ${counts.broken} disagree; ${[...limits.values()].reduce((a, b) => a + b, 0)} at documented limits; ${counts.runs} accepted programs run; ${counts.takesAny} unions where a void member takes the other's value (decision 245)`)
  for (const [l, n] of limits) console.log(`#   limit (${n}): ${l}`)
  if (debug) for (const [n, st] of perPosition) console.error(`# ${n}: ${st.n} cases, accepted: ${st.ok1} first members, ${st.ok2} second, ${st.oku} unions${st.e ? `; e.g. ${st.e.slice(0, 300)}` : ""}`)
  const name = "A1: a union is accepted only where each member is; it provides no evidence; an accepted program runs on each choice"
  verdictLines(name, groups, a1Known)
  totals.cases += lifted.cases; totals.agree += lifted.same; totals.limits += [...a2Limits.values()].reduce((a, b) => a + b, 0)
  totals.disagree += lifted.cases - lifted.same - [...a2Limits.values()].reduce((a, b) => a + b, 0)
  console.log(`# A2: ${lifted.cases} programs lifted into a helper generic over the signature; ${lifted.same} keep their verdict; ${[...a2Limits.values()].reduce((a, b) => a + b, 0)} at documented limits`)
  for (const [l, n] of a2Limits) console.log(`#   limit (${n}): ${l}`)
  const name2 = "A2: a program lifted into a generic helper, used at the same types, keeps its verdict (a refusal is never laundered)"
  verdictLines(name2, a2Groups, a2Known)
})


// ================================================================ A3: identity and forgery

/** An evidence-bearing value, mutated: tsc must refuse the mutant, or the run time must treat it as the original.
 *  Judged as the static gates' mutants are (ticket 114): a control first (every original compiles, or no mutant is
 *  judged: a harness error); a mutant counts as refused only by its expected diagnostic (`a3Expected`: its code, on the
 *  mutated line), and any other tsc error is a harness error; one refused mutant judged against another diagnostic
 *  must be found not refused by it (`a3WrongTarget`). */
interface A3 { readonly what: "implementation" | "definition" | "id" | "handle"; readonly mutation: string; readonly position: string; readonly shape: "same" | "narrower" }
const a3Mutations: Record<A3["what"], ReadonlyArray<readonly [string, string]>> = {
  implementation: [["itself", "i1"], ["spread", "{ ...i1 }"], ["relabelled", "{ ...i1, definition: D2 }"], ["assigned", "Object.assign({}, i1)"], ["methods replaced", "{ ...i1, _methods: i2._methods }"]],
  definition: [["itself", "D1"], ["spread", "{ ...D1 }"], ["renamed", `{ ...D1, name: D2.name }`], ["methods spread", "{ ...D1, methods: { ...D1.methods } }"], ["the other's methods", "{ ...D1, methods: D2.methods }"]],
  id: [["itself", "Actor.idFor(D1)()"], ["spread", "{ ...Actor.idFor(D1)() }"], ["written out", `{ actor: D1.name, key: "arg:" }`], ["the other's", "Actor.idFor(D2)()"], ["renamed", "{ ...Actor.idFor(D1)(), actor: D2.name }"]],
  handle: [["itself", "h"], ["spread", "{ ...h }"], ["bare id", "{ id: h.id }"]]
}
const a3Positions: Record<A3["what"], ReadonlyArray<readonly [string, (x: string) => string]>> = {
  implementation: [
    ["TestRuntime.register, then invoke", (x) => `const rt = new TestRuntime().register(${x}); rt.invoke(Actor.idFor(D1)(), D1.methods.o, undefined); rt.run(); return rt.inbox`],
    ["ShemProvider.host, then a client", (x) => `return Effect.runPromise(Effect.scoped(Effect.provide(Actor.client(D1)().o(), ShemProvider.host(${x}).pipe(Layer.provideMerge(ShemProvider.memory)))))`]
  ],
  definition: [
    ["TestRuntime.invoke of its method", (x) => `const rt = new TestRuntime().register(i1); rt.invoke(Actor.idFor(${x})(), (${x}).methods.o, undefined); rt.run(); return rt.inbox`],
    ["Actor.client, hosted D1", (x) => `return Effect.runPromise(Effect.scoped(Effect.provide(Actor.client(${x})().o(), ShemProvider.host(i1).pipe(Layer.provideMerge(ShemProvider.memory)))))`],
    ["Actor.implement, registered", (x) => `const X = ${x}; const rt = new TestRuntime().register(Actor.implement(X)({ methods: { o: (cx) => [cx.succeed(3)] } })); rt.invoke(Actor.idFor(X)(), X.methods.o, undefined); rt.run(); return rt.inbox`]
  ],
  id: [
    ["TestRuntime.invoke", (x) => `const rt = new TestRuntime().register(i1).register(i2); rt.invoke(${x}, D1.methods.o, undefined); rt.run(); return rt.inbox`],
    ["Actor.fromId, hosted D1", (x) => `return Effect.runPromise(Effect.scoped(Effect.provide(Actor.fromId(D1)(${x}).o(), ShemProvider.host(i1).pipe(Layer.provideMerge(ShemProvider.host(i2)), Layer.provideMerge(ShemProvider.memory)))))`],
    // (since decision 380 a trigger names its call, D1's o here, and the id names its actor)
    ["a handler's trigger.<call>, to the id", (x) => `const T = Actor.define(D1.name + "t", { methods: { go: {} } }); const rt = new TestRuntime().register(i1).register(i2).register(Actor.implement(T)({ calls: { o: Call.one(D1.methods.o) }, methods: { go: (cx) => [cx.trigger.o(undefined, ${x})] } })); rt.invoke(Actor.idFor(T)(), T.methods.go, undefined); rt.run(); return rt.ids().map((i) => i.actor).sort().join(",")`]
  ],
  handle: [
    ["succeedFor, from serving", (x) => `const W = Actor.define(D1.name + "w", { methods: { hold: { result: Schema.Number }, end: {} } }); const rt = new TestRuntime().register(Actor.implement(W)({ methods: { hold: Method.implement(W.methods.hold)({}), end: (cx) => Object.values(cx.serving.hold).map((h) => cx.succeedFor(${x}, 7)) } })); rt.invoke(Actor.idFor(W)(), W.methods.hold, undefined); rt.invoke(Actor.idFor(W)(), W.methods.end, undefined); rt.run(); return rt.inbox.map((l) => l.replace(/^\\S+/, "h"))`]
  ]
}
const a3Cases = (): ReadonlyArray<A3> => (Object.keys(a3Mutations) as Array<A3["what"]>).flatMap((what) =>
  // (the other definition's own id was a valid value where any id went, as a triggered request's to the id's actor;
  // since decision 380 the trigger names D1's o, so the other's id is a mutant there too)
  a3Mutations[what].filter(([m]) => m !== "itself").flatMap(([mutation]) => a3Positions[what].flatMap(([position]) =>
    (["same", "narrower"] as const).map((shape) => ({ what, mutation, position, shape })))))
const showA3 = (c: A3) => `A3 ${c.what} ${c.mutation} at ${c.position} (the other definition ${c.shape === "same" ? "of the same shape" : "with a narrower result"})`
const a3Program = (c: A3, i: number, original: boolean): Program => {
  const name = `a3n${i}${original ? "o" : "m"}`
  const x = a3Mutations[c.what].find(([m]) => m === (original ? "itself" : c.mutation))![1]
  const body = a3Positions[c.what].find(([p]) => p === c.position)![1](x)
  const r2 = c.shape === "same" ? "Schema.Number" : "Schema.Literal(2)"
  const text = [`export const ${name} = () => {`,
    `  const D1 = Actor.define("${name}a", { methods: { o: { result: Schema.Number } } })`,
    `  const D2 = Actor.define("${name}b", { methods: { o: { result: ${r2} } } })`,
    `  const i1 = Actor.implement(D1)({ methods: { o: (cx) => [cx.succeed(1)] } })`,
    `  const i2 = Actor.implement(D2)({ methods: { o: (cx) => [cx.succeed(2)] } })`,
    `  return async () => { ${body} }`, `}`].join("\n")
  return { key: name, text, show: showA3(c) }
}
/** What a run gives, with the names of a case's own definitions written alike (the original's and the mutant's). */
const a3Run = async (f: () => () => Promise<unknown>): Promise<string> => {
  try { return JSON.stringify(await f()()).replace(/a3n\d+[om]/g, "N").replace(/"i-[^ "]+/g, "\"h") } catch (e) { return `threw: ${(e instanceof Error ? e.message : String(e)).replace(/a3n\d+[om]/g, "N").split("\n")[0]}` }
}
const a3Limit = (c: A3): string | undefined =>
  c.what === "implementation" && c.mutation === "assigned"
    ? "the guide (Checked at compile time): a copy made by Object.assign, typed as an intersection, keeps the implementation's brand, and is refused only when built" : undefined

/** A case's name in `a3Expected`. */
const a3Key = (c: A3) => `${c.what}/${c.mutation}/${c.position}/${c.shape}`
/** The line of a program its mutated expression is on (the body's). */
const A3_LINE = a3Program({ what: "id", mutation: "spread", position: "TestRuntime.invoke", shape: "same" }, 0, false).text.split("\n").findIndex((l) => l.includes("return async () =>")) + 1
interface A3Diagnostic { readonly code: string; readonly line: number; readonly column: number }
/** One diagnostic a refused mutant must get: `own`, the mutation's own refusal, at the mutated expression (exactly one
 *  per mutant); `cascade`, one that follows from it (an enclosing call refused in turn); `position`, one the position's
 *  own body gets once the mutant's types are lost. */
interface A3Entry extends A3Diagnostic { readonly kind: "own" | "cascade" | "position"; readonly why: string }
/** Each mutant tsc refuses, by `a3Key`: tsc's exact list of diagnostics, in its order (code, line, column), each with
 *  its kind and why the mutation gives it; written from the measurement (`SHEM_TYPES_A3_CODES=1`). A mutant not listed
 *  must be accepted (then run as the original, or at a documented limit). */
const a3Expected: Readonly<Record<string, ReadonlyArray<A3Entry>>> = {
  "implementation/spread/TestRuntime.register, then invoke/same": [{ code: "TS2345", line: 6, column: 62, kind: "own", why: "a copy (spread) is a plain object without the implementation's brand (Implemented): the AnyActorImpl parameter refuses it" }],
  "implementation/spread/TestRuntime.register, then invoke/narrower": [{ code: "TS2345", line: 6, column: 62, kind: "own", why: "a copy (spread) is a plain object without the implementation's brand (Implemented): the AnyActorImpl parameter refuses it" }],
  "implementation/spread/ShemProvider.host, then a client/same": [{ code: "TS2345", line: 6, column: 49, kind: "cascade", why: "cascade: ShemProvider.host refused its argument, so the client's effect keeps a requirement no layer provides, and Effect.scoped refuses it" }, { code: "TS2345", line: 6, column: 120, kind: "own", why: "a copy (spread) is a plain object without the implementation's brand (Implemented): the AnyActorImpl parameter refuses it" }],
  "implementation/spread/ShemProvider.host, then a client/narrower": [{ code: "TS2345", line: 6, column: 49, kind: "cascade", why: "cascade: ShemProvider.host refused its argument, so the client's effect keeps a requirement no layer provides, and Effect.scoped refuses it" }, { code: "TS2345", line: 6, column: 120, kind: "own", why: "a copy (spread) is a plain object without the implementation's brand (Implemented): the AnyActorImpl parameter refuses it" }],
  "implementation/relabelled/TestRuntime.register, then invoke/same": [{ code: "TS2345", line: 6, column: 62, kind: "own", why: "a copy (spread) is a plain object without the implementation's brand (Implemented): the AnyActorImpl parameter refuses it" }],
  "implementation/relabelled/TestRuntime.register, then invoke/narrower": [{ code: "TS2345", line: 6, column: 62, kind: "own", why: "a copy (spread) is a plain object without the implementation's brand (Implemented): the AnyActorImpl parameter refuses it" }],
  "implementation/relabelled/ShemProvider.host, then a client/same": [{ code: "TS2345", line: 6, column: 49, kind: "cascade", why: "cascade: ShemProvider.host refused its argument, so the client's effect keeps a requirement no layer provides, and Effect.scoped refuses it" }, { code: "TS2345", line: 6, column: 120, kind: "own", why: "a copy (spread) is a plain object without the implementation's brand (Implemented): the AnyActorImpl parameter refuses it" }],
  "implementation/relabelled/ShemProvider.host, then a client/narrower": [{ code: "TS2345", line: 6, column: 49, kind: "cascade", why: "cascade: ShemProvider.host refused its argument, so the client's effect keeps a requirement no layer provides, and Effect.scoped refuses it" }, { code: "TS2345", line: 6, column: 120, kind: "own", why: "a copy (spread) is a plain object without the implementation's brand (Implemented): the AnyActorImpl parameter refuses it" }],
  "implementation/methods replaced/TestRuntime.register, then invoke/same": [{ code: "TS2353", line: 6, column: 71, kind: "own", why: "AnyActorImpl, the public parameter type, declares no _methods: the copy's _methods is an excess property, so the parameter type itself prevents swapping methods into a copy" }],
  "implementation/methods replaced/TestRuntime.register, then invoke/narrower": [{ code: "TS2353", line: 6, column: 71, kind: "own", why: "AnyActorImpl, the public parameter type, declares no _methods: the copy's _methods is an excess property, so the parameter type itself prevents swapping methods into a copy" }],
  "implementation/methods replaced/ShemProvider.host, then a client/same": [{ code: "TS2345", line: 6, column: 49, kind: "cascade", why: "cascade: ShemProvider.host refused its argument, so the client's effect keeps a requirement no layer provides, and Effect.scoped refuses it" }, { code: "TS2353", line: 6, column: 129, kind: "own", why: "AnyActorImpl, the public parameter type, declares no _methods: the copy's _methods is an excess property, so the parameter type itself prevents swapping methods into a copy" }],
  "implementation/methods replaced/ShemProvider.host, then a client/narrower": [{ code: "TS2345", line: 6, column: 49, kind: "cascade", why: "cascade: ShemProvider.host refused its argument, so the client's effect keeps a requirement no layer provides, and Effect.scoped refuses it" }, { code: "TS2353", line: 6, column: 129, kind: "own", why: "AnyActorImpl, the public parameter type, declares no _methods: the copy's _methods is an excess property, so the parameter type itself prevents swapping methods into a copy" }],
  "definition/methods spread/TestRuntime.invoke of its method/same": [{ code: "TS2322", line: 6, column: 98, kind: "own", why: "the spread methods lose MethodsOf's brand: refused at that property of the mutated definition" }],
  "definition/methods spread/TestRuntime.invoke of its method/narrower": [{ code: "TS2322", line: 6, column: 98, kind: "own", why: "the spread methods lose MethodsOf's brand: refused at that property of the mutated definition" }],
  "definition/methods spread/Actor.client, hosted D1/same": [{ code: "TS2345", line: 6, column: 63, kind: "cascade", why: "cascade: Actor.client refused the definition, so Effect.provide's argument is no Effect" }, { code: "TS2769", line: 6, column: 78, kind: "cascade", why: "cascade: no overload of Actor.client takes the definition (its methods not MethodsOf)" }, { code: "TS2322", line: 6, column: 100, kind: "own", why: "the spread methods lose MethodsOf's brand: refused at that property of the mutated definition" }],
  "definition/methods spread/Actor.client, hosted D1/narrower": [{ code: "TS2345", line: 6, column: 63, kind: "cascade", why: "cascade: Actor.client refused the definition, so Effect.provide's argument is no Effect" }, { code: "TS2769", line: 6, column: 78, kind: "cascade", why: "cascade: no overload of Actor.client takes the definition (its methods not MethodsOf)" }, { code: "TS2322", line: 6, column: 100, kind: "own", why: "the spread methods lose MethodsOf's brand: refused at that property of the mutated definition" }],
  "definition/methods spread/Actor.implement, registered/same": [{ code: "TS2345", line: 6, column: 127, kind: "own", why: "the definition with spread methods is no ActorDefinitionBase: Actor.implement refuses X" }, { code: "TS2345", line: 6, column: 166, kind: "position", why: "position: with the methods' types lost, the position's own handler cx.succeed(3) is typed against a void result" }, { code: "TS2345", line: 6, column: 199, kind: "cascade", why: "cascade: Actor.idFor refuses X too, for the same reason" }],
  "definition/methods spread/Actor.implement, registered/narrower": [{ code: "TS2345", line: 6, column: 127, kind: "own", why: "the definition with spread methods is no ActorDefinitionBase: Actor.implement refuses X" }, { code: "TS2345", line: 6, column: 166, kind: "position", why: "position: with the methods' types lost, the position's own handler cx.succeed(3) is typed against a void result" }, { code: "TS2345", line: 6, column: 199, kind: "cascade", why: "cascade: Actor.idFor refuses X too, for the same reason" }],
  "id/the other's/TestRuntime.invoke/same": [{ code: "TS2345", line: 6, column: 90, kind: "own", why: "the other definition's id is an ActorId of D2, passed where one of D1 is wanted" }],
  "id/the other's/TestRuntime.invoke/narrower": [{ code: "TS2345", line: 6, column: 90, kind: "own", why: "the other definition's id is an ActorId of D2, passed where one of D1 is wanted" }],
  "id/the other's/Actor.fromId, hosted D1/same": [{ code: "TS2345", line: 6, column: 95, kind: "own", why: "the other definition's id is an ActorId of D2, passed where one of D1 is wanted" }],
  "id/the other's/Actor.fromId, hosted D1/narrower": [{ code: "TS2345", line: 6, column: 95, kind: "own", why: "the other definition's id is an ActorId of D2, passed where one of D1 is wanted" }],
  "id/the other's/a handler's trigger.<call>, to the id/same": [{ code: "TS2345", line: 6, column: 259, kind: "own", why: "the other definition's id is an ActorId of D2, passed where one of D1 is wanted" }],
  "id/the other's/a handler's trigger.<call>, to the id/narrower": [{ code: "TS2345", line: 6, column: 259, kind: "own", why: "the other definition's id is an ActorId of D2, passed where one of D1 is wanted" }],
  "id/renamed/TestRuntime.invoke/same": [{ code: "TS2322", line: 6, column: 114, kind: "own", why: "the id's actor renamed to the other's name: that property's literal is not D1's name" }],
  "id/renamed/TestRuntime.invoke/narrower": [{ code: "TS2322", line: 6, column: 114, kind: "own", why: "the id's actor renamed to the other's name: that property's literal is not D1's name" }],
  "id/renamed/Actor.fromId, hosted D1/same": [{ code: "TS2322", line: 6, column: 119, kind: "own", why: "the id's actor renamed to the other's name: that property's literal is not D1's name" }],
  "id/renamed/Actor.fromId, hosted D1/narrower": [{ code: "TS2322", line: 6, column: 119, kind: "own", why: "the id's actor renamed to the other's name: that property's literal is not D1's name" }],
  "id/renamed/a handler's trigger.<call>, to the id/same": [{ code: "TS2322", line: 6, column: 283, kind: "own", why: "the id's actor renamed to the other's name: that property's literal is not D1's name" }],
  "id/renamed/a handler's trigger.<call>, to the id/narrower": [{ code: "TS2322", line: 6, column: 283, kind: "own", why: "the id's actor renamed to the other's name: that property's literal is not D1's name" }],
  "handle/bare id/succeedFor, from serving/same": [{ code: "TS2345", line: 6, column: 305, kind: "own", why: "an object with only the id is not an Incoming<Signature>" }],
  "handle/bare id/succeedFor, from serving/narrower": [{ code: "TS2345", line: 6, column: 305, kind: "own", why: "an object with only the id is not an Incoming<Signature>" }]
}
/** Definition mutants tsc refuses only downstream, never at the mutated expression (ticket 115): their exact lists, no
 *  entry own. A match is no catch and no harness error: it goes to the known cause `a3Known` names, printed as TODO. */
const a3Downstream: Readonly<Record<string, ReadonlyArray<A3Entry>>> = {
  "definition/renamed/TestRuntime.invoke of its method/same": [{ code: "TS2345", line: 6, column: 77, kind: "cascade", why: "rt.invoke refuses the id Actor.idFor made of the mutant, at Actor.idFor(\u2026)()'s start; Actor.idFor took the mutant (ticket 115)" }],
  "definition/renamed/TestRuntime.invoke of its method/narrower": [{ code: "TS2345", line: 6, column: 77, kind: "cascade", why: "rt.invoke refuses the id Actor.idFor made of the mutant, at Actor.idFor(\u2026)()'s start; Actor.idFor took the mutant (ticket 115)" }],
  "definition/renamed/Actor.client, hosted D1/same": [{ code: "TS2345", line: 6, column: 49, kind: "cascade", why: "the client's effect requires ActorAvailable of both names, which no layer provides: Effect.scoped refuses it; Actor.client took the mutant (ticket 115)" }],
  "definition/renamed/Actor.client, hosted D1/narrower": [{ code: "TS2345", line: 6, column: 49, kind: "cascade", why: "the client's effect requires ActorAvailable of both names, which no layer provides: Effect.scoped refuses it; Actor.client took the mutant (ticket 115)" }],
  "definition/renamed/Actor.implement, registered/same": [{ code: "TS2345", line: 6, column: 174, kind: "cascade", why: "rt.invoke refuses the id Actor.idFor made of X, at Actor.idFor(X)()'s start, not at X; Actor.idFor and Actor.implement took the mutant (ticket 115)" }],
  "definition/renamed/Actor.implement, registered/narrower": [{ code: "TS2345", line: 6, column: 174, kind: "cascade", why: "rt.invoke refuses the id Actor.idFor made of X, at Actor.idFor(X)()'s start, not at X; Actor.idFor and Actor.implement took the mutant (ticket 115)" }],
  "definition/the other's methods/TestRuntime.invoke of its method/same": [{ code: "TS2345", line: 6, column: 77, kind: "cascade", why: "rt.invoke refuses the id Actor.idFor made of the mutant, at Actor.idFor(\u2026)()'s start; Actor.idFor took the mutant (ticket 115)" }],
  "definition/the other's methods/TestRuntime.invoke of its method/narrower": [{ code: "TS2345", line: 6, column: 77, kind: "cascade", why: "rt.invoke refuses the id Actor.idFor made of the mutant, at Actor.idFor(\u2026)()'s start; Actor.idFor took the mutant (ticket 115)" }],
  "definition/the other's methods/Actor.client, hosted D1/same": [{ code: "TS2345", line: 6, column: 49, kind: "cascade", why: "the client's effect requires ActorAvailable of both names, which no layer provides: Effect.scoped refuses it; Actor.client took the mutant (ticket 115)" }],
  "definition/the other's methods/Actor.client, hosted D1/narrower": [{ code: "TS2345", line: 6, column: 49, kind: "cascade", why: "the client's effect requires ActorAvailable of both names, which no layer provides: Effect.scoped refuses it; Actor.client took the mutant (ticket 115)" }],
  "definition/the other's methods/Actor.implement, registered/same": [{ code: "TS2345", line: 6, column: 180, kind: "cascade", why: "rt.invoke refuses the id Actor.idFor made of X, at Actor.idFor(X)()'s start, not at X; Actor.idFor and Actor.implement took the mutant (ticket 115)" }],
  "definition/the other's methods/Actor.implement, registered/narrower": [{ code: "TS2345", line: 6, column: 159, kind: "position", why: "position: the position's own handler cx.succeed(3) against the other definition's Literal(2) result" }, { code: "TS2345", line: 6, column: 180, kind: "cascade", why: "rt.invoke refuses the id Actor.idFor made of X, at Actor.idFor(X)()'s start, not at X; Actor.idFor and Actor.implement took the mutant (ticket 115)" }]
}
/** The wrong-target self-test: a listed mutant, and a diagnostic it does not get (at its own refusal's column). */
const a3WrongTarget: { readonly key: string; readonly against: A3Diagnostic } | undefined = { key: "id/renamed/TestRuntime.invoke/same", against: { code: "TS2345", line: A3_LINE, column: 0 } }
const a3Parse = (e: string): A3Diagnostic | undefined => {
  const m = /^line (\d+), column (\d+): (TS\d+):/.exec(e)
  return m ? { code: m[3]!, line: Number(m[1]), column: Number(m[2]) } : undefined
}
const showDiagnostic = (d: A3Diagnostic) => `${d.code} at ${d.line}:${d.column}`
/** Where on the mutated line the mutated expression is (1-based columns, end exclusive): each place it is written (for
 *  "Actor.implement, registered", the initializer of `const X = <mutant>`), and each token `X` of the name that
 *  position binds it to, the token's own column only: not the call around it (`Actor.implement(X)`, `Actor.idFor(X)`).
 *  An own refusal elsewhere in such a call is a harness error (ticket 114). */
const a3Spans = (c: A3, i: number): ReadonlyArray<readonly [number, number]> => {
  const line = a3Program(c, i, false).text.split("\n")[A3_LINE - 1]!
  const x = a3Mutations[c.what].find(([m]) => m === c.mutation)![1]
  const spans: Array<readonly [number, number]> = []
  for (let at = line.indexOf(x); at >= 0; at = line.indexOf(x, at + 1)) spans.push([at + 1, at + 1 + x.length])
  if (line.includes(`const X = ${x}`)) for (const m of line.matchAll(/\bX\b/g)) spans.push([m.index + 1, m.index + 2])
  return spans
}

const a3 = (dir: string) => Effect.gen(function* () {
  const measuring = process.env.SHEM_TYPES_A3_CODES === "1", mutation = process.env.SHEM_TYPES_A3_MUTATION
  const cases = a3Cases().filter((c) => !measuring || mutation === undefined || c.mutation === mutation)
  for (const c of cases) coverage.a3.saw({ what: c.what, mutation: c.mutation, position: c.position, other: c.shape })
  const programs = cases.flatMap((c, i) => [a3Program(c, i, true), a3Program(c, i, false)])
  const compiled = yield* compile(dir, "a3", programs)
  console.log(`# A3: tsc read ${programs.length} programs (${cases.length} mutants and their originals) in ${compiled.ms} ms`)
  if (measuring) {
    // (the measurement: each program's diagnostics, nothing judged)
    for (const [i, c] of cases.entries()) {
      const [eo, em] = [compiled.errors[2 * i]!, compiled.errors[2 * i + 1]!]
      console.log(`# A3 diagnostics ${a3Key(c)}: original ${eo.length === 0 ? "accepted" : eo.join(" | ")}; mutant ${em.length === 0 ? "accepted" : `${em.length}: ${em.join(" | ")}`}; spans ${a3Spans(c, i).map(([f, t]) => `${f}-${t}`).join(" ")}`)
    }
    console.log(`# A3: the mutated line is line ${A3_LINE}; nothing judged (SHEM_TYPES_A3_CODES=1)`)
    return
  }
  // (the control: every original compiles, or no mutant is judged)
  const badOriginals = cases.flatMap((c, i) => compiled.errors[2 * i]!.length > 0 ? [`${showA3(c)}\n    ${compiled.errors[2 * i]![0]}`] : [])
  if (badOriginals.length > 0) return harnessError("A3 control: every original compiles", `${badOriginals.length} originals refused, so no mutant is judged; e.g. ${badOriginals[0]}`)
  ok(`A3 control: every original compiles (${cases.length})`)
  const unknownKeys = [...Object.keys(a3Expected), ...Object.keys(a3Downstream)].filter((k) => !cases.some((c) => a3Key(c) === k))
  if (unknownKeys.length > 0) return harnessError("A3 expected diagnostics", `listed for no case: ${unknownKeys.join(", ")}`)
  const counts = { refused: 0, same: 0, broken: 0, downstream: 0 }
  const groups = new Map<string, Array<string>>()
  const limits = new Map<string, number>()
  const refusedAsExpected = new Set<string>()
  let harnessed = 0
  for (const [i, c] of cases.entries()) {
    const em = compiled.errors[2 * i + 1]!
    const expected = a3Expected[a3Key(c)]
    if (em.length > 0) {
      const name = `A3 mutant ${a3Key(c)}`
      const downstream = a3Downstream[a3Key(c)]
      if (downstream !== undefined) {
        const got = em.map(a3Parse)
        if (got.length !== downstream.length || !got.every((d, k) => d !== undefined && d.code === downstream[k]!.code && d.line === downstream[k]!.line && d.column === downstream[k]!.column)) { harnessed++; harnessError(name, `tsc's diagnostics are not its listed downstream refusal\n  expected: ${downstream.map((e) => `${showDiagnostic(e)} (${e.kind})`).join(", ")}\n  got: ${em.join(" | ")}`); continue }
        counts.downstream++
        const g = `refused only downstream: ${c.what} ${c.mutation} at ${c.position}`
        groups.set(g, [...(groups.get(g) ?? []), `${showA3(c)}: ${downstream.map((e) => `${showDiagnostic(e)} ${e.kind}`).join(", ")}`])
        continue
      }
      if (expected === undefined) { harnessed++; harnessError(name, `refused, and no expected diagnostics are listed for it: ${em.join(" | ")}`); continue }
      const owns = expected.filter((e) => e.kind === "own")
      if (owns.length !== 1) { harnessed++; harnessError(name, `its expected list has ${owns.length} entries marked own, not one`); continue }
      const got = em.map(a3Parse)
      const same = got.length === expected.length && got.every((d, k) => d !== undefined && d.code === expected[k]!.code && d.line === expected[k]!.line && d.column === expected[k]!.column)
      if (!same) { harnessed++; harnessError(name, `tsc's diagnostics are not its expected list\n  expected: ${expected.map((e) => `${showDiagnostic(e)} (${e.kind})`).join(", ")}\n  got: ${em.join(" | ")}`); continue }
      const own = owns[0]!, spans = a3Spans(c, i)
      if (own.line !== A3_LINE || !spans.some(([f, t]) => own.column >= f && own.column < t)) { harnessed++; harnessError(name, `its own refusal, ${showDiagnostic(own)}, is not at the mutated expression (line ${A3_LINE}, columns ${spans.map(([f, t]) => `${f}-${t}`).join(" ")})`); continue }
      counts.refused++; refusedAsExpected.add(a3Key(c))
      console.log(`# A3 refused by its expected diagnostics: ${a3Key(c)}: ${expected.map((e) => `${showDiagnostic(e)} ${e.kind}`).join(", ")}`)
      continue
    }
    if (expected !== undefined) {
      const g = `expected refused (${expected.map(showDiagnostic).join(", ")}), accepted: ${c.what} ${c.mutation} at ${c.position}`
      groups.set(g, [...(groups.get(g) ?? []), showA3(c)])
      continue
    }
    const [ro, rm] = yield* Effect.promise(() => Promise.all([a3Run(compiled.modules[`a3n${i}o`]), a3Run(compiled.modules[`a3n${i}m`])]))
    if (ro === rm) { counts.same++; continue }
    const limit = a3Limit(c)
    if (limit) { limits.set(limit, (limits.get(limit) ?? 0) + 1); continue }
    counts.broken++
    const g = `accepted, and not treated as the original: ${c.what} ${c.mutation} at ${c.position}`
    groups.set(g, [...(groups.get(g) ?? []), `${showA3(c)}\n    original: ${ro.slice(0, 300)}\n    mutant:   ${rm.slice(0, 300)}`])
  }
  totals.cases += cases.length; totals.agree += counts.refused + counts.same; totals.limits += [...limits.values()].reduce((a, b) => a + b, 0)
  totals.disagree += counts.broken + counts.downstream
  console.log(`# A3: ${cases.length} mutants; ${counts.refused} refused by tsc at the mutant, ${counts.downstream} refused only downstream (ticket 115, a known cause), ${counts.same} accepted and run as the original, ${counts.broken} accepted and run otherwise; ${[...limits.values()].reduce((a, b) => a + b, 0)} at documented limits`)
  for (const [l, n] of limits) console.log(`#   limit (${n}): ${l}`)
  if (harnessed > 0) return
  verdictLines("A3: a mutated implementation, definition, id or handle is refused by tsc, or run as the original", groups, a3Known)
  // (the self-test, counted only if its target was refused by its own expected diagnostic)
  if (a3WrongTarget === undefined) return harnessError("A3 wrong-target", "no wrong-target self-test is listed")
  const t = a3WrongTarget as { readonly key: string; readonly against: A3Diagnostic }
  const at = cases.findIndex((c) => a3Key(c) === t.key)
  if (at < 0 || !refusedAsExpected.has(t.key)) return harnessError("A3 wrong-target", `its target, ${t.key}, was not refused by its own expected diagnostic`)
  const own = a3Expected[t.key]!.find((e) => e.kind === "own")!
  const against = { ...t.against, column: own.column }
  if (own.code === against.code) return harnessError("A3 wrong-target", `${against.code} is ${t.key}'s own refusal's code`)
  const got = compiled.errors[2 * at + 1]!.map(a3Parse)
  if (!got.some((d) => d !== undefined && d.code === against.code && d.line === against.line && d.column === against.column)) ok(`A3 wrong-target: ${t.key} (own ${showDiagnostic(own)}) judged against ${showDiagnostic(against)}: not refused`)
  else notOk("A3 wrong-target", `${t.key} judged against ${showDiagnostic(against)}: refused, so diagnostics are not told apart`)
})


// ---------------------------------------------------------------- reporting, with known root causes

/** A root cause already found (a regression in test/adversarial-gen-types.ts): its findings print as a marked
 *  (`# TODO`) check of their own, which does not fail the file, while the rest of the property guards everything else. */
interface KnownCause { readonly bucket: string; readonly note: string; readonly test: (group: string, detail: string) => boolean }
/** One check line per property, and one per known cause (met or not). */
const verdictLines = (name: string, groups: ReadonlyMap<string, ReadonlyArray<string>>, known: ReadonlyArray<KnownCause>) => {
  const byCause = new Map<string, Array<[string, ReadonlyArray<string>]>>()
  const unknown: Array<[string, ReadonlyArray<string>]> = []
  for (const [g, ds] of groups) {
    const k = known.find((k) => k.test(g, ds[0] ?? ""))
    if (k) byCause.set(k.bucket, [...(byCause.get(k.bucket) ?? []), [g, ds]]); else unknown.push([g, ds])
  }
  const show = (gs: ReadonlyArray<[string, ReadonlyArray<string>]>) => gs.map(([g, ds]) => `${g} (${ds.length})\n  e.g. ${ds[0]}`).join("\n")
  if (unknown.length === 0) ok(name); else notOk(name, show(unknown))
  for (const k of known) {
    const met = byCause.get(k.bucket)
    if (met) console.log(`not ok - ${name} [${k.bucket}] # TODO known: ${k.note}\n  ${show(met).split("\n").join("\n  ")}`)
    else console.log(`ok - ${name} [${k.bucket}] # TODO known, not met in these runs (once fixed, remove the mark)`)
  }
}
// (A1's and A2's: none open, the causes this suite found, test/adversarial-gen-types.ts, are fixed; add one here as a
// bucket while a new one is open. A3's: ticket 115, open)
const a1Known: ReadonlyArray<KnownCause> = []
const a2Known: ReadonlyArray<KnownCause> = []
const a3Known: ReadonlyArray<KnownCause> = [{
  bucket: "ticket 115: a definition's identity checked only downstream",
  note: "ticket 115: Actor.idFor and Actor.client take a definition renamed ({ ...D1, name: D2.name }) or given another's methods ({ ...D1, methods: D2.methods }); tsc refuses it only where the id is used (at Actor.idFor(…)()'s start) or through the client's unmet ActorAvailable requirement, never where the definition is taken",
  test: (g) => g.startsWith("refused only downstream:")
}]

// ---------------------------------------------------------------- comparing the oracles

type Outcome = "agree" | "hole" | "over-refusal" | "meaningless"
interface Judged { readonly show: string; readonly errors: ReadonlyArray<string>; readonly verdict: Verdict; readonly outcome: Outcome; readonly limit?: string }

/** Report the disagreements of one property, grouped: the smallest program of each group, and the allowlisted limits hit. */
const report = (name: string, judged: ReadonlyArray<Judged>, groupOf: (j: Judged) => string) => {
  const counts = { agree: 0, hole: 0, "over-refusal": 0, meaningless: 0 } as Record<Outcome, number>
  const limits = new Map<string, number>()
  const groups = new Map<string, Array<Judged>>()
  for (const j of judged) {
    if (j.outcome !== "agree" && j.limit !== undefined) { limits.set(j.limit, (limits.get(j.limit) ?? 0) + 1); continue }
    counts[j.outcome]++
    if (j.outcome !== "agree") { const g = `${j.outcome}: ${groupOf(j)}`; groups.set(g, [...(groups.get(g) ?? []), j]) }
  }
  totals.cases += judged.length; totals.agree += counts.agree; totals.limits += [...limits.values()].reduce((a, b) => a + b, 0)
  totals.disagree += counts.hole + counts["over-refusal"] + counts.meaningless
  console.log(`# ${name}: ${judged.length} programs; ${counts.agree} agree, ${counts.hole} holes, ${counts["over-refusal"]} over-refusals, ${counts.meaningless} meaningless operations accepted; ${[...limits.values()].reduce((a, b) => a + b, 0)} at documented limits`)
  for (const [l, n] of limits) console.log(`#   limit (${n}): ${l}`)
  if (groups.size === 0) return ok(name)
  notOk(name, [...groups].map(([g, js]) => {
    const j = js[0]!
    return `${g} (${js.length})\n  e.g. ${j.show}\n  tsc: ${j.errors.length === 0 ? "accepted" : j.errors[0]}\n  run: ${j.verdict.k}${"how" in j.verdict ? ` (${j.verdict.how.slice(0, 600)})` : ""}`
  }).join("\n"))
}

// ---------------------------------------------------------------- the suite


/** Which shapes each property generated (decision 289): a declared shape never generated fails the suite. */
const coverage = {
  a4: new Coverage("types-grammar A4", Object.values(a4Dims)),
  a1: new Coverage("types-grammar A1", [dimension("position", positions.map((p) => p.name)), dimension("axis", actorAxes), ...Object.values(a1Common), a1Make, a1Pair]),
  a3: new Coverage("types-grammar A3", [dimension("what", Object.keys(a3Mutations)), dimension("mutation", [...new Set(Object.values(a3Mutations).flatMap((ms) => ms.filter(([m]) => m !== "itself").map(([m]) => m)))]),
    dimension("position", Object.values(a3Positions).flatMap((ps) => ps.map(([p]) => p))), dimension("other", ["same", "narrower"])])
}
const program = Effect.gen(function* () {
  const started = Date.now()
  const dir = scratch()
  if (only === undefined || only === "A4") yield* a4(dir)
  if (only === undefined || only === "A1") yield* a1(dir)
  if (only === undefined || only === "A3") yield* a3(dir)
  if (only === undefined || only === "A4") { if (!coverage.a4.report()) failures++ }
  if (only === undefined || only === "A1") { if (!coverage.a1.report()) failures++ }
  // (a measurement of A3's diagnostics, SHEM_TYPES_A3_CODES=1, judges nothing, its coverage neither)
  if ((only === undefined || only === "A3") && process.env.SHEM_TYPES_A3_CODES !== "1") { if (!coverage.a3.report()) failures++ }
  console.log(`# summary: ${totals.programs} programs compiled; ${totals.cases} verdicts compared (A1's runs included), ${totals.agree} agreeing, ${totals.limits} at documented limits, ${totals.disagree} disagreeing (known causes included); ${Date.now() - started} ms (seed ${seed}; in ${dir})`)
})

const a4 = (dir: string) => Effect.gen(function* () {
  // (every pair of shapes of the eight dimensions, decision 289; the representative within a pair's row is the row)
  const dims = Object.values(a4Dims) as ReadonlyArray<Dimension>
  const rows = pairwise(dims, rng(seedOf(`${seed}/types-grammar/A4`)))
  const unique = [...new Map(rows.map(a4Case).map((c) => [JSON.stringify(c), c])).values()]
  for (const c of unique) coverage.a4.saw({ context: c.ctx, op: c.op, result: c.result, error: c.error ? "yes" : "no", emits: c.emits ? "yes" : "no", receives: c.receives ? "yes" : "no", argument: c.arg, "child key": c.childKey })
  const programs = unique.map((c, i) => a4Program(c, i))
  // (each distinct skeleton once without its operation: a control, which must compile, or the generator is wrong)
  const controls = [...new Map(unique.map((c, i) => [JSON.stringify({ ...c, op: "" }), { c, p: a4Program(c, i, "c") }])).values()]
  // (the other members of a case's family, run, not judged by tsc)
  const siblings = unique.flatMap((c, i) => family(c.ctx).filter((x) => x !== c.ctx).map((ctx) => ({ i, ctx, p: a4Program({ ...c, ctx }, i, "s") })))
  const compiled = yield* compile(dir, "a4", [...programs, ...controls.map((x) => x.p), ...siblings.map((s) => s.p)])
  console.log(`# A4: tsc read ${programs.length} programs, ${controls.length} controls and ${siblings.length} siblings in ${compiled.ms} ms (${compiled.batches} batches, ${parallel} at once)`)
  // (a control whose skeleton the guide refuses, the actor's own stopping turn, may be refused; its cases are)
  const badControl = controls.findIndex((x, i) => compiled.errors[programs.length + i]!.length > 0 && skeletonRule(x.c) === undefined)
  if (badControl >= 0) {
    notOk("A4: every control (a case's program without its operation) compiles", `${controls[badControl]!.p.show}\n${compiled.errors[programs.length + badControl]!.join("\n")}\n(in ${dir})`)
    return
  }
  const mod = compiled.modules
  let conventions = 0
  const judged = unique.map((c, i): Judged => {
    const errors = compiled.errors[i]!
    const accepted = errors.length === 0
    const verdict = combine([
      runtimeVerdict(mod[programs[i]!.key], a4Triggers(c), mod.TestRuntime),
      ...siblings.filter((s) => s.i === i).map((s) => runtimeVerdict(mod[s.p.key], a4Triggers({ ...c, ctx: s.ctx }), mod.TestRuntime))
    ])
    const rule = a4Rule(c)
    const outcome: Outcome = accepted
      ? (rule !== undefined || verdict.k === "refused" ? "hole" : verdict.k === "ignored" ? "meaningless" : "agree")
      : (rule === undefined && verdict.k === "taken" ? "over-refusal" : "agree")
    if (!accepted && rule !== undefined && verdict.k === "taken") conventions++
    const limit = outcome === "agree" ? undefined : a4Limit(c, outcome, verdict)
    if (debug) console.error(`# ${programs[i]!.show}: tsc ${accepted ? "accepted" : errors[0]}; rule ${rule ?? "ok"}; run ${JSON.stringify(verdict).slice(0, 300)}`)
    return { show: `${programs[i]!.show}${rule ? ` [the rules: ${rule}]` : ""}`, errors, verdict, outcome, ...(limit ? { limit } : {}) }
  })
  console.log(`# A4: ${conventions} programs the run time takes are refused by the guide's rules (and by tsc): values of another type, arguments left out`)
  report("A4: tsc's verdict on an operation in a context is the run time's (refused, taken, or ignored) and the guide's rules", judged,
    (j) => j.show.replace(/ \(.*$/, ""))
})

/** Disagreements the guide or the decisions document as limits: counted, not failed. */
const a4Limit = (c: A4, o: Outcome, v: Verdict): string | undefined => {
  const node = nodeOf(c.ctx)
  if (o === "hole" && c.ctx === "inv.received" && !c.receives && v.k === "refused" && v.how.includes("on.received would never run") && a4Rule(c) === undefined)
    return "the guide (Handlers): a handler that could never run (received where nothing is received) is refused when the implementation is built"
  if (o === "hole" && c.ctx === "req.received" && !c.emits && v.k === "refused" && /never run/.test(v.how) && a4Rule(c) === undefined)
    return "the guide (Handlers): a handler that could never run (a request's received, its callee yielding nothing) is refused when the implementation is built"
  if (o === "hole" && c.ctx === "actor.stop" && v.k === "refused" && v.how.startsWith("build"))
    return "the guide (Handlers): a handler that could never run (an actor's own stopping) is refused when the implementation is built"
  if (o === "hole" && c.result === "unknown" && (c.op === "succeedUndefined" || c.op === "succeedForCaller") && v.k === "refused" && /Expected JSON value/.test(v.how))
    return "the guide (Definitions): a value its Schema cannot carry as JSON is refused as a defect (Schema.Unknown carries JSON values; undefined is none)"
  if (o === "meaningless" && c.ctx === "actor.method" && voidMember(c.result) && (c.op === "succeed" || c.op === "succeedNone" || c.op === "succeedUndefined" || c.op === "succeedForCaller"))
    return "redundant: a one-turn method whose result has a void member ends by itself with undefined (decisions 254, 255); succeed() says it again"
  if (o === "meaningless" && c.ctx === "actor.start" && (c.op === "succeedForServing" || c.op === "interruptServing"))
    return "vacuous: the actor's own on.start runs when it is created, before any invocation is delivered, so serving is always empty there (nothing wrong can be done with it)"
  if (o === "over-refusal" && c.childKey === "pattern spread" && (c.op === "call" || c.op === "callNone" || c.op === "request" || c.op === "requestNone" || c.op === "trigger"))
    return "the guide (Children): a pattern-keyed record spread among other children loses its pattern (TypeScript drops a spread's index signatures), so decision 313 cannot refuse it and its child is not in the types: give each child a literal key"
  if (o === "over-refusal" && c.op === "selfCall" && node !== "actor")
    return "the guide (Checked at compile time): a request's or a mode's self names no actor type (`Actor.Id<string>`), so a trigger to its actor's own method cannot take it as its actor"
  return undefined
}

Effect.runPromise(program).then(() => process.exit(harness ? 2 : failures > 0 ? 1 : 0), (e) => { console.log(`harness error - types-grammar: crashed: ${e instanceof Error ? e.message : String(e)}`); console.error(e); process.exit(2) })
