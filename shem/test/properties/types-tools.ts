/**
 * Property suite: what `Fn.toolkit`'s handlers need of a method tool's actor. Generated TypeScript programs over
 * Shem's API, in the style of `types-slots.ts`: the compiler is the type oracle, building the handlers' Layer on the
 * memory provider the run-time oracle. Pass 113 found the class: a method tool bound to an id typed by its actor type's
 * name alone (`Actor.Id<"approver">`, as a helper's parameter is typed) needed `ActorEvidence<"approver", any>`, which
 * the evidence of any definition of that name met, so a host of another definition of the name, whose method of the
 * tool's name answers otherwise, was taken, and the handlers' Layer died when built ("has no method approve like the
 * tool's"). Dimensions, each declared with its shapes (`shapes.ts`, decision 289: every shape, not random samples):
 *
 * - `id`: how the tool's `to` is typed: by the tool's definition (`Actor.idFor(T)()`), by the hosted definition
 *   (`Actor.idFor(H)()`), or by its actor type's name alone (`Actor.Id<"tt">`);
 * - `hosted`: the definition the environment hosts: the tool's own, one of the same name with another method beside
 *   the tool's, with the method's result or argument of another type, without the method, with a narrower result (a
 *   literal of the tool's string), or one of another name;
 * - `provision`: the evidence given by `ShemProvider.host`, or by `ShemProvider.remote` over that host;
 * - `tools`: the method tool alone, or beside a function tool.
 *
 * The oracle: a program compiles exactly when its handlers' Layer builds, with three classified exceptions: two of the
 * guide's limits (Checked at compile time: "two definitions of one name, one a subtype of the other (a narrower
 * argument, result, error or constructor), are told apart only when it runs", a narrower result accepted then refused;
 * and "by definition: a different definition of the same name does not count", an id typed by the tool's definition
 * refused beside another definition of the name that has the method alike), and a tool bound to an id of another
 * actor type than its method's, which the types must refuse whatever the run time does.
 * Every combination: 3 × 7 × 2 × 2 = 84 programs.
 *
 * Environment: as `types-slots.ts` (`SHEM_SOURCE`, `SHEM_PROPERTY_SCRATCH`, `SHEM_PROPERTY_DEBUG`).
 */
import { Effect, Exit, Layer, Cause } from "effect"
import { spawn } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Coverage, combinations, dimension } from "./shapes.js"
import { tempDir } from "../temp.js"

const here = dirname(fileURLToPath(import.meta.url))
const source = process.env.SHEM_SOURCE ?? resolve(here, "../../..")
const code = resolve(source, "..")
const tsc = join(source, "node_modules/.bin/tsc")
const shemUrl = pathToFileURL(resolve(here, "../../src/shem/index.js")).href
const effectUrl = import.meta.resolve("effect")
const debug = process.env.SHEM_PROPERTY_DEBUG !== undefined

let failures = 0

const idForm = dimension("id", ["the tool's definition", "the hosted definition", "the name alone"] as const)
const hosted = dimension("hosted", ["the tool's", "same name, another method beside", "same name, result differs", "same name, argument differs", "same name, without the method", "same name, narrower result", "another name"] as const)
const provision = dimension("provision", ["host", "remote over a host"] as const)
const toolList = dimension("tools", ["the method tool alone", "beside a function tool"] as const)
type IdForm = typeof idForm.shapes[number]; type Hosted = typeof hosted.shapes[number]
type Provision = typeof provision.shapes[number]; type Tools = typeof toolList.shapes[number]

const preamble = [
  `import { Effect, Layer, Schema } from "effect"`,
  `import { Actor, Fn, ShemProvider } from "shem-under-test"`,
  `const F = Fn.define("f", { argument: Schema.Number, result: Schema.Number })`,
  `const fL = Fn.implement(F)((n) => Effect.succeed(n))`,
  `const T = Actor.define("tt", { methods: { approve: { argument: { what: Schema.String }, result: Schema.String } } })`,
  `const named = (to: Actor.Id<"tt">): Actor.Id<"tt"> => to`,
  `void [fL, named]`
]
/** Each hosted definition, and its implementation. */
const hostedDef: Record<Hosted, string> = {
  "the tool's": `T`,
  "same name, another method beside": `Actor.define("tt", { methods: { approve: { argument: { what: Schema.String }, result: Schema.String }, decide: { argument: Schema.Boolean } } })`,
  "same name, result differs": `Actor.define("tt", { methods: { approve: { argument: { what: Schema.String }, result: Schema.Number } } })`,
  "same name, argument differs": `Actor.define("tt", { methods: { approve: { argument: { what: Schema.Number }, result: Schema.String } } })`,
  "same name, without the method": `Actor.define("tt", { methods: { decide: { argument: Schema.Boolean } } })`,
  "same name, narrower result": `Actor.define("tt", { methods: { approve: { argument: { what: Schema.String }, result: Schema.Literal("yes") } } })`,
  "another name": `Actor.define("uu", { methods: { approve: { argument: { what: Schema.String }, result: Schema.String } } })`
}
const hostedImpl: Record<Hosted, string> = {
  "the tool's": `{ approve: ({ succeed }) => [succeed("yes")] }`,
  "same name, another method beside": `{ approve: ({ succeed }) => [succeed("yes")], decide: () => [] }`,
  "same name, result differs": `{ approve: ({ succeed }) => [succeed(7)] }`,
  "same name, argument differs": `{ approve: ({ succeed }) => [succeed("yes")] }`,
  "same name, without the method": `{ decide: () => [] }`,
  "same name, narrower result": `{ approve: ({ succeed }) => [succeed("yes")] }`,
  "another name": `{ approve: ({ succeed }) => [succeed("yes")] }`
}

interface Case { readonly id: IdForm; readonly hosted: Hosted; readonly provision: Provision; readonly tools: Tools }
interface Program { readonly key: string; readonly text: string; readonly show: string }
const show = (c: Case) => `id typed by ${c.id}; hosted ${c.hosted}; ${c.provision}; ${c.tools}`
const toProgram = (c: Case, i: number): Program => {
  const key = `t${i}`
  const id = c.id === "the tool's definition" ? `Actor.idFor(T)()` : c.id === "the hosted definition" ? `Actor.idFor(H)()` : `named(Actor.idFor(T)())`
  const tool = `Actor.tool(T.methods.approve, { to: ${id} })`
  const kit = c.tools === "the method tool alone" ? `Fn.toolkit(${tool})` : `Fn.toolkit(F, ${tool})`
  const env = c.provision === "host"
    ? `Layer.mergeAll(ShemProvider.host(h), fL).pipe(Layer.provideMerge(ShemProvider.memory))`
    : `Layer.mergeAll(ShemProvider.remote({ actors: [H] }), fL).pipe(Layer.provide(ShemProvider.host(h)), Layer.provideMerge(ShemProvider.memory))`
  const lines = [
    `export const ${key} = () => {`,
    `  const H = ${hostedDef[c.hosted]}`,
    `  const h = Actor.implement(H)({ methods: ${hostedImpl[c.hosted]} })`,
    `  const kit = ${kit}`,
    `  const built: Effect.Effect<unknown, unknown, never> = Effect.scoped(Layer.build(kit.handlers)).pipe(Effect.provide(${env}))`,
    `  return built`,
    `}`
  ]
  return { key, text: lines.join("\n"), show: show(c) }
}

const scratch = () => process.env.SHEM_PROPERTY_SCRATCH
  ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), tempDir(join(process.env.SHEM_PROPERTY_SCRATCH, "types-tools-")))
  : tempDir(join(tmpdir(), "shem-types-tools-"))
/** Compile the programs in one file: each program's errors (as `types-slots.ts` does). */
const compile = (dir: string, programs: ReadonlyArray<Program>): Promise<{ readonly errors: ReadonlyArray<ReadonlyArray<string>>; readonly modules: Record<string, any> }> => {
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
      paths: {
        "shem-under-test": [join(shemSrc, "index.ts")], "shem/internal/*": [join(shemSrc, "internal/*.ts")],
        effect: [join(effect, "index.d.ts")], "effect/*": [join(effect, "*/index.d.ts"), join(effect, "*.d.ts")]
      }
    },
    files: ["programs.ts"]
  }, null, 2))
  writeFileSync(join(dir, "programs.ts"), lines.join("\n") + "\n")
  writeFileSync(join(dir, "programs.run.ts"), lines.join("\n").replace(`"shem-under-test"`, JSON.stringify(shemUrl)).replace(`from "effect"`, `from ${JSON.stringify(effectUrl)}`) + "\n")
  return new Promise((done, failed) => {
    const child = spawn(tsc, ["-p", ".", "--pretty", "false"], { cwd: dir })
    let out = ""
    child.stdout.on("data", (d) => { out += d })
    child.stderr.on("data", (d) => { out += d })
    child.on("error", failed)
    child.on("close", async (status) => {
      const errors = at.map(() => [] as Array<string>)
      const stray: Array<string> = []
      for (const m of out.matchAll(/^([^\n(]+)\((\d+),\d+\): error (TS\d+: [^\n]*)/gm)) {
        const line = Number(m[2])
        const i = m[1]!.endsWith("programs.ts") ? at.findIndex(([a, b]) => line >= a && line <= b) : -1
        if (i < 0) stray.push(m[0]); else errors[i]!.push(m[3]!)
      }
      if (stray.length > 0 || (status !== 0 && errors.every((e) => e.length === 0))) return failed(new Error(`the type oracle's file has errors outside its programs (in ${dir}):\n${(stray.length > 0 ? stray : [out.slice(0, 2000)]).slice(0, 10).join("\n")}`))
      done({ errors, modules: await import(pathToFileURL(join(dir, "programs.run.ts")).href) })
    })
  })
}

/** Build a program's handlers' Layer: undefined if it builds, else why not. */
const runCase = (mod: Record<string, any>, key: string): Promise<string | undefined> => {
  let built: Effect.Effect<unknown, unknown>
  try { built = mod[key]() } catch (e) { return Promise.resolve(`threw: ${String(e).slice(0, 200)}`) }
  return Effect.runPromiseExit(built).then((exit) => Exit.isSuccess(exit) ? undefined : String(Cause.squash(exit.cause)).slice(0, 200))
}

const program = Effect.gen(function* () {
  const started = Date.now()
  const dir = scratch()
  const dims = [idForm, hosted, provision, toolList]
  const coverage = new Coverage("types-tools", dims)
  const cases: Array<Case> = []
  for (const row of combinations(dims, 1000)) {
    cases.push({ id: row["id"] as IdForm, hosted: row["hosted"] as Hosted, provision: row["provision"] as Provision, tools: row["tools"] as Tools })
    coverage.saw(row)
  }
  const programs = cases.map(toProgram)
  const compiled = yield* Effect.promise(() => compile(dir, programs))
  const groups = new Map<string, Array<string>>()
  const add = (g: string, line: string) => groups.set(g, [...(groups.get(g) ?? []), line])
  const tally = { agree: 0, hole: 0, "over-refusal": 0, limit: 0 }
  for (let i = 0; i < cases.length; i++) {
    const c = cases[i]!, p = programs[i]!
    const errors = compiled.errors[i]!
    const accepted = errors.length === 0
    const run = yield* Effect.promise(() => runCase(compiled.modules, p.key))
    // (a tool bound to an id of another actor type than its method's is refused by the types whatever the run time does)
    const rule = c.id === "the hosted definition" && c.hosted === "another name" ? false : run === undefined
    if (debug) console.error(`# ${p.show}: tsc ${accepted ? "accepted" : errors[0]}; run ${run ?? "built"}`)
    if (accepted && !rule && c.hosted === "same name, narrower result") { tally.limit++; continue }
    // (the guide's rule, Checked at compile time: "by definition: a different definition of the same name does not
    // count": an id typed by the tool's definition needs that definition's evidence, though another that has the
    // method alike would build)
    if (!accepted && rule && c.id === "the tool's definition" && c.hosted !== "the tool's") { tally.limit++; continue }
    if (accepted !== rule) {
      tally[accepted ? "hole" : "over-refusal"]++
      add(`${accepted ? "hole" : "over-refusal"}: hosted ${c.hosted}`, `${p.show}; tsc: ${accepted ? "accepted" : errors[0]!.slice(0, 300)}; run: ${run ?? "built"}`)
      continue
    }
    tally.agree++
  }
  console.log(`# types-tools: ${programs.length} programs; ${tally.agree} agree, ${tally.hole} holes, ${tally["over-refusal"]} over-refusals, ${tally.limit} at a documented limit (a narrower definition of one name passes for the wider until it runs; an id typed by a definition needs that very definition)`)
  const name = "types-tools: Fn.toolkit's handlers need exactly the actor evidence their build accepts"
  if (groups.size === 0) console.log(`ok - ${name}`)
  else { failures++; console.log(`not ok - ${name}\n  ${[...groups].map(([g, ls]) => `${g} (${ls.length})\n  e.g. ${(debug ? ls : ls.slice(0, 1)).join("\n  e.g. ")}`).join("\n  ")}`) }
  if (!coverage.report()) failures++
  console.log(`# summary: ${programs.length} programs, ${Date.now() - started} ms (in ${dir})`)
})

Effect.runPromise(program).then(() => process.exit(failures > 0 ? 1 : 0), (e) => { console.error(e); process.exit(1) })
