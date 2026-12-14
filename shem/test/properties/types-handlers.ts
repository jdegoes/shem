/**
 * Property suite: what each handler sees. Generated TypeScript programs over Shem's API, in the style of
 * `types-requirements.ts`: the compiler is the type oracle, a run on `TestRuntime` the run-time oracle. The subject:
 * the context field the types give each handler for its message (`on.start`'s `argument`, `on.received`'s and
 * `on.emitted`'s `element`, `on.response`'s `response` and `on.ended`'s `outcome`, both Effect Exits, `on.stop`'s
 * `reason`, and a one-turn method's `argument`, decision 373), against what the run time delivers there. The field's
 * type must hold every value the run time can deliver and nothing it cannot, so each program is probed both ways:
 *
 * - every value a run delivered to the handler (over every scenario of the callee and every way the program's
 *   choices go) is written back as a literal (an Exit as `Exit.succeed`, `Exit.fail` or `Exit.interrupt`) and
 *   assigned to the field's type: tsc must accept it;
 * - values the signature makes impossible (a value of no part's type, an outcome no invocation ends with) are
 *   assigned too: tsc must refuse them;
 * - the program without probes (the scaffolding: the node, its calls or modes, its `request` or `enter`, the callee)
 *   is a correct program: tsc must accept it, and the run time must build and run it without a defect of its own.
 *
 * A two-phase run: the programs are first run (Node strips the types) and every handler's field recorded; then the
 * probes are written from those records and the whole set compiled. Dimensions, each declared with its shapes
 * (`shapes.ts`, decision 289: every shape, not random samples):
 *
 * - the site: the handler and the machine role it is placed at (`start`, `received`, `emitted`, `response`, `ended`,
 *   `stop`, a one-turn method), each valid pair (an actor: start, emitted, response, ended, method; a method's
 *   machine and a handled call: start, received, emitted, response, stop; a mode: start, emitted, response, stop);
 * - the signature's shape, of the call the node makes, of the method its machine (or one-turn handler) serves and of
 *   the handled call's callee: argument void / optional / union / never, result void / union / never, error none /
 *   union, emits none / one / union, receives or not;
 * - where the node's call sits: `Call.one`, `Call.many`, its `modes` table (a mode that is a call), a union slot
 *   (`c ? Call.one(T) : Call.many(T)`), a string enum's member as the key (since decision 313 a calls record's keys
 *   are string literals: a pattern or a number key is refused where it is given, `types-slots.ts`), `Call.linked`;
 * - how the call's definition is reached: directly, as a union definition (`c ? Q.methods.m : Q.methods.m2`,
 *   whose second member has other parts), through a generic helper (the definition and the calls record each
 *   passed through one), through an annotation (`const T: Actor.Method<…> = …`).
 *
 * The handler under test also does, one at a time, the operations its slot and role offer: `request.<call>` and
 * `enter` with an argument of no part's type, without the actor's id, with another actor's id, with a key on a call
 * that is not many, on a call or mode the node has not; `trigger.<call>` (decision 380: a trigger names its call, as a
 * request does) on a call the node has not, a mode or a linked call, without the actor's id, with another actor's id,
 * with a wrong argument; its own `emit`, `succeed`, `fail`, `send` and the `...For` forms with values of no part's type, or
 * where it has no caller. tsc must refuse each; the allowed ones beside them (a keyed request on a many call, a
 * trigger, an element emitted or sent where one is carried) must compile and run without a defect.
 *
 * Rows: site, slot and reach in full (every combination), the signature's dimensions turning with them; then
 * every pair across all of them. Coverage is reported per shape, and a declared shape never generated fails the
 * suite, as does a site whose handler no run reached (its positive probes would be vacuous).
 *
 * A second part does the same for what a client sees: the result, error and element types of a call through each
 * client form (`Actor.client`, `Fn.client`, `Actor.messageClient`, TestRuntime's message client and
 * `Actor.methodClient` over it), reached directly, as a union definition, through a generic helper or an
 * annotation, against what the memory provider or TestRuntime answers (see `clientPart`).
 *
 * Pass 108 found five holes with it, all fixed (`test/adversarial108-types.ts`). Documented limits are classified,
 * not reported: a `received` handler where nothing
 * is received (refused when built, decision 262), a one-turn method that cannot end (a defect, decisions 253-255).
 *
 * Environment: as `types-requirements.ts` (`SHEM_SOURCE`, `SHEM_PROPERTY_SCRATCH`, `SHEM_TYPES_BATCH`,
 * `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_DEBUG`); `SHEM_HANDLERS_ONLY=handlers` skips the client part.
 */
import { Effect } from "effect"
import { spawn } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { seed } from "./common.js"
import { Coverage, dimension, pairwise, product, rng, seedOf } from "./shapes.js"
import type { Dimension, Row } from "./shapes.js"
import { tempDir } from "../temp.js"

const here = dirname(fileURLToPath(import.meta.url))
const source = process.env.SHEM_SOURCE ?? resolve(here, "../../..")
const tsc = join(source, "node_modules/.bin/tsc")
const shemUrl = pathToFileURL(resolve(here, "../../src/shem/index.js")).href
const effectUrl = import.meta.resolve("effect")
const debug = process.env.SHEM_PROPERTY_DEBUG !== undefined

let failures = 0
const ok = (name: string) => console.log(`ok - ${name}`)
const notOk = (name: string, detail: string) => { failures++; console.log(`not ok - ${name}\n  ${detail.split("\n").join("\n  ")}`) }

// ---------------------------------------------------------------- the dimensions

const sites = [
  "actor.start", "actor.emitted", "actor.response", "actor.ended", "actor.method",
  "invocation.start", "invocation.received", "invocation.emitted", "invocation.response", "invocation.stop",
  "request.start", "request.received", "request.emitted", "request.response", "request.stop",
  "mode.start", "mode.emitted", "mode.response", "mode.stop"
] as const
const site = dimension("site", sites)
const handlerDim = dimension("handler", ["start", "received", "emitted", "response", "ended", "stop", "method"] as const)
const roleDim = dimension("role", ["actor", "invocation", "request", "mode"] as const)
const argument = dimension("argument", ["void", "optional", "union", "never"] as const)
const result = dimension("result", ["void", "union", "never"] as const)
const error = dimension("error", ["none", "union"] as const)
const emits = dimension("emits", ["none", "one", "union"] as const)
const receives = dimension("receives", ["no", "yes"] as const)
const slot = dimension("slot", ["one", "many", "modes", "unionSlot", "enumKey", "linked"] as const)
const reach = dimension("reach", ["direct", "unionDefinition", "generic", "annotation"] as const)
type Site = typeof sites[number]
type Arg = typeof argument.shapes[number]; type Res = typeof result.shapes[number]; type Err = typeof error.shapes[number]
type Yld = typeof emits.shapes[number]; type Rcv = typeof receives.shapes[number]
type SlotShape = typeof slot.shapes[number]; type Reach = typeof reach.shapes[number]
const roleOf = (s: Site) => s.slice(0, s.indexOf(".")) as "actor" | "invocation" | "request" | "mode"
const handlerOf = (s: Site) => s.slice(s.indexOf(".") + 1) as typeof handlerDim.shapes[number]

interface Case {
  readonly row: Row
  readonly site: Site; readonly arg: Arg; readonly res: Res; readonly err: Err; readonly yld: Yld; readonly rcv: Rcv
  readonly slot: SlotShape; readonly reach: Reach
}
const showCase = (c: Case) => `${c.site}; signature (argument ${c.arg}, result ${c.res}, error ${c.err}, emits ${c.yld}, receives ${c.rcv}); child ${c.slot}, reached ${c.reach}`

// ---------------------------------------------------------------- signatures, as Schemas and as values

const NS = "Schema.Union([Schema.Number, Schema.String])"
/** The signature's spec (`second`: Q.methods.m2's, a union definition's other member, with other parts). */
const spec = (c: Case, second = false): string => {
  const parts: Array<string> = []
  if (c.arg !== "void") parts.push(`argument: ${{ optional: "Schema.Union([Schema.Number, Schema.Undefined])", union: NS, never: "Schema.Never" }[c.arg]}`)
  if (c.res !== "void") parts.push(`result: ${c.res === "never" ? "Schema.Never" : second ? "Schema.Boolean" : NS}`)
  if (c.err === "union") parts.push(`error: ${second ? `Schema.Literal("e3")` : `Schema.Literals(["e1", "e2"])`}`)
  if (c.yld !== "none") parts.push(`emits: ${second ? "Schema.Boolean" : c.yld === "one" ? "Schema.Number" : NS}`)
  if (c.rcv === "yes") parts.push(`receives: ${second ? "Schema.Boolean" : NS}`)
  return `{ ${parts.join(", ")} }`
}
/** The signature as a type, for an annotation (`Actor.Method<…>`). */
const sigType = (c: Case, owner: string, name: string): string =>
  `{ readonly name: "${name}"; readonly owner: "${owner}"; readonly argument: ${{ void: "void", optional: "number | undefined", union: "string | number", never: "never" }[c.arg]}; `
  + `readonly result: ${{ void: "void", union: "string | number", never: "never" }[c.res]}; readonly error: ${c.err === "union" ? `"e1" | "e2"` : "never"}; `
  + `readonly emits: ${{ none: "never", one: "number", union: "string | number" }[c.yld]}; readonly receives: ${c.rcv === "yes" ? "string | number" : "never"} }`
type V = undefined | number | string | boolean
const argValues = (a: Arg): ReadonlyArray<V> => ({ void: [undefined], optional: [undefined, 1], union: [1, "a"], never: [] } as Record<Arg, ReadonlyArray<V>>)[a]
const resultValues = (r: Res, second = false): ReadonlyArray<V> => r === "void" ? [undefined] : r === "never" ? [] : second ? [true] : [2, "s"]
const errorValues = (e: Err, second = false): ReadonlyArray<V> => e === "none" ? [] : second ? ["e3"] : ["e1", "e2"]
const yieldValues = (y: Yld, second = false): ReadonlyArray<V> => y === "none" ? [] : second ? [false] : y === "one" ? [3] : [3, "y"]
const receiveValues = (r: Rcv): ReadonlyArray<V> => r === "yes" ? [4, "r"] : []
/** The argument a call or entry passes (never: no call is made). */
const callArg = (a: Arg): string | undefined => a === "never" ? undefined : a === "void" ? "undefined" : "1"

/** A JavaScript literal of a recorded value (an Exit, recorded by `ex`, as the Exit constructor that makes it). */
const lit = (v: unknown, path: ReadonlyArray<string> = []): string => {
  if (v === undefined) return "undefined"
  if (v === null) return "null"
  if (typeof v === "number" || typeof v === "boolean") return String(v)
  if (typeof v === "string") return JSON.stringify(v)
  if (Array.isArray(v)) return `[${v.map((x, i) => lit(x, [...path, String(i)])).join(", ")}]`
  const o = v as Record<string, unknown>
  // (an Exit, as the run's copy records it: `ex` in the preamble)
  if (path.length === 0 && typeof o["~exit"] === "string") return o["~exit"] === "success" ? `Exit.succeed(${lit(o["value"], ["value"])})` : o["~exit"] === "failure" ? `Exit.fail(${lit(o["error"], ["error"])})` : "Exit.interrupt()"
  return `{ ${Object.keys(o).map((k) => `${JSON.stringify(k)}: ${lit(o[k], [...path, k])}`).join(", ")} }`
}

// ---------------------------------------------------------------- a program

/** One end of an invocation per scenario: its outputs (`E` the ops' holder), or a throw (the caller hears it
 *  interrupted). Scenarios: each result, each error, then a crash; the elements first in each. */
const scenarios = (c: Case, second: boolean, E: string, own = true): ReadonlyArray<string> => {
  const emits = own ? yieldValues(c.yld, second).map((v) => `${E}.emit(${lit(v)})`) : []
  const out: Array<string> = []
  for (const r of resultValues(c.res, second)) out.push(`return [${[...emits, `${E}.succeed(${lit(r)})`].join(", ")}]`)
  for (const e of errorValues(c.err, second)) out.push(`return [${[...emits, `${E}.fail(${lit(e)})`].join(", ")}]`)
  if (out.length === 0) out.push(`return [${emits.join(", ")}]`)
  out.push(`throw new Error("scenario-interrupt")`)
  return out
}
const switchOf = (cases: ReadonlyArray<string>): string =>
  `{ switch (SC.i % ${cases.length}) { ${cases.map((s, i) => i === cases.length - 1 ? `default: ${s}` : `case ${i}: ${s}`).join("; ")} } }`
const scenarioCount = (c: Case): number => Math.max(2, scenarios(c, false, "x").length, scenarios(c, true, "x").length)

/** The child's key in the calls (or modes) record, in a handler table, as `request`'s (or `enter`'s) name, and at run
 *  time. A modes slot is the node's `modes` table, its one mode `a`. */
const keyOf = (s: SlotShape) => ({
  record: s === "enumKey" ? "[E.C]" : s === "modes" ? "a" : "c",
  table: s === "enumKey" ? "[E.C]" : s === "modes" ? "a" : "c",
  request: s === "enumKey" ? "cx.request[E.C]" : "cx.request.c",
  runtime: s === "enumKey" ? "cc" : s === "modes" ? "a" : "c"
})
/** The context field a handler's message gives it (a response and an outcome are Exits). */
const fieldOf = (h: typeof handlerDim.shapes[number]): string =>
  ({ start: "argument", received: "element", emitted: "element", response: "response", ended: "outcome", stop: "reason", method: "argument" })[h]
const isExit = (h: typeof handlerDim.shapes[number]) => h === "response" || h === "ended"

/** A program's text, with the probes given (none: the run's copy, and the scaffolding check). */
interface Probe { readonly kind: "positive" | "negative"; readonly line: string; readonly what: string }
/** An operation the handler under test may do (`OP === index`): one the guide's rules allow (tsc accepts it, the run
 *  time takes it without a defect), or one they forbid (tsc refuses it). */
interface Op { readonly kind: "allowed" | "forbidden"; readonly expr: string; readonly what: string }
const programText = (c: Case, key: string, probes: ReadonlyArray<Probe>, ops: ReadonlyArray<Op> = []): { readonly text: string; readonly probeAt: ReadonlyArray<number>; readonly expectedAt: ReadonlyArray<number>; readonly opAt: ReadonlyArray<number> } => {
  const role = roleOf(c.site), h = handlerOf(c.site)
  const k = keyOf(c.slot)
  const target = c.reach === "unionDefinition" ? "Call.handled(TU, {})" : c.reach === "annotation" ? "TA" : c.reach === "generic" ? "via(Q.methods.m)" : "Q.methods.m"
  const slotExpr = { one: `Call.one(${target})`, many: `Call.many(${target})`, modes: target, unionSlot: `c2 ? Call.one(${target}) : Call.many(${target})`, enumKey: `Call.one(${target})`, linked: `Call.linked(${target})` }[c.slot]
  const kidsRaw = `{ ${k.record}: ${slotExpr} }`
  const kidsRec = c.reach === "generic" ? `mk(${kidsRaw})` : kidsRaw
  // (a modes slot is the node's `modes` table; every other, its `calls`)
  const kids = `${c.slot === "modes" ? "modes" : "calls"}: ${kidsRec}`
  // (a linked call starts with its machine; one taking never cannot, and the program says so with `as never`)
  const startWith = c.slot !== "linked" ? "" : `startWith: { c: () => ({ to: Actor.idFor(Q)()${{ void: "", optional: ", argument: 1", union: ", argument: 1", never: ", argument: undefined as never" }[c.arg]} }) }, `
  const a = callArg(c.arg)
  const startC = a === undefined || c.slot === "linked" ? "[]"
    : c.slot === "modes" ? `[cx.enter("a", ${a}, Actor.idFor(Q)())]`
    : c.slot === "many" ? `[${k.request}(${a}, Actor.idFor(Q)(), { key: "k1" })]`
    : `[${k.request}(${a}, Actor.idFor(Q)())]`
  // the handler under test: its probes, the record of what it saw, and its outputs
  const lines: Array<string> = []
  const probeAt: Array<number> = []
  const expectedAt: Array<number> = []
  const opAt: Array<number> = []
  const body = (label: string, outputs: string): string => {
    const id = `__H${handlerBodies.size}__`
    handlerBodies.set(id, { label, outputs })
    return id
  }
  const handlerBodies = new Map<string, { label: string; outputs: string }>()
  const tested = (outputs: string) => `(cx) => ${body(c.site, outputs)}`
  const plain = (outputs: string) => `(cx) => ${outputs}`
  const childTables = (forSite: boolean) => {
    const y = h === "emitted" && forSite ? `emitted: { ${k.table}: ${tested("[]")} }, ` : ""
    const d = h === "response" && forSite ? `response: { ${k.table}: ${tested("[]")} }, ` : ""
    return y + d
  }
  const subEnd = switchOf(scenarios(c, false, "cx").map((s) => s.startsWith("throw") ? "return []" : s))
  // (a one-turn method ends in its turn: the crash scenario ends as the first does)
  const ends = scenarios(c, false, "cx"), turnEnd = switchOf(ends.map((s) => s.startsWith("throw") ? (ends[0]!.startsWith("throw") ? "return []" : ends[0]!) : s))
  const decls: Array<string> = [
    `  const SC = { i: 0 }`,
    `  const LOG: Array<readonly [string, unknown]> = []`,
    `  const rec = (label: string, seen: unknown) => { LOG.push([label, seen]) }`,
    `  enum E { C = "cc" }`,
    `  const Q = Actor.define("q", { methods: { m: ${spec(c)}, m2: ${spec(c, true)} } })`,
    c.arg === "never"
      ? `  const q = Actor.implement(Q)({ methods: { m: (x) => { throw new Error("scenario-interrupt") }, m2: (x) => { throw new Error("scenario-interrupt") } } })`
      : `  const q = Actor.implement(Q)({ methods: { m: Method.implement(Q.methods.m)({ on: { start: (x) => ${switchOf(scenarios(c, false, "x"))} } }), m2: Method.implement(Q.methods.m2)({ on: { start: (x) => ${switchOf(scenarios(c, true, "x"))} } }) } })`,
    `  const R = Actor.define("r", { methods: { x: ${spec(c)}, fin: {} } })`,
    `  const r = Actor.implement(R)({ methods: { x: Method.implement(R.methods.x)({ on: { start: (cx) => [${yieldValues(c.yld).map((v) => `cx.emit(${lit(v)})`).join(", ")}] } }), fin: (cx) => Object.values(cx.serving.x).map((h) => cx.interrupt(h)) } })`,
    `  const TU = c1 ? Q.methods.m : Q.methods.m2`,
    `  const TA: Actor.Method<${sigType(c, "q", "m")}> = Q.methods.m`,
    `  const via = <D,>(d: D): D => d`,
    `  const mk = <X,>(x: X) => x`,
    `  const slotC = () => ${slotExpr}`,
    `  void [TU, TA, via, mk, slotC, E]`,
    `  const P = Actor.define("p", { methods: { sub: ${spec(c)}, v: {}, v2: {} } })`
  ]
  const handlersOf = (): string => {
    const parts: Array<string> = [`start: ${h === "start" ? tested(startC) : plain(startC)}`]
    if (h === "received") parts.push(`received: ${tested("[]")}`)
    if (h === "stop") parts.push(`stop: ${tested("[]")}`)
    return `{ ${childTables(true)}${parts.join(", ")} }`
  }
  let impl: string
  switch (role) {
    case "actor": {
      const sub = h === "method" ? tested(turnEnd.replace(/^\{ /, "(() => { ").replace(/ \}$/, " })()")) : h === "ended" ? `Method.implement(P.methods.sub)({ on: { start: (cx) => ${subEnd} } })` : plain("[]")
      const ended = h === "ended" ? `ended: { sub: ${tested("[]")} }, ` : ""
      impl = `Actor.implement(P)({ ${kids}, ${startWith}on: { ${childTables(true)}${ended}start: ${h === "start" ? tested(startC) : plain(startC)} }, methods: { sub: ${sub}, v: ${plain("[]")}, v2: ${plain("[]")} } })`
      break
    }
    case "invocation":
      impl = `Actor.implement(P)({ methods: { sub: Method.implement(P.methods.sub)({ ${kids}, ${startWith}on: ${handlersOf()} }), v: ${plain("[]")}, v2: ${plain("[]")} } })`
      break
    case "request": {
      const ax = callArg(c.arg)
      impl = `Actor.implement(P)({ calls: { rq: Call.one(Call.handled(R.methods.x, { ${kids}, ${startWith}on: ${handlersOf()} })) }, on: { start: ${plain(ax === undefined ? "[]" : `[cx.request.rq(${ax}, Actor.idFor(R)())]`)} }, methods: { sub: ${plain("[]")}, v: ${plain("[]")}, v2: ${plain("cx.calls.rq ? [cx.interrupt(cx.calls.rq)] : []")} } })`
      break
    }
    case "mode":
      impl = `Actor.implement(P)({ modes: { md: Mode.make({ ${kids}, ${startWith}on: ${handlersOf()} }), z: Schema.Number }, on: { start: ${plain(`[cx.enter("md")]`)} }, methods: { sub: ${plain("[]")}, v: ${plain("[]")}, v2: ${plain(`[cx.enter("z", 1)]`)} } })`
      break
  }
  lines.push(`export const ${key} = (c1: boolean, c2: boolean, W: boolean, OP = -1) => {`, ...decls)
  // the implementation, its tested handler's body spread over lines (one probe a line)
  const [before, ...rest] = impl.split(/(__H\d+__)/)
  let cur = `  const p = ${before}`
  const field = fieldOf(h)
  for (let i = 0; i < rest.length; i += 2) {
    const b = handlerBodies.get(rest[i]!)!
    if (h === "response" && c.slot === "linked") expectedAt.push(lines.length)
    lines.push(`${cur}{`)
    for (const p of probes) { probeAt.push(lines.length); lines.push(`    if (W) { ${p.line} }`) }
    lines.push(`    const X: Array<Out> = []`)
    ops.forEach((o, j) => { opAt.push(lines.length); lines.push(`    if (OP === ${j}) X.push(${o.expr})`) })
    lines.push(`    rec(${JSON.stringify(b.label)}, ${isExit(h) ? `ex(cx.${field})` : `cx.${field}`})`)
    lines.push(`    return [...${b.outputs}, ...X]`)
    cur = `  }${rest[i + 1] ?? ""}`
  }
  lines.push(cur)
  lines.push(`  return { P, Q, R, p, q, r, LOG, SC }`, `}`)
  return { text: lines.join("\n"), probeAt, expectedAt, opAt }
}

// ---------------------------------------------------------------- the run-time oracle

interface Delivered { readonly inputs: ReadonlyArray<unknown>; readonly args: ReadonlyArray<unknown>; readonly refused?: string; readonly defects: ReadonlyArray<string> }
const runCase = (mod: Record<string, any>, key: string, c: Case, op = -1, once = false): Delivered => {
  const TestRuntime = mod["TestRuntime"]
  const inputs = new Map<string, unknown>(), args = new Map<string, unknown>(), defects: Array<string> = []
  const role = roleOf(c.site), h = handlerOf(c.site)
  for (const [c1, c2] of once ? [[true, true] as const] : [[true, true], [true, false], [false, true], [false, false]] as const) {
    let built: any
    try { built = mod[key](c1, c2, false, op) } catch (e) { return { inputs: [], args: [], refused: String(e).slice(0, 300), defects } }
    for (let s = 0; s < (once ? 1 : scenarioCount(c)); s++) {
      built.SC.i = s
      const rt = new TestRuntime()
      try {
        rt.register(built.p); rt.register(built.q); rt.register(built.r)
        const id = (d: any) => ({ actor: d.name, key: "arg:" })
        if (role === "actor" && (h === "method" || h === "ended")) {
          rt.invoke(id(built.P), built.P.methods.v, undefined); rt.run()
          for (const a of argValues(c.arg)) { const hd = rt.invoke(id(built.P), built.P.methods.sub, a); rt.run(); rt.interrupt(hd); rt.run() }
        } else if (role === "actor") {
          rt.invoke(id(built.P), built.P.methods.v, undefined); rt.run()
        } else if (role === "invocation") {
          for (const a of argValues(c.arg)) {
            const hd = rt.invoke(id(built.P), built.P.methods.sub, a); rt.run()
            for (const v of receiveValues(c.rcv)) { rt.send(hd, v); rt.run() }
            rt.interrupt(hd); rt.run()
          }
        } else if (role === "request") {
          // (the request ended from above, by its parent, on even scenarios; by its callee on odd ones)
          rt.invoke(id(built.P), built.P.methods.v, undefined); rt.run()
          if (s % 2 === 0) { rt.invoke(id(built.P), built.P.methods.v2, undefined); rt.run() }
          rt.invoke(id(built.R), built.R.methods.fin, undefined); rt.run()
        } else {
          rt.invoke(id(built.P), built.P.methods.v, undefined); rt.run()
          rt.invoke(id(built.P), built.P.methods.v2, undefined); rt.run()
        }
      } catch (e) { defects.push(`threw: ${String(e).slice(0, 200)}`) }
      for (const d of rt.defects as Array<string>) if (!d.includes("scenario-interrupt")) defects.push(d)
    }
    for (const [label, seen] of built.LOG as Array<[string, unknown]>) {
      if (label !== c.site) continue
      if (h === "method") { args.set(lit(seen), seen); inputs.set("invoked", true); continue }
      inputs.set(lit(seen), seen)
    }
  }
  return { inputs: [...inputs.values()], args: [...args.values()], defects: [...new Set(defects)] }
}

// ---------------------------------------------------------------- the probes

const IMP = "{ impossible: 1 }"
/** Whether a boolean is a value some member of the signature may carry (the union definition's other member). */
const booleanPossible = (c: Case) => c.reach === "unionDefinition"
/** The probes of a case: each delivered value accepted; each impossible one refused. Each probes the context field
 *  the handler's message gives it (`argument`, `element`, `response`, `outcome`, `reason`). */
const probesOf = (c: Case, d: Delivered): ReadonlyArray<Probe> => {
  const h = handlerOf(c.site)
  const field = fieldOf(h)
  const out: Array<Probe> = []
  const pos = (v: unknown, what: string) =>
    out.push({ kind: "positive", line: `const v: typeof cx.${field} = ${lit(v)}; void v`, what })
  const neg = (expr: string, what: string) =>
    out.push({ kind: "negative", line: `const v: typeof cx.${field} = ${expr}; void v`, what })
  if (h !== "method") for (const v of d.inputs) pos(v, `the delivered ${field} ${lit(v)}`)
  for (const v of d.args) pos(v, `the delivered argument ${lit(v)}`)
  /** An argument's impossible values (`a`: its shape). */
  const argumentNegatives = (a: Arg) => {
    neg(IMP, "an argument of no part's type")
    neg("true", "a boolean argument (no part has one)")
    if (a === "never") neg("1", "an argument typed never")
    if (a === "void") neg("1", "a value for a void argument")
  }
  switch (h) {
    case "start":
      // (an actor's constructor takes nothing here, nor does the mode; a method's machine and a handled call take the
      // signature's argument)
      argumentNegatives(roleOf(c.site) === "actor" || roleOf(c.site) === "mode" ? "void" : c.arg)
      break
    case "received": {
      const vs = roleOf(c.site) === "request" ? yieldValues(c.yld) : receiveValues(c.rcv)
      neg(IMP, "an element of no part's type")
      neg("true", "a boolean element (no part has one)")
      if (vs.length === 0) neg("1", "an element where none is carried")
      break
    }
    case "emitted": {
      neg(IMP, "an element of no part's type")
      if (!booleanPossible(c)) neg("true", "a boolean element (no member emits one)")
      if (c.yld === "none") neg("1", "an element from a call that emits none")
      break
    }
    case "response": case "ended": {
      const second = h === "response" && booleanPossible(c)
      neg(`Exit.succeed(${IMP})`, "a result of no part's type")
      neg(`Exit.fail(${IMP})`, "an error of no part's type")
      if (c.res === "never") neg("Exit.succeed(1)", "a success of a result typed never")
      if (c.res === "void") neg("Exit.succeed(1)", "a value for a void result")
      if (c.res === "union" && !second) neg("Exit.succeed(true)", "a boolean result (no member has one)")
      if (c.err === "none") neg(`Exit.fail("e1")`, "an error where none is declared")
      if (c.err === "union" && !second) neg(`Exit.fail("e3")`, "an error no member declares")
      break
    }
    case "stop":
      neg(`{ kind: "other" }`, "a reason of no kind")
      neg(`{ kind: "child" }`, "a linked call's reason without its name")
      break
    case "method":
      argumentNegatives(c.arg)
      break
  }
  return out
}

/** The operations probed in the handler under test: the call's `request` or the mode's `enter` and the trigger by the
 *  slot's shape; the node's own `emit`, `succeed`, `fail`, and `send` or the `...For` forms by its role. */
const opsOf = (c: Case): ReadonlyArray<Op> => {
  const role = roleOf(c.site), h = handlerOf(c.site), k = keyOf(c.slot)
  const out: Array<Op> = []
  const a = callArg(c.arg), A = a ?? "1"
  const to = "Actor.idFor(Q)()"
  // (a stopping turn starts nothing: its context has no `request` or `enter`, decision 258)
  const starts = h !== "stop"
  if (starts) {
    if (c.slot === "modes") {
      out.push({ kind: "forbidden", expr: `cx.enter("a", ${IMP}, ${to})`, what: "enter with an argument of no part's type" })
      out.push({ kind: "forbidden", expr: `cx.enter("zz", ${A}, ${to})`, what: "enter a mode the node has not" })
      out.push({ kind: "forbidden", expr: `cx.enter("a", ${A}, Actor.idFor(R)())`, what: "enter with another actor's id" })
      out.push({ kind: "forbidden", expr: `cx.request.a(${A}, ${to})`, what: "request a mode" })
    } else {
      out.push({ kind: "forbidden", expr: `${k.request}(${IMP}, ${to})`, what: "request with an argument of no part's type" })
      out.push({ kind: "forbidden", expr: `${k.request}(${A})`, what: "request a method without its actor's id" })
      out.push({ kind: "forbidden", expr: `${k.request}(${A}, Actor.idFor(R)())`, what: "request with another actor's id" })
      if (c.slot !== "many") out.push({ kind: "forbidden", expr: `${k.request}(${A}, ${to}, { key: "k" })`, what: c.slot === "unionSlot" ? "request with a key a call that may be one" : "request with a key a call that is not many" })
      if (c.slot === "many" && a !== undefined) out.push({ kind: "allowed", expr: `${k.request}(${a}, ${to}, { key: "k2" })`, what: "request a many call with a key" })
      if (c.slot === "linked") out.push({ kind: "forbidden", expr: `cx.request.c(${A}, ${to})`, what: "request a linked call" })
    }
    out.push({ kind: "forbidden", expr: `cx.request.zz(${A}, ${to})`, what: "request a call the node has not" })
    // (since decision 380 a trigger names its call, as a request does: the same calls, a method's with its actor's id)
    const fire = c.slot === "modes" ? "cx.trigger.a" : k.request.replace("cx.request", "cx.trigger")
    out.push({ kind: "forbidden", expr: `cx.trigger.zz(${A}, ${to})`, what: "trigger a call the node has not" })
    out.push({ kind: "forbidden", expr: `${fire}(${A})`, what: "trigger a method without its actor's id" })
    out.push({ kind: "forbidden", expr: `${fire}(${IMP}, ${to})`, what: "a trigger with an argument of no part's type" })
    out.push({ kind: "forbidden", expr: `${fire}(${A}, Actor.idFor(R)())`, what: "trigger with another actor's id" })
    if (c.slot === "modes") out.push({ kind: "forbidden", expr: `${fire}(${A}, ${to})`, what: "trigger a mode" })
    else if (c.slot === "linked") out.push({ kind: "forbidden", expr: `${fire}(${A}, ${to})`, what: "trigger a linked call" })
    else if (a !== undefined) out.push({ kind: "allowed", expr: `${fire}(${a}, ${to})`, what: "a method triggered" })
  }
  const own = h === "method" ? "turn" : role
  out.push({ kind: "forbidden", expr: `cx.emit(${IMP})`, what: "emit an element of no part's type" })
  out.push({ kind: "forbidden", expr: `cx.succeed(${IMP})`, what: "succeed with a result of no part's type" })
  out.push({ kind: "forbidden", expr: `cx.fail(${IMP})`, what: "fail with an error of no part's type" })
  if ((own === "invocation" || own === "turn") && c.yld !== "none" && (h !== "stop" || own === "invocation")) out.push({ kind: "allowed", expr: `cx.emit(${lit(yieldValues(c.yld)[0])})`, what: "emit an element of the method's" })
  if (role === "request" && h !== "stop") {
    out.push({ kind: "forbidden", expr: `cx.send(cx.callee, ${IMP})`, what: "send an element of no part's type" })
    if (c.rcv === "yes") out.push({ kind: "allowed", expr: `cx.send(cx.callee, 4)`, what: "send an element the callee receives" })
  }
  if (own === "invocation" || own === "turn") {
    out.push({ kind: "forbidden", expr: `cx.succeedFor(cx.caller, ${IMP})`, what: "succeedFor with a result of no part's type" })
    out.push({ kind: "forbidden", expr: `cx.emitFor(cx.caller, ${IMP})`, what: "emitFor an element of no part's type" })
    out.push({ kind: "forbidden", expr: `cx.failFor(cx.caller, ${IMP})`, what: "failFor an error of no part's type" })
  } else {
    out.push({ kind: "forbidden", expr: `cx.succeedFor(cx.caller, 1)`, what: "succeedFor where the node has no caller" })
  }
  return out
}

// ---------------------------------------------------------------- compiling (as types-requirements.ts)

interface Program { readonly key: string; readonly text: string; readonly show: string }
const preamble = [
  `import { Exit, Option, Schema } from "effect"`,
  `import { Actor, Call, Method, Mode, TestRuntime } from "shem-under-test"`,
  `import type { Out } from "shem-under-test"`,
  `export { TestRuntime }`,
  // (an Exit recorded as a plain value, which a probe writes back as Exit.succeed, Exit.fail or Exit.interrupt)
  `const ex = (e: Exit.Exit<unknown, unknown>): unknown => Exit.isSuccess(e) ? { "~exit": "success", value: e.value } : Exit.hasInterrupts(e) ? { "~exit": "interrupt" } : { "~exit": "failure", error: Option.getOrUndefined(Exit.findErrorOption(e)) }`,
  `void [Call, Mode]`
]
const BATCH = Number(process.env.SHEM_TYPES_BATCH) > 0 ? Number(process.env.SHEM_TYPES_BATCH) : 200
const parallel = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)))
const scratch = () => process.env.SHEM_PROPERTY_SCRATCH
  ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), tempDir(join(process.env.SHEM_PROPERTY_SCRATCH, "types-handlers-")))
  : tempDir(join(tmpdir(), "shem-types-handlers-"))
/** The run's copy: Node strips the types, but not an enum, written out as its object. */
const forNode = (text: string) => text.replace(`from "shem-under-test"`, `from ${JSON.stringify(shemUrl)}`).replace(`from "effect"`, `from ${JSON.stringify(effectUrl)}`)
  .replace(/^import type .*$/m, "").replace(/enum E \{ C = "cc" \}/g, `const E = { C: "cc" } as const`)
const fileOf = (programs: ReadonlyArray<Program>, head: ReadonlyArray<string> = preamble) => {
  const lines = [...head]
  const at: Array<readonly [number, number]> = []
  for (const p of programs) {
    lines.push(`// ${p.show}`)
    const from = lines.length + 1
    lines.push(...p.text.split("\n"))
    at.push([from, lines.length])
  }
  return { text: lines.join("\n") + "\n", at }
}
const typecheck = (dir: string, programs: ReadonlyArray<Program>, head: ReadonlyArray<string> = preamble): Promise<ReadonlyArray<ReadonlyArray<{ readonly line: number; readonly message: string }>>> => {
  mkdirSync(dir, { recursive: true })
  const { text, at } = fileOf(programs, head)
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }))
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      strict: true, target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", skipLibCheck: true, noEmit: true,
      types: ["node"], typeRoots: [join(source, "node_modules/@types")],
      paths: { "shem-under-test": [join(source, "src/shem/index.ts")], effect: [join(source, "node_modules/effect/dist/index.d.ts")], "effect/*": [join(source, "node_modules/effect/dist/*.d.ts")] }
    },
    files: ["programs.ts"]
  }, null, 2))
  writeFileSync(join(dir, "programs.ts"), text)
  return new Promise((done, failed) => {
    const child = spawn(tsc, ["-p", ".", "--pretty", "false"], { cwd: dir })
    let out = ""
    child.stdout.on("data", (d) => { out += d })
    child.stderr.on("data", (d) => { out += d })
    child.on("error", failed)
    child.on("close", (status) => {
      const errors = at.map(() => [] as Array<{ line: number; message: string }>)
      const stray: Array<string> = []
      for (const m of out.matchAll(/^([^\n(]+)\((\d+),\d+\): error (TS\d+: [^\n]*)/gm)) {
        const line = Number(m[2])
        const i = m[1]!.endsWith("programs.ts") ? at.findIndex(([a, b]) => line >= a && line <= b) : -1
        if (i < 0) stray.push(m[0]); else errors[i]!.push({ line: line - at[i]![0], message: m[3]! })
      }
      if (stray.length > 0 || (status !== 0 && errors.every((e) => e.length === 0))) failed(new Error(`the type oracle's file has errors outside its programs (in ${dir}):\n${(stray.length > 0 ? stray : [out.slice(0, 2000)]).slice(0, 10).join("\n")}`))
      else done(errors)
    })
  })
}
const inBatches = async <A>(programs: ReadonlyArray<Program>, f: (b: number, ps: ReadonlyArray<Program>) => Promise<ReadonlyArray<A>>): Promise<ReadonlyArray<A>> => {
  const batches: Array<ReadonlyArray<Program>> = []
  for (let i = 0; i < programs.length; i += BATCH) batches.push(programs.slice(i, i + BATCH))
  const results: Array<ReadonlyArray<A>> = new Array(batches.length)
  let next = 0
  await Promise.all(Array.from({ length: parallel }, async () => { while (next < batches.length) { const b = next++; results[b] = await f(b, batches[b]!) } }))
  return results.flat()
}

// ---------------------------------------------------------------- the rows

const rows = (): ReadonlyArray<Row> => {
  const structural: ReadonlyArray<Dimension> = [site, slot, reach]
  const rest: ReadonlyArray<Dimension> = [argument, result, error, emits, receives]
  const r = rng(seedOf(`${seed}/handlers/rows`))
  const full = product(structural).map((row, i) => ({
    ...row, argument: argument.shapes[i % 4]!, result: result.shapes[Math.floor(i / 4) % 3]!, error: error.shapes[Math.floor(i / 12) % 2]!,
    emits: emits.shapes[Math.floor(i / 2) % 3]!, receives: receives.shapes[Math.floor(i / 3) % 2]!
  }))
  return [...full, ...pairwise([...structural, ...rest], r)]
}

// ---------------------------------------------------------------- documented limits

/** A disagreement a decision or the guide documents (none known yet: each found is a hole, or classified here with
 *  the decision that documents it). */
const documentedLimit = (c: Case, p: Probe | undefined, message: string): string | undefined => {
  void [c, p, message]
  return undefined
}
/** A build the run time refuses that a decision documents as refused when built, not in the types. */
const documentedRefusal = (c: Case, refused: string): string | undefined =>
  // a `received` handler where nothing is received: refused when built (decision 262)
  /on\.received would never run/.test(refused) && handlerOf(c.site) === "received" ? "decision 262" : undefined

// ================================================================ client results

/**
 * What a client sees: the result, error and element types of a call made through each client form, against what the
 * run time answers. Forms: `Actor.client` and `Fn.client` on the memory provider, `Actor.messageClient` over an actor's
 * client there, and TestRuntime's message client with `Actor.methodClient` over it. Reached directly, as a union
 * definition (`c ? D : D2`, whose other member has other parts; a form a union definition does not offer is the
 * guide's limit, not generated), through a generic helper, or through an annotation (`Actor.Client<typeof D>`,
 * `Fn.Client<…>`). Each delivered result, error and element is assigned to the call's type; impossible ones must be
 * refused. Functions are generated without streaming (their emits and receives are left out).
 */
const form = dimension("form", ["actorClient", "fnClient", "messageOfClient", "testMessageClient", "testMethodClient"] as const)
type Form = typeof form.shapes[number]
interface ClientCase { readonly row: Row; readonly form: Form; readonly reach: Reach; readonly arg: Arg; readonly res: Res; readonly err: Err; readonly yld: Yld; readonly rcv: Rcv }
const asCase = (k: ClientCase): Case => ({ row: k.row, site: "actor.start", arg: k.arg, res: k.res, err: k.err, yld: k.form === "fnClient" ? "none" : k.yld, rcv: k.form === "fnClient" ? "no" : k.rcv, slot: "one", reach: k.reach })
const showClient = (k: ClientCase) => `${k.form}, reached ${k.reach}; signature (argument ${k.arg}, result ${k.res}, error ${k.err}, emits ${k.yld}, receives ${k.rcv})`
const streamsOf = (c: Case) => c.yld !== "none" || c.rcv === "yes"
/** The client forms a union definition offers (`methodClient` and `messageClient` give none, decision 230's guide). */
const offered = (k: ClientCase) => !(k.reach === "unionDefinition" && (k.form === "messageOfClient" || k.form === "testMessageClient" || k.form === "testMethodClient"))
const clientPreamble = [
  `import { Effect, Schema } from "effect"`,
  `import * as Ch from "effect/Channel"`,
  `import { Actor, Fn, Method, TestRuntime } from "shem-under-test"`,
  `export { Actor, TestRuntime }`,
  `type ResultOf<X> = X extends Ch.Channel<any, any, infer D, any, any, any, any> ? D : X extends Effect.Effect<infer A, any, any> ? A : never`,
  `type ErrorOf<X> = X extends Ch.Channel<any, infer E, any, any, any, any, any> ? E : X extends Effect.Effect<any, infer E, any> ? E : never`,
  `type ElementOf<X> = X extends Ch.Channel<infer O, any, any, any, any, any, any> ? O : never`,
  `const RUN = (x: any, streams: boolean) => { const els: Array<unknown> = []; return Effect.map(Effect.exit(streams ? Ch.runForEach(x, (v: unknown) => { els.push(v); return Effect.void }) : x), (exit) => ({ els, exit })) }`,
  `void [Method]`
]
const clientText = (k: ClientCase, key: string, probes: ReadonlyArray<string>): { readonly text: string; readonly probeAt: ReadonlyArray<number> } => {
  const c = asCase(k), streams = streamsOf(c)
  const fnSpec = (second: boolean) => spec({ ...c, yld: "none", rcv: "no" }, second)
  const implOf = (D: string, second: boolean) => c.arg === "never"
    ? `Actor.implement(${D})({ methods: { m: (x) => { throw new Error("scenario-interrupt") } } })`
    // (no crash: a durable provider retries a crashed turn, so the call would wait; a call left open is interrupted)
    : `Actor.implement(${D})({ methods: { m: Method.implement(${D}.methods.m)({ on: { start: (x) => ${switchOf(scenarios(c, second, "x").filter((t) => !t.startsWith("throw")))} } }) } })`
  const fnEnd = (second: boolean) => {
    const cases = [...resultValues(c.res, second).map((r) => `return Effect.succeed(${lit(r)})`), ...errorValues(c.err, second).map((e) => `return Effect.fail(${lit(e)})`), `return Effect.interrupt`]
    return switchOf(cases)
  }
  const a = c.arg === "never" ? undefined : c.arg === "void" ? "undefined" : "1"
  const D = k.reach === "unionDefinition" ? "(c1 ? D : D2)" : "D", F = k.reach === "unionDefinition" ? "(c1 ? F : F2)" : "F"
  const clientExpr = {
    actorClient: k.reach === "generic" ? `viaA(${D}, undefined)` : `Actor.client(${D})()`,
    fnClient: k.reach === "generic" ? `viaF(${F})` : `Fn.client(${F})`,
    messageOfClient: k.reach === "generic" ? `Actor.messageClient(D)(viaA(D, undefined))` : `Actor.messageClient(D)(Actor.client(D)())`,
    testMessageClient: "", testMethodClient: ""
  }[k.form]
  const annotation = k.reach !== "annotation" ? "" : {
    actorClient: ": Actor.Client<typeof D>", fnClient: ": Fn.Client<Fn.SignatureOf<typeof F>>", messageOfClient: ": Actor.MessageClient<Actor.MessageOf<typeof D>>",
    testMessageClient: ": Actor.MessageClient<Actor.MessageOf<typeof D>>", testMethodClient: ": Actor.MethodClient<Actor.MessageOf<typeof D>>"
  }[k.form]
  const callOf = (cl: string) => k.form === "fnClient" ? `${cl}(${a ?? ""})` : k.form === "messageOfClient" || k.form === "testMessageClient" ? `${cl}({ _tag: "m", argument: ${a ?? "undefined"} })` : `${cl}.m(${a ?? ""})`
  // (an argument typed never: no call is made; the call's type is read off the client's method)
  const callType = (cl: string) => a !== undefined ? `typeof x` : k.form === "fnClient" ? `ReturnType<typeof ${cl}>` : k.form === "messageOfClient" || k.form === "testMessageClient" ? `ReturnType<typeof ${cl}<Actor.MessageOf<typeof D>>>` : `ReturnType<typeof ${cl}.m>`
  const lines: Array<string> = [
    `export const ${key} = (c1: boolean, W: boolean) => {`,
    `  const SC = { i: 0 }`,
    `  const D = Actor.define("d", { methods: { m: ${spec(c)} } })`,
    `  const D2 = Actor.define("d2", { methods: { m: ${spec(c, true)} } })`,
    `  const d = ${implOf("D", false)}`,
    `  const d2 = ${implOf("D2", true)}`,
    `  const F = Fn.define("f", ${fnSpec(false)})`,
    `  const F2 = Fn.define("f2", ${fnSpec(true)})`,
    `  const fL = Fn.implement(F)((_a) => ${fnEnd(false)})`,
    `  const f2L = Fn.implement(F2)((_a) => ${fnEnd(true)})`,
    `  const viaA = <N extends string, C, M>(dx: Actor.Definition<N, C, M>, argument: C) => Actor.client(dx)(argument)`,
    `  const viaF = <Sg extends Fn.Signature>(f: Fn.Fn<Sg>) => Fn.client(f)`,
    `  void [viaA, viaF, D2, F2]`
  ]
  const probeAt: Array<number> = []
  const body = (cl: string, ret: string) => {
    if (a !== undefined) lines.push(`    const x = ${callOf(cl)}`)
    for (const p of probes) { probeAt.push(lines.length); lines.push(`    if (W) { ${p.replace(/\bCALL\b/g, callType(cl))} }`) }
    lines.push(`    ${ret}`)
  }
  if (k.form === "testMessageClient" || k.form === "testMethodClient") {
    lines.push(`  const call = (rt: TestRuntime) => {`)
    lines.push(`    const cl${annotation} = ${k.form === "testMessageClient" ? "rt.messageClient(D, Actor.idFor(D)())" : "Actor.methodClient(D)(rt.messageClient(D, Actor.idFor(D)()))"}`)
    body("cl", a !== undefined ? `return RUN(x, ${streams})` : "return undefined")
    lines.push(`  }`)
    lines.push(`  return { d, d2, fL, f2L, SC, call, prog: undefined }`, `}`)
  } else {
    lines.push(`  const prog = Effect.gen(function* () {`)
    // (clients are values, decisions 340 and 346)
    lines.push(`    const cl${annotation} = ${clientExpr}`)
    body("cl", a !== undefined ? `return yield* RUN(x, ${streams})` : "return undefined")
    lines.push(`  })`)
    lines.push(`  return { d, d2, fL, f2L, SC, prog, call: undefined }`, `}`)
  }
  return { text: lines.join("\n"), probeAt }
}
interface ClientDelivered { readonly results: ReadonlyArray<unknown>; readonly errors: ReadonlyArray<unknown>; readonly elements: ReadonlyArray<unknown>; readonly refused?: string; readonly gaveUp?: ReadonlyArray<number> }
const runClient = async (mod: Record<string, any>, key: string, k: ClientCase): Promise<ClientDelivered> => {
  const c = asCase(k)
  const { Effect: E, Layer: L, Cause: C, Exit: X, Option: O } = mod["__effect"]
  const { ShemProvider, TestRuntime } = mod["__shem"]
  const results = new Map<string, unknown>(), errors = new Map<string, unknown>(), elements = new Map<string, unknown>()
  // (the scenarios that gave no outcome in 300 ms, where one must: only a call typed never with no error, which has
  // nothing to answer with, may answer nothing)
  const gaveUp: Array<number> = []
  const answersNothing = (_s: number) => c.res === "never" && c.err === "none"
  for (const c1 of k.reach === "unionDefinition" ? [true, false] : [true]) {
    let built: any
    try { built = mod[key](c1, false) } catch (e) { return { results: [], errors: [], elements: [], refused: String(e).slice(0, 300) } }
    for (let s = 0; s < Math.max(2, scenarioCount(c)); s++) {
      built.SC.i = s
      let r: any
      try {
        if (built.call) {
          const rt = new TestRuntime(); rt.register(built.d)
          const eff = built.call(rt)
          if (eff === undefined) continue
          const o = await E.runPromise(E.timeoutOption(eff, "300 millis"))
          if (O.isNone(o)) { if (!answersNothing(s)) gaveUp.push(s); continue }
          r = o.value
          if (r === undefined) continue
        } else {
          const layer = L.mergeAll(ShemProvider.host(built.d, built.d2), built.fL, built.f2L).pipe(L.provideMerge(ShemProvider.memory))
          // (a call left open, a result typed never with no error, answers nothing: given up after a while)
          const o = await E.runPromise(E.timeoutOption(E.provide(E.scoped(built.prog), layer), "300 millis"))
          if (O.isNone(o)) { if (!answersNothing(s)) gaveUp.push(s); continue }
          r = o.value
          if (r === undefined) continue
        }
      } catch (e) { return { results: [], errors: [], elements: [], refused: `threw: ${String(e).slice(0, 300)}` } }
      for (const v of r.els) elements.set(lit(v), v)
      if (X.isSuccess(r.exit)) results.set(lit(r.exit.value), r.exit.value)
      else { const e = C.findErrorOption(r.exit.cause); if (O.isSome(e)) errors.set(lit(e.value), e.value) }
    }
  }
  return { results: [...results.values()], errors: [...errors.values()], elements: [...elements.values()], ...(gaveUp.length > 0 ? { gaveUp } : {}) }
}
const clientProbes = (k: ClientCase, d: ClientDelivered): ReadonlyArray<Probe> => {
  const c = asCase(k)
  const out: Array<Probe> = []
  const pos = (t: string, v: unknown, what: string) => out.push({ kind: "positive", line: `const v: ${t}<CALL> = ${lit(v)}; void v`, what })
  const neg = (t: string, e: string, what: string) => out.push({ kind: "negative", line: `const v: ${t}<CALL> = ${e}; void v`, what })
  for (const v of d.results) pos("ResultOf", v, `the delivered result ${lit(v)}`)
  for (const v of d.errors) pos("ErrorOf", v, `the delivered error ${lit(v)}`)
  for (const v of d.elements) pos("ElementOf", v, `the delivered element ${lit(v)}`)
  const second = k.reach === "unionDefinition"
  neg("ResultOf", IMP, "a result of no part's type")
  neg("ErrorOf", IMP, "an error of no part's type")
  neg("ElementOf", IMP, "an element of no part's type")
  if (c.res === "never") neg("ResultOf", "1", "a result typed never")
  if (c.res === "union" && !second) neg("ResultOf", "true", "a boolean result (no member has one)")
  if (c.err === "none") neg("ErrorOf", `"e1"`, "an error where none is declared")
  if (c.err === "union" && !second) neg("ErrorOf", `"e3"`, "an error no member declares")
  if (c.yld === "none") neg("ElementOf", "1", "an element where none is yielded")
  return out
}
const clientRows = (): ReadonlyArray<Row> => {
  const r = rng(seedOf(`${seed}/handlers/clients`))
  const full = product([form, reach]).flatMap((row, i) => product([argument, result]).map((sig, j) => ({ ...row, ...sig, error: error.shapes[(i + j) % 2]!, emits: emits.shapes[(i + j) % 3]!, receives: receives.shapes[Math.floor((i + j) / 3) % 2]! })))
  return [...full, ...pairwise([form, reach, argument, result, error, emits, receives], r)]
}
const clientPart = (dir: string) => Effect.gen(function* () {
  const coverage = new Coverage("types-handlers clients", [form, reach, argument, result, error, emits, receives])
  const cases: Array<ClientCase> = []
  for (const row of clientRows()) {
    const k: ClientCase = { row, form: row["form"] as Form, reach: row["reach"] as Reach, arg: row["argument"] as Arg, res: row["result"] as Res, err: row["error"] as Err, yld: row["emits"] as Yld, rcv: row["receives"] as Rcv }
    if (!offered(k)) continue
    coverage.saw(row)
    cases.push(k)
  }
  const bare = cases.map((k, i) => ({ key: `k${i}`, text: clientText(k, `k${i}`, []).text, show: showClient(k) }))
  const modules: Record<string, any> = {}
  yield* Effect.promise(() => inBatches(bare, async (b, ps) => {
    const d = join(dir, `crun-${b}`); mkdirSync(d, { recursive: true })
    writeFileSync(join(d, "package.json"), JSON.stringify({ type: "module" }))
    const text = forNode(fileOf(ps, clientPreamble).text) + `\nexport * as __effect from ${JSON.stringify(effectUrl)}\nexport * as __shem from ${JSON.stringify(shemUrl)}\n`
    writeFileSync(join(d, "programs.run.ts"), text.replace(`from "effect/Channel"`, `from ${JSON.stringify(import.meta.resolve("effect/Channel"))}`))
    const m = await import(pathToFileURL(join(d, "programs.run.ts")).href)
    for (const p of ps) modules[p.key] = Object.assign(m[p.key], { __mod: m })
    return []
  }))
  const delivered: Array<ClientDelivered> = []
  for (let i = 0; i < cases.length; i++) delivered.push(yield* Effect.promise(() => runClient(modules[`k${i}`].__mod, `k${i}`, cases[i]!)))
  const probed = cases.map((k, i) => {
    // (an argument typed never: no call can be made, so there is no call to probe; the program is still checked)
    const probes = k.arg === "never" ? [] : clientProbes(k, delivered[i]!)
    const { text, probeAt } = clientText(k, `k${i}`, probes.map((p) => p.line))
    return { program: { key: `k${i}`, text, show: showClient(k) }, probes, probeAt }
  })
  const errors = yield* Effect.promise(() => inBatches(probed.map((p) => p.program), (b, ps) => typecheck(join(dir, `ctsc-${b}`), ps, clientPreamble)))
  const groups = new Map<string, Array<string>>()
  const add = (g: string, line: string) => groups.set(g, [...(groups.get(g) ?? []), line])
  const tally = { positive: 0, negative: 0, holes: 0, overRefusals: 0 }
  cases.forEach((k, i) => {
    const d = delivered[i]!, { probes, probeAt } = probed[i]!, errs = errors[i]!
    const show = showClient(k)
    const scaffold = errs.filter((e) => !probeAt.includes(e.line))
    if (d.refused !== undefined && scaffold.length === 0) add(`hole: tsc accepts a client program the run time refuses: ${k.form}, ${k.reach}`, `${show}\n    ${d.refused}`)
    if (d.gaveUp !== undefined) add(`a client program gave no outcome in 300 ms: ${k.form}, ${k.reach}`, `${show}\n    scenario(s) ${d.gaveUp.join(", ")}: their delivered values went unprobed`)
    if (scaffold.length > 0) { tally.overRefusals++; add(`over-refusal: tsc refuses the client program: ${k.form}, ${k.reach}`, `${show}\n    line ${scaffold[0]!.line}: ${scaffold[0]!.message.slice(0, 400)}`); return }
    probes.forEach((p, j) => {
      const refused = errs.some((e) => e.line === probeAt[j])
      tally[p.kind]++
      if (debug) console.error(`# ${show}: ${p.kind} ${p.what}: ${refused ? "refused" : "accepted"}`)
      if (p.kind === "positive" ? !refused : refused) return
      tally.holes++
      add(p.kind === "positive" ? `hole: the client's type lacks a value the run time answers: ${k.form}, ${k.reach} (${p.what.replace(/ \S+$/, "")})` : `hole: the client's type admits ${p.what}: ${k.form}, ${k.reach}`, `${show}\n    ${p.line}`)
    })
  })
  console.log(`# types-handlers clients: ${cases.length} programs; ${tally.positive} answered values and ${tally.negative} impossible ones probed; ${tally.holes} holes, ${tally.overRefusals} programs refused`)
  const name = "types-handlers: each client form's result, error and element types hold what the run time answers, and nothing it cannot"
  if (groups.size === 0) ok(name)
  else notOk(name, [...groups].map(([g, ls]) => `${g} (${ls.length})\n  e.g. ${ls[0]}`).join("\n"))
  if (!coverage.report()) failures++
})

// ---------------------------------------------------------------- the suite

const program = Effect.gen(function* () {
  const started = Date.now()
  const dir = scratch()
  const coverage = new Coverage("types-handlers", [site, handlerDim, roleDim, argument, result, error, emits, receives, slot, reach])
  const cases: Array<Case> = rows().map((row) => {
    const s = row["site"] as Site
    coverage.saw({ ...row, handler: handlerOf(s), role: roleOf(s) })
    return { row, site: s, arg: row["argument"] as Arg, res: row["result"] as Res, err: row["error"] as Err, yld: row["emits"] as Yld, rcv: row["receives"] as Rcv, slot: row["slot"] as SlotShape, reach: row["reach"] as Reach }
  })
  // phase 1: run every program (no probes), recording what each tested handler saw
  const bare = cases.map((c, i) => ({ key: `h${i}`, text: programText(c, `h${i}`, []).text, show: showCase(c) }))
  const t1 = Date.now()
  const modules: Record<string, any> = {}
  yield* Effect.promise(() => inBatches(bare, async (b, ps) => {
    const d = join(dir, `run-${b}`); mkdirSync(d, { recursive: true })
    writeFileSync(join(d, "package.json"), JSON.stringify({ type: "module" }))
    writeFileSync(join(d, "programs.run.ts"), forNode(fileOf(ps).text))
    Object.assign(modules, await import(pathToFileURL(join(d, "programs.run.ts")).href))
    return []
  }))
  const delivered = cases.map((c, i) => runCase(modules, `h${i}`, c))
  // each allowed operation run once (first scenario, both choices true): taken, or the defect it made
  const opRuns: Array<ReadonlyArray<string | undefined>> = cases.map((c, i) => {
    if (delivered[i]!.refused !== undefined || (handlerOf(c.site) === "response" && c.slot === "linked")) return []
    const base = runCase(modules, `h${i}`, c, -1, true).defects
    return opsOf(c).map((o, j) => o.kind !== "allowed" ? undefined : (() => {
      const r = runCase(modules, `h${i}`, c, j, true)
      const fresh = r.defects.filter((x) => !base.includes(x))
      return r.refused !== undefined ? `refused: ${r.refused}` : fresh.length > 0 ? `defect: ${fresh[0]}` : "taken"
    })())
  })
  console.log(`# types-handlers: ran ${cases.length} programs in ${Date.now() - t1} ms`)
  // phase 2: the probes, compiled
  const probed = cases.map((c, i) => {
    // (a response handler for a linked call is refused: its context is then untyped, so nothing is probed)
    const probes = handlerOf(c.site) === "response" && c.slot === "linked" ? [] : probesOf(c, delivered[i]!)
    const ops = handlerOf(c.site) === "response" && c.slot === "linked" ? [] : opsOf(c)
    const { text, probeAt, expectedAt, opAt } = programText(c, `h${i}`, probes, ops)
    return { program: { key: `h${i}`, text, show: showCase(c) }, probes, probeAt, expectedAt, ops, opAt }
  })
  const t2 = Date.now()
  const errors = yield* Effect.promise(() => inBatches(probed.map((p) => p.program), (b, ps) => typecheck(join(dir, `tsc-${b}`), ps)))
  console.log(`# types-handlers: tsc read ${probed.length} programs (${probed.reduce((n, p) => n + p.probes.length, 0)} probes, ${probed.reduce((n, p) => n + p.ops.length, 0)} operations) in ${Date.now() - t2} ms`)
  const groups = new Map<string, Array<string>>()
  const add = (g: string, line: string) => groups.set(g, [...(groups.get(g) ?? []), line])
  const tally = { positive: 0, negative: 0, ops: 0, holes: 0, overRefusals: 0, limits: 0, scaffolds: 0 }
  const reachedSites = new Set<Site>()
  const perSite = new Map<Site, number>()
  cases.forEach((c, i) => {
    const d = delivered[i]!, { probes, probeAt, expectedAt, ops, opAt } = probed[i]!, errs = errors[i]!
    if (d.inputs.length > 0) reachedSites.add(c.site)
    perSite.set(c.site, (perSite.get(c.site) ?? 0) + Math.max(d.inputs.length, d.args.length))
    const probeErrors = probes.map((_, j) => errs.filter((e) => e.line === probeAt[j]))
    const show = showCase(c)
    const scaffold = errs.filter((e) => !probeAt.includes(e.line) && !expectedAt.includes(e.line) && !opAt.includes(e.line))
    ops.forEach((o, j) => {
      const refused = errs.filter((e) => e.line === opAt[j])
      const ran = opRuns[i]?.[j]
      tally.ops++
      if (debug) console.error(`# ${show}: ${o.kind} ${o.what}: ${refused.length > 0 ? `refused (${refused[0]!.message.slice(0, 160)})` : "accepted"}; run time: ${ran ?? "not run"}`)
      if (o.kind === "forbidden" && refused.length === 0) { tally.holes++; add(`hole: tsc accepts ${o.what}: ${c.site}, ${c.slot}`, `${show}\n    ${o.expr}; run time: ${ran ?? "not run"}`) }
      if (o.kind === "allowed" && refused.length > 0) { tally.overRefusals++; add(`over-refusal: tsc refuses ${o.what}: ${c.site}, ${c.slot}, ${c.reach}`, `${show}\n    ${o.expr}\n    tsc: ${refused[0]!.message.slice(0, 300)}`) }
      if (o.kind === "allowed" && refused.length === 0 && ran !== undefined && ran !== "taken") { tally.holes++; add(`hole: tsc accepts ${o.what}, which the run time refuses: ${c.site}, ${c.slot}`, `${show}\n    ${o.expr}; run time: ${ran}`) }
    })
    // (a response handler for a linked call: refused, as its end stops the node and is no response)
    for (const at of expectedAt) if (!errs.some((e) => e.line === at)) add(`hole: tsc accepts a response handler for a linked call: ${c.site}`, show)
    if (expectedAt.length > 0 && d.inputs.length > 0) add(`the generator's model is wrong: a linked call's end reached response: ${c.site}`, show)
    if (d.refused !== undefined && documentedRefusal(c, d.refused) !== undefined) tally.limits++
    else if (d.refused !== undefined) {
      if (scaffold.length === 0) add(`hole: tsc accepts a program the run time refuses to build: ${c.site}, ${c.slot}, ${c.reach}`, `${show}\n    ${d.refused}`)
      return
    }
    // (a one-turn method of a result neither void nor ending in an error cannot end: a defect the types leave to the
    // run time, as a returned array cannot be required to hold an end, decisions 253-255)
    const defects = d.defects.filter((x) => !(handlerOf(c.site) === "method" && /did not end its invocation/.test(x) && c.res === "never" && c.err === "none") && !(c.slot === "linked" && c.arg === "never"))
    if (defects.length < d.defects.length) tally.limits++
    if (defects.length > 0 && scaffold.length === 0) add(`hole: tsc accepts a program whose run has a defect: ${c.site}, ${c.slot}`, `${show}\n    ${defects.slice(0, 2).join("; ")}`)
    if (scaffold.length > 0) {
      tally.scaffolds++
      const limit = documentedLimit(c, undefined, scaffold[0]!.message)
      if (limit !== undefined) { tally.limits++; return }
      tally.overRefusals++
      add(`over-refusal: tsc refuses the scaffolding: ${c.site}, ${c.slot}, ${c.reach}`, `${show}\n    line ${scaffold[0]!.line}: ${scaffold[0]!.message.slice(0, 400)}`)
      return
    }
    probes.forEach((p, j) => {
      const refused = probeErrors[j]!.length > 0
      tally[p.kind]++
      const wrong = p.kind === "positive" ? refused : !refused
      if (debug) console.error(`# ${show}: ${p.kind} ${p.what}: ${refused ? `refused (${probeErrors[j]![0]!.message.slice(0, 200)})` : "accepted"}`)
      if (!wrong) return
      const limit = documentedLimit(c, p, refused ? probeErrors[j]![0]!.message : "")
      if (limit !== undefined) { tally.limits++; return }
      tally.holes++
      add(p.kind === "positive" ? `hole: the field's type lacks a value the run time delivers: ${c.site} (${p.what.replace(/ \{.*$/, "")})` : `hole: the field's type admits ${p.what}: ${c.site}`,
        `${show}\n    ${p.line}${refused ? `\n    tsc: ${probeErrors[j]![0]!.message.slice(0, 300)}` : ""}`)
    })
  })
  console.log(`# types-handlers: ${cases.length} programs; ${tally.positive} delivered values and ${tally.negative} impossible ones probed, ${tally.ops} operations; ${tally.holes} holes, ${tally.overRefusals} scaffolds refused, ${tally.limits} at a documented limit`)
  const name = "types-handlers: each handler's context field holds what the run time delivers, and nothing it cannot"
  if (groups.size === 0) ok(name)
  else notOk(name, [...groups].map(([g, ls]) => `${g} (${ls.length})\n  e.g. ${ls[0]}`).join("\n"))
  console.log(`# types-handlers: values delivered per site: ${sites.map((s) => `${s} ${perSite.get(s) ?? 0}`).join(", ")}`)
  const unreached = sites.filter((s) => !reachedSites.has(s))
  if (unreached.length === 0) ok(`types-handlers: every site's handler was reached at run time (${sites.length} sites)`)
  else notOk("types-handlers: every site's handler was reached at run time", `never reached: ${unreached.join(", ")} (the generator's triggers are wrong)`)
  if (!coverage.report()) failures++
  if (process.env.SHEM_HANDLERS_ONLY !== "handlers") yield* clientPart(dir)
  console.log(`# summary: ${cases.length} programs, ${Date.now() - started} ms (seed ${seed}; in ${dir})`)
})

Effect.runPromise(program).then(() => process.exit(failures > 0 ? 1 : 0), (e) => { console.error(e); process.exit(1) })
