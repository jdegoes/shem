/**
 * Property suite: requirement propagation. Generated TypeScript programs over Shem's API, checked by the compiler
 * (the type oracle) against the run time's own account of what an implementation reaches (`Actor.permissions`,
 * the run-time oracle), in the style of `types-grammar.ts`. The subject: whether `ShemProvider.host` and every
 * provider's `host` (Cloudflare, Golem, Effect Cluster) ask for exactly the function and actor Layers a program
 * needs at run time. Pass 106 found two holes here (children typed as a union of records requested nothing;
 * conditional children inside an invocation child requested nothing), and pass 107 a third (the cases of
 * `Child.modes` typed as a union of records requested nothing), and pass 110 a fourth (a literal key that a pattern
 * beside it covers, holding another child, requested nothing; such keys are refused since decision 313), so the class
 * is generated whole (decision 289:
 * every shape, not random samples). Dimensions, each declared with its shapes (`shapes.ts`):
 *
 * - where the typed record appears: an actor's own `calls`, a method's machine's `calls`
 *   (`Method.implement`, read through `_methods`), a method's machine given as a choice
 *   (`c ? Method.implement(…)(…) : turn`), `Call.handled`'s calls, a `Mode.make` case's calls, and a
 *   `modes` table itself (decision 373: what was `Child.modes`' cases; the actor's own at depth 1, deeper on a
 *   handled call's machine);
 * - how deep: the typed record's slot 1, 2 or 3 nodes below the actor (wrappers: a request to the actor's own
 *   method, or a mode (on a handled call's modes table), with calls; randomness picks which);
 * - how the record is typed: one literal record, a union of records, a conditional expression, an intersection,
 *   an optional slot, an optional slot by a spread, `Record<string, …>` (keys that are not string literals: refused
 *   since decision 313, so tsc must refuse it with that rule's message whatever is provided, as a conditional
 *   expression, which infers a record keyed by `string`), a variable with an annotation,
 *   a generic helper's result, `satisfies`, an interface;
 * - how the slot is typed: `Call.one`, `Call.many`, a modes table (on a handled call's machine, decision 373: was
 *   `Child.modes`), a union slot (`c ? one(T) : many(G)`); in a modes table's cases: the target inline, a
 *   `Call.handled` of it, a `Mode.make` whose call requests it,
 *   and a choice (`c ? T : G`);
 * - what the slot requests: a function, another actor's method, a creation (`Actor.create(D)`);
 * - who asks: `ShemProvider.host`, Cloudflare's, Golem's and Effect Cluster's `host`;
 * - what is provided: every subset of the needed Layers (functions; for `host` a created actor's host, for a
 *   `host` an actor in its list), every needed one plus an unrequired one, and the unneeded one alone.
 *
 * The oracle: a program must compile exactly when everything it reaches at run time is provided (per asker:
 * `host` needs functions and created actors; Cloudflare and Cluster functions and every actor type created or
 * called; Golem functions), or, where the record's keys are not string literals, decision 313 refuses it. The run
 * time's reach is `Actor.permissions` over the built implementation, both ways a choice `c` can go; the
 * generator's own model must agree with it (or the generator is wrong). Rows: the structural dimensions (where,
 * slot, typing) in full, the rest so that every pair of shapes is covered; each row with every provided subset.
 *
 * Environment: as `types-grammar.ts` (`SHEM_SOURCE`, `SHEM_PROPERTY_SCRATCH`, `SHEM_TYPES_BATCH`,
 * `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_DEBUG`); `SHEM_REQUIREMENTS_FULL` runs every combination of every dimension
 * (about 80,000 programs, some minutes of tsc) instead of every pair.
 */
import { Effect } from "effect"
import { spawn } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { seed } from "./common.js"
import { Coverage, dimension, pairwise, pick, product, rng, seedOf } from "./shapes.js"
import type { Dimension, Row } from "./shapes.js"
import { tempDir } from "../temp.js"

const here = dirname(fileURLToPath(import.meta.url))
const source = process.env.SHEM_SOURCE ?? resolve(here, "../../..")
const code = resolve(source, "..")
const tsc = join(source, "node_modules/.bin/tsc")
const shemUrl = pathToFileURL(resolve(here, "../../src/shem/index.js")).href
const effectUrl = import.meta.resolve("effect")
const debug = process.env.SHEM_PROPERTY_DEBUG !== undefined

let failures = 0
const ok = (name: string) => console.log(`ok - ${name}`)
const notOk = (name: string, detail: string) => { failures++; console.log(`not ok - ${name}\n  ${detail.split("\n").join("\n  ")}`) }

// ---------------------------------------------------------------- the dimensions

const where = dimension("where", ["actor", "invocation", "methodChoice", "request", "mode", "modesCases"] as const)
const depth = dimension("depth", ["1", "2", "3"] as const)
const typing = dimension("typing", ["record", "union", "conditional", "intersection", "optional", "spread", "recordString", "annotated", "generic", "satisfies", "interface", "unionWithEmpty", "computedKey"] as const)
const slot = dimension("slot", ["one", "many", "modes", "unionSlot", "unionChild"] as const)
const target = dimension("target", ["function", "method", "creation"] as const)
const asker = dimension("asker", ["host", "cloudflare", "golem", "cluster"] as const)
const provided = dimension("provided", ["none", "some", "all", "all and an unrequired one", "only an unrequired one"] as const)
type Where = typeof where.shapes[number]; type Typing = typeof typing.shapes[number]; type SlotShape = typeof slot.shapes[number]
type Target = typeof target.shapes[number]; type Asker = typeof asker.shapes[number]

/** The typings whose keys are not string literals: refused where they are given, whatever is provided (decision 313; a
 *  conditional expression of records, calls or a modes table's cases, infers a record keyed by `string`). */
const notLiteral = (c: { readonly typing: Typing }): boolean => c.typing === "recordString" || c.typing === "conditional"
/** Decision 313's refusal, as tsc words it (for a union of records, tsc may name the type). */
const NON_LITERAL = /is not a string literal|ChildrenKeys<|LiteralKeysOnly</
/** The typings with a second member (a record `{ b: … }` requesting H). */
const twoParts: ReadonlyArray<Typing> = ["union", "conditional", "intersection"]

// ---------------------------------------------------------------- a case, its requirements, its program

/** What a program may reach: `fn:<name>`, `create:<actor>`, `call:<actor>`. */
type Item = string
interface Case {
  readonly row: Row
  readonly where: Where; readonly depth: number; readonly typing: Typing; readonly slot: SlotShape; readonly target: Target; readonly asker: Asker
  /** representatives within the shapes */
  readonly wrappers: ReadonlyArray<"mode" | "request">; readonly inline: boolean; readonly genericOverDefinition: boolean; readonly hostActors: "provide" | "same call" | "remote"
  readonly provide: ReadonlyArray<Item>
}
const targetItem = (t: Target): Item => t === "function" ? "fn:f" : t === "method" ? "call:other" : "create:made"
/** What the program may reach at run time, by the generator's model (before the asker's filter). */
const modelReach = (c: Omit<Case, "provide" | "asker">): ReadonlyArray<Item> => [
  targetItem(c.target),
  ...(c.slot === "unionSlot" || c.slot === "unionChild" ? ["fn:g"] : []),
  ...(twoParts.includes(c.typing) ? ["fn:h"] : [])
]
/** What an asker needs of what is reached. */
const counts = (a: Asker, i: Item): boolean => i.startsWith("fn:") || (i.startsWith("create:") ? a !== "golem" : a === "cloudflare" || a === "cluster")
const requirementsOf = (a: Asker, reach: ReadonlyArray<Item>): ReadonlyArray<Item> => [...new Set(reach.filter((i) => counts(a, i)))].sort()
const EXTRA: Item = "fn:x"

const T = (t: Target) => t === "function" ? "F" : t === "method" ? "Other.methods.m" : "Actor.create(Made)"
/** A slot holding a modes table: a call (to the actor's own method) whose machine has those modes (a modes table is a
 *  node's, beside its calls, decision 373; inside a calls record it sits on such a node). */
const modesAt = (table: string): string => `Call.one(Call.handled(Self.methods.go, { modes: ${table} }))`
/** A slot (or, in a modes table, a case) requesting the target. */
const baseSlot = (c: Case): string => {
  const t = T(c.target)
  if (c.where === "modesCases") return { one: t, many: `Call.handled(${t}, {})`, modes: `Mode.make({ calls: { a: Call.one(${t}) } })`, unionSlot: `c2 ? ${t} : G`, unionChild: `Call.handled(c2 ? ${t} : G, {})` }[c.slot]
  return { one: `Call.one(${t})`, many: `Call.many(${t})`, modes: modesAt(`{ x: ${t} }`), unionSlot: `c2 ? Call.one(${t}) : Call.many(G)`, unionChild: `Call.one(c2 ? ${t} : G)` }[c.slot]
}
const wrap = (s: string, ws: ReadonlyArray<"mode" | "request">): string => ws.reduce((acc, w) => w === "mode"
  ? modesAt(`{ k: Mode.make({ calls: { w: ${acc} } }) }`)
  : `Call.one(Call.handled(Self.methods.go, { calls: { w: ${acc} } }))`, s)
/** Whether the record's entries are the deep part (the record sits at the actor or a method), or the record's container is. */
const recordAtTop = (w: Where) => w === "actor" || w === "invocation" || w === "methodChoice"

/** The typed record: declarations before the implementation, and the expression given. */
const record = (c: Case, a: string, b: string): { readonly decls: ReadonlyArray<string>; readonly expr: string } => {
  const decls = [`const sA = ${a}`, ...(twoParts.includes(c.typing) ? [`const sB = ${b}`] : [])]
  const A = c.inline ? a : "sA"
  switch (c.typing) {
    case "record": return { decls: c.inline ? [] : decls, expr: `{ a: ${A} }` }
    case "union": return { decls: [...decls, `const pick = (): { a: typeof sA } | { b: typeof sB } => (c ? { a: sA } : { b: sB })`], expr: "pick()" }
    case "conditional": return { decls: c.inline ? [] : decls, expr: c.inline ? `c ? { a: ${a} } : { b: ${b} }` : "c ? { a: sA } : { b: sB }" }
    case "intersection": return { decls: [...decls, `const pick = (): { a: typeof sA } & { b: typeof sB } => ({ a: sA, b: sB })`], expr: "pick()" }
    case "optional": return { decls: [...decls, `const pick = (): { a?: typeof sA } => (c ? { a: sA } : {})`], expr: "pick()" }
    case "spread": return { decls: c.inline ? [] : decls, expr: `{ ...(c ? { a: ${A} } : {}) }` }
    case "recordString": return { decls: [...decls, `const pick = (): Record<string, typeof sA> => ({ a: sA })`], expr: "pick()" }
    case "annotated": return { decls: [...decls, `const kids: { a: typeof sA } = { a: sA }`], expr: "kids" }
    case "generic": return c.genericOverDefinition && c.where !== "modesCases" && c.depth === 1 && (c.slot === "one" || c.slot === "many")
      // (a helper generic over the definition requested, building the slot itself)
      ? { decls: [`const mk = <X extends Fn.Definition<any>>(x: X) => ({ a: Call.${c.slot}(x) })`], expr: `mk(${T(c.target)})` }
      : { decls: [...decls, `const mk = <X,>(x: X) => ({ a: x })`], expr: "mk(sA)" }
    case "satisfies": return { decls: c.inline ? [] : decls, expr: `({ a: ${A} }) satisfies Record<string, unknown>` }
    case "interface": return { decls: [...decls, `interface Kids { a: typeof sA }`, `const pick = (): Kids => ({ a: sA })`], expr: "pick()" }
    case "unionWithEmpty": return { decls: [...decls, `const pick = (): { a: typeof sA } | {} => (c ? { a: sA } : {})`], expr: "pick()" }
    case "computedKey": return { decls: [...(c.inline ? [] : decls), `const K = { A: "a" } as const`], expr: `{ [K.A]: ${A} }` }
  }
}

const TURN = "({ succeed }) => [succeed(1)]"
/** The implementation of Self holding the typed record where the case puts it. */
const implementation = (c: Case): { readonly decls: ReadonlyArray<string>; readonly impl: string } => {
  const deep = (s: string) => recordAtTop(c.where) ? wrap(s, c.wrappers) : s
  const r = record(c, deep(baseSlot(c)), deep(c.where === "modesCases" ? "H" : "Call.one(H)"))
  const container = (inner: string) => wrap(inner, c.wrappers)
  // (a modes table: the actor's own at depth 1; deeper, on the innermost node, a call whose machine has it, in place of
  // the innermost wrapper, so that the table sits as deep as the depth says)
  const modesPart = (table: string) => c.wrappers.length === 0 ? `modes: ${table}` : `calls: { r: ${wrap(modesAt(table), c.wrappers.slice(1))} }`
  switch (c.where) {
    case "actor": return { decls: r.decls, impl: `Actor.implement(Self)({ calls: ${r.expr}, methods: { go: ${TURN} } })` }
    case "invocation": return { decls: r.decls, impl: `Actor.implement(Self)({ methods: { go: Method.implement(Self.methods.go)({ calls: ${r.expr} }) } })` }
    case "methodChoice": return { decls: r.decls, impl: `Actor.implement(Self)({ methods: { go: c3 ? Method.implement(Self.methods.go)({ calls: ${r.expr} }) : ${TURN} } })` }
    case "request": return { decls: r.decls, impl: `Actor.implement(Self)({ calls: { r: ${container(`Call.one(Call.handled(Self.methods.go, { calls: ${r.expr} }))`)} }, methods: { go: ${TURN} } })` }
    case "mode": return { decls: r.decls, impl: `Actor.implement(Self)({ ${modesPart(`{ k: Mode.make({ calls: ${r.expr} }) }`)}, methods: { go: ${TURN} } })` }
    case "modesCases": return { decls: r.decls, impl: `Actor.implement(Self)({ ${modesPart(r.expr)}, methods: { go: ${TURN} } })` }
  }
}
const layerOf = (i: Item) => `${i.slice(3)}L`
/** The asker's check, given what is provided. */
const ask = (c: Case): string => {
  const fns = c.provide.filter((i) => i.startsWith("fn:")).map(layerOf)
  const actors = c.provide.filter((i) => !i.startsWith("fn:")).map((i) => i === "create:made" ? "madeImpl" : "otherImpl")
  if (c.asker === "host") {
    // (a created actor: hosted by a Layer provided, in the same call, or implemented elsewhere; randomness picks)
    const ls = [...fns, ...(c.hostActors === "same call" ? [] : actors.map((a) => c.hostActors === "remote" ? `ShemProvider.remote({ actors: [${a === "madeImpl" ? "Made" : "Other"}] })` : `ShemProvider.host(${a})`))]
    const hosted = c.hostActors === "same call" ? ["self", ...actors].join(", ") : "self"
    return `const l: Layer.Layer<Actor.AvailableOf<typeof Self>, ${c.hostActors === "remote" && actors.length > 0 ? "ShemProvider.Unavailable" : "never"}, ShemProvider.ShemProvider> = ShemProvider.host(${hosted})${ls.length > 0 ? `.pipe(Layer.provide(Layer.mergeAll(${ls.join(", ")})))` : ""}`
  }
  const functions = fns.length > 0 ? `, functions: Layer.mergeAll(${fns.join(", ")})` : ""
  const list = `[self${actors.map((a) => `, ${a}`).join("")}]`
  if (c.asker === "cloudflare") return `CF.host({ actors: ${list}${functions} })`
  if (c.asker === "golem") return `GO.host({ actors: ${list}${functions}, cleanup: () => undefined })`
  return `CL.host({ actors: ${list}${functions}, sqlite: "req.db", runner: { port: 1 } })`
}
interface Program { readonly key: string; readonly text: string; readonly show: string }
const showCase = (c: Case) => `${c.where} depth ${c.depth} (${c.wrappers.join(">") || "-"}), ${c.typing}${c.inline ? " inline" : ""}, ${c.slot} of a ${c.target}, ${c.asker}${c.asker === "host" && c.provide.some((i) => !i.startsWith("fn:")) ? ` (actors: ${c.hostActors})` : ""}, provided [${c.provide.join(", ")}]`
const programOf = (c: Case, i: number): Program => {
  const { decls, impl } = implementation(c)
  const key = `p${i}`
  return {
    key, show: showCase(c),
    text: [
      `export const ${key} = (c: boolean, c2: boolean, c3: boolean) => {`,
      ...decls.map((d) => `  ${d}`),
      `  const self = ${impl}`,
      `  const check = () => { ${ask(c)} }`,
      `  return { self, check }`,
      `}`
    ].join("\n")
  }
}

// ---------------------------------------------------------------- compiling (as types-grammar.ts)

const preamble = [
  `import { Effect, Layer, Schema } from "effect"`,
  `import { Actor, Call, Fn, Method, Mode, ShemProvider } from "shem-under-test"`,
  `import * as CF from "shem-cloudflare-under-test"`,
  `import * as GO from "shem-golem-under-test"`,
  `import * as CL from "shem-cluster-under-test"`,
  `export { Actor }`,
  `const F = Fn.define("f", { argument: Schema.String, result: Schema.Number })`,
  `const G = Fn.define("g", { argument: Schema.String, result: Schema.Number })`,
  `const H = Fn.define("h", { argument: Schema.String, result: Schema.Number })`,
  `const X = Fn.define("x", { argument: Schema.String, result: Schema.Number })`,
  `const fL = Fn.implement(F)((s) => Effect.succeed(s.length))`,
  `const gL = Fn.implement(G)((s) => Effect.succeed(s.length))`,
  `const hL = Fn.implement(H)((s) => Effect.succeed(s.length))`,
  `const xL = Fn.implement(X)((s) => Effect.succeed(s.length))`,
  `const Self = Actor.define("self", { methods: { go: { result: Schema.Number } } })`,
  `const Made = Actor.define("made", { methods: { m: { result: Schema.Number } } })`,
  `const Other = Actor.define("other", { methods: { m: { argument: Schema.String, result: Schema.Number } } })`,
  `const madeImpl = Actor.implement(Made)({ methods: { m: ({ succeed }) => [succeed(1)] } })`,
  `const otherImpl = Actor.implement(Other)({ methods: { m: ({ succeed }) => [succeed(1)] } })`,
  `void [fL, gL, hL, xL, madeImpl, otherImpl, CF, GO, CL, Call, Method, Mode]`
]
const BATCH = Number(process.env.SHEM_TYPES_BATCH) > 0 ? Number(process.env.SHEM_TYPES_BATCH) : 250
const parallel = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)))
const scratch = () => process.env.SHEM_PROPERTY_SCRATCH
  ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), tempDir(join(process.env.SHEM_PROPERTY_SCRATCH, "types-requirements-")))
  : tempDir(join(tmpdir(), "shem-types-requirements-"))

const compileBatch = (dir: string, programs: ReadonlyArray<Program>): Promise<ReadonlyArray<ReadonlyArray<string>>> => {
  mkdirSync(dir, { recursive: true })
  const lines = [...preamble]
  const at: Array<readonly [number, number]> = []
  for (const p of programs) {
    lines.push(`// ${p.show}`)
    const from = lines.length + 1
    lines.push(...p.text.split("\n"))
    at.push([from, lines.length])
  }
  const shemSrc = join(source, "src/shem")
  const effect = join(source, "node_modules/effect/dist")
  writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }))
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      strict: true, target: "ES2022", module: "NodeNext", moduleResolution: "NodeNext", skipLibCheck: true, noEmit: true,
      types: ["node"], typeRoots: [join(source, "node_modules/@types")],
      // (the providers compiled from their sources, against the Shem under test, one copy of Effect for all)
      paths: {
        "shem-under-test": [join(shemSrc, "index.ts")], shem: [join(shemSrc, "index.ts")], "shem/provider": [join(shemSrc, "Provider.ts")],
        "shem/meta": [join(shemSrc, "Meta.ts")], "shem/internal/*": [join(shemSrc, "internal/*.ts")],
        "shem-cloudflare-under-test": [join(code, "shem-cloudflare/src/shem-cloudflare.ts")],
        "shem-golem-under-test": [join(code, "shem-golem/src/shem-golem.ts")],
        "shem-cluster-under-test": [join(code, "shem-cluster/src/shem-cluster.ts")],
        effect: [join(effect, "index.d.ts")], "effect/*": [join(effect, "*/index.d.ts"), join(effect, "*.d.ts")]
      }
    },
    files: ["programs.ts"]
  }, null, 2))
  writeFileSync(join(dir, "programs.ts"), lines.join("\n") + "\n")
  // (the copy Node runs: Shem built beside this suite; the providers' `host` is only type-checked, never run)
  writeFileSync(join(dir, "programs.run.ts"), lines.join("\n")
    .replace(`"shem-under-test"`, JSON.stringify(shemUrl)).replace(`from "effect"`, `from ${JSON.stringify(effectUrl)}`)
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
      // (with its indented continuation lines: decision 301's refusal names the covered key there)
      for (const m of out.matchAll(/^([^\n(]+)\((\d+),\d+\): error (TS\d+: [^\n]*(?:\n [^\n]*)*)/gm)) {
        const line = Number(m[2])
        const i = m[1]!.endsWith("programs.ts") ? at.findIndex(([a, b]) => line >= a && line <= b) : -1
        if (i < 0) stray.push(m[0]); else errors[i]!.push(`line ${line - at[i]![0] + 1}: ${m[3]!}`)
      }
      if (stray.length > 0 || (status !== 0 && errors.every((e) => e.length === 0))) failed(new Error(`the type oracle's file has errors outside its programs (in ${dir}):\n${(stray.length > 0 ? stray : [out.slice(0, 2000)]).slice(0, 10).join("\n")}`))
      else done(errors)
    })
  })
}
const compile = (dir: string, programs: ReadonlyArray<Program>) => Effect.promise(async () => {
  const started = Date.now()
  const batches: Array<ReadonlyArray<Program>> = []
  for (let i = 0; i < programs.length; i += BATCH) batches.push(programs.slice(i, i + BATCH))
  const results: Array<ReadonlyArray<ReadonlyArray<string>>> = new Array(batches.length)
  let next = 0
  await Promise.all(Array.from({ length: parallel }, async () => {
    while (next < batches.length) { const b = next++; results[b] = await compileBatch(join(dir, `req-${b}`), batches[b]!) }
  }))
  const modules: Record<string, any> = {}
  for (let b = 0; b < batches.length; b++) Object.assign(modules, await import(pathToFileURL(join(dir, `req-${b}`, "programs.run.ts")).href))
  return { errors: results.flat(), modules, ms: Date.now() - started, batches: batches.length }
})

// ---------------------------------------------------------------- the rows

/** The structural dimensions in full; depth, target and asker so that every pair of every two dimensions is covered. */
const rows = (): ReadonlyArray<Row> => {
  const structural: ReadonlyArray<Dimension> = [where, typing, slot]
  const rest: ReadonlyArray<Dimension> = [depth, target, asker]
  if (process.env.SHEM_REQUIREMENTS_FULL !== undefined) return product([...structural, ...rest])
  const r = rng(seedOf(`${seed}/requirements/rows`))
  // (every structural combination once, the other dimensions turning with it; then every pair across all six)
  const full = product(structural).map((row, i) => ({ ...row, depth: depth.shapes[i % 3]!, target: target.shapes[Math.floor(i / 3) % 3]!, asker: asker.shapes[Math.floor(i / 9) % 4]! }))
  return [...full, ...pairwise([...structural, ...rest], r)]
}
/** Every provided set for a row: each subset of its requirements, all with an unrequired one, and the unneeded one alone. */
const provisions = (required: ReadonlyArray<Item>): ReadonlyArray<{ readonly items: ReadonlyArray<Item>; readonly shape: string }> => {
  const out: Array<{ items: ReadonlyArray<Item>; shape: string }> = []
  for (let m = 0; m < 1 << required.length; m++) {
    const items = required.filter((_, i) => m & (1 << i))
    out.push({ items, shape: items.length === 0 ? "none" : items.length === required.length ? "all" : "some" })
  }
  out.push({ items: [...required, EXTRA], shape: "all and an unrequired one" })
  if (required.length > 0) out.push({ items: [EXTRA], shape: "only an unrequired one" })
  return out
}

// ---------------------------------------------------------------- the run-time oracle

/** What `Actor.permissions` says the built implementation reaches, both ways the choice can go. */
const runtimeReach = (mod: Record<string, any>, key: string): { readonly reach: ReadonlyArray<Item> } | { readonly threw: string } => {
  const out = new Set<Item>()
  for (const [c, c2, c3] of [true, false].flatMap((x) => [true, false].flatMap((y) => [true, false].map((z) => [x, y, z])))) {
    try {
      const r = mod.Actor.permissions(mod[key](c, c2, c3).self)
      for (const f of r.functions) out.add(`fn:${f}`)
      for (const a of r.creates) out.add(`create:${a}`)
      for (const a of r.calls) if (a !== "self") out.add(`call:${a}`)
    } catch (e) { return { threw: String(e).slice(0, 300) } }
  }
  return { reach: [...out].sort() }
}

// ---------------------------------------------------------------- documented limits

/** Documented limits (decision 291), where tsc refuses a correct program: children typed by an interface (no index
 *  signature for `Slots`: use a type alias). The other causes pass 107 found are fixed, so they fail this suite as any
 *  new cause does. */
const documentedLimit = (c: Case): boolean => c.typing === "interface"

// ---------------------------------------------------------------- the suite

const program = Effect.gen(function* () {
  const started = Date.now()
  const dir = scratch()
  const r = rng(seedOf(`${seed}/requirements`))
  const coverage = new Coverage("types-requirements", [where, depth, typing, slot, target, asker, provided])
  const cases: Array<Case> = []
  let mismatched = 0
  for (const row of rows()) {
    const d = Number(row["depth"])
    const base = {
      row, where: row["where"] as Where, depth: d, typing: row["typing"] as Typing, slot: row["slot"] as SlotShape, target: row["target"] as Target,
      wrappers: Array.from({ length: d - 1 }, () => pick(r, ["mode", "request"] as const)), inline: pick(r, [true, false]), genericOverDefinition: pick(r, [true, false]), hostActors: pick(r, ["provide", "same call", "remote"] as const)
    }
    const a = row["asker"] as Asker
    for (const p of provisions(requirementsOf(a, modelReach(base)))) {
      cases.push({ ...base, asker: a, provide: p.items })
      coverage.saw({ ...row, provided: p.shape })
    }
  }
  const programs = cases.map(programOf)
  const compiled = yield* compile(dir, programs)
  console.log(`# types-requirements: tsc read ${programs.length} programs in ${compiled.ms} ms (${compiled.batches} batches, ${parallel} at once)`)
  const groups = new Map<string, Array<string>>()
  const tally = { agree: 0, hole: 0, "over-refusal": 0, limit: 0 }
  cases.forEach((c, i) => {
    const errors = compiled.errors[i]!
    const accepted = errors.length === 0
    const reach = modelReach(c)
    const required = requirementsOf(c.asker, reach)
    // (the run-time oracle against the generator's model, on the program with everything provided)
    const run = runtimeReach(compiled.modules, programs[i]!.key)
    if ("threw" in run) { mismatched++; groups.set(`the run time refused to build: ${c.where}, ${c.typing}, ${c.slot}`, [`${programs[i]!.show}\n    ${run.threw}`]); return }
    if (JSON.stringify(requirementsOf(c.asker, run.reach)) !== JSON.stringify(required)) {
      mismatched++
      const g = `the generator's model is not the run time's reach: ${c.where}, ${c.typing}, ${c.slot}, ${c.target}`
      groups.set(g, [...(groups.get(g) ?? []), `${programs[i]!.show}\n    model ${JSON.stringify(required)}, Actor.permissions ${JSON.stringify(requirementsOf(c.asker, run.reach))}`])
      return
    }
    if (notLiteral(c)) {
      const named = errors.some((e) => NON_LITERAL.test(e))
      if (debug) console.error(`# ${programs[i]!.show}: tsc ${named ? "refused by decision 313" : accepted ? "accepted" : errors[0]}`)
      if (named) { tally.agree++; return }
      tally[accepted ? "hole" : "over-refusal"]++
      const g = `${accepted ? "hole" : "refused, but not by decision 313's rule"}: ${c.where}, ${c.typing}, ${c.slot}`
      groups.set(g, [...(groups.get(g) ?? []), `${programs[i]!.show}\n    tsc: ${accepted ? "accepted" : errors[0]!.slice(0, 400)}`])
      return
    }
    const complete = required.every((n) => c.provide.includes(n))
    const outcome = accepted && !complete ? "hole" : !accepted && complete ? (documentedLimit(c) ? "limit" : "over-refusal") : "agree"
    if (debug) console.error(`# ${programs[i]!.show}: tsc ${accepted ? "accepted" : errors[0]}; requires ${JSON.stringify(required)}; ${outcome}`)
    tally[outcome]++
    if (outcome === "agree" || outcome === "limit") return
    const line = `${programs[i]!.show}\n    requires [${required.join(", ")}]; tsc: ${accepted ? "accepted" : errors[0]!.slice(0, 400)}`
    const g = `${outcome}: ${c.where}, ${c.typing}, ${c.slot}, ${c.target}, ${c.asker}`
    groups.set(g, [...(groups.get(g) ?? []), line])
  })
  console.log(`# types-requirements: ${cases.length} programs; ${tally.agree} agree, ${tally.hole} holes, ${tally["over-refusal"]} over-refusals, ${tally.limit} refused at a documented limit (decision 291), ${mismatched} where the oracles' models differ`)
  const name = "types-requirements: host and every provider's host ask for exactly what the run time reaches"
  if (groups.size === 0) ok(name)
  else notOk(name, [...groups].map(([g, ls]) => `${g} (${ls.length})\n  e.g. ${ls[0]}`).join("\n"))
  if (!coverage.report()) failures++
  console.log(`# summary: ${programs.length} programs, ${Date.now() - started} ms (seed ${seed}; in ${dir})`)
})

Effect.runPromise(program).then(() => process.exit(failures > 0 ? 1 : 0), (e) => { console.error(e); process.exit(1) })
