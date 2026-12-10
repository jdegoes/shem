/**
 * Adversarial regressions, pass 10: each check is a bug an adversarial read
 * found (it failed before its fix; decision 192). Prints `ok - <name>` or `not ok - <name>`
 * per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { Effect, Exit, Layer, Schema, Stream } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Model, ShemProvider, Call } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV10-1
// "A tool name means one tool": `Harness.loop` refuses a function or actor
// tool named like a workspace method or another tool (Harness.ts, `twice`).
// It does not check the name of its own `finish` tool, which it adds to a
// step's tools when a prompt asks for a result (`stepSpecs`). A function tool
// named "finish" is accepted: the model is then offered two tools named
// "finish" (an API that requires unique names refuses the step; Effect AI's
// `Toolkit.make` keeps one of them), and `onModel` takes any call of
// "finish" for the result, so the function never runs.
const Finish1 = Fn.define("finish", { argument: { note: Schema.String }, result: Schema.String })
const finish1 = Fn.implement(Finish1)(({ note }) => Effect.succeed(`noted ${note}`))
const seen1: Array<ReadonlyArray<string>> = []
const model1 = Model.scripted((a) => { seen1.push(a.tools.map((t) => t.name)); return { text: "", calls: [] } })
const adv101 = check("ADV10-1 a tool named finish is refused, or the model is offered each tool name once", Effect.gen(function* () {
  const built = yield* Effect.exit(Effect.sync(() => Harness.loop({ tools: [Finish1], workspaceTools: false, maxSteps: 1 })))
  if (Exit.isFailure(built)) return   // refused, as a name used twice is
  yield* Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    yield* Effect.exit(Ch.runDrain(h.prompt({ text: "go", result: Harness.representation(Schema.Struct({ ok: Schema.Boolean })) })))
  }).pipe(Effect.provide(ShemProvider.host(built.value).pipe(Layer.provide(Layer.merge(model1, finish1)), Layer.provideMerge(ShemProvider.memory))))
  const names = seen1[0] ?? []
  assert.deepEqual(names, [...new Set(names)], `the model was offered ${JSON.stringify(names)}`)
}) as never)

// ---------------------------------------------------------------- ADV10-2
// Decision 191: `ShemProvider.host`, a provider's `host` and `TestRuntime.register` refuse what
// `Actor.implement` did not make, by looking the implementation up in a
// module-level `WeakMap` (implement.ts `implementations`, `isImplementation`).
// A second copy of shem (a library that bundles its own, a nested install,
// two bundles) has its own map: an implementation its `Actor.implement`
// made is refused by the first copy's `host`, though everything else
// interoperates (Effect services are keyed by name): the copy's `host` on
// the first copy's provider, with the first copy's clients, runs it.
const adv102 = check("ADV10-2 an implementation made by a second copy of shem is hosted, as its provider and clients interoperate", Effect.gen(function* () {
  const root = fileURLToPath(new URL("../..", import.meta.url))   // code/shem (this file runs from dist/test)
  const copy = mkdtempSync(join(tmpdir(), "shem-copy-"))
  cpSync(join(root, "dist/src"), join(copy, "src"), { recursive: true })
  cpSync(join(root, "package.json"), join(copy, "package.json"))
  mkdirSync(join(copy, "node_modules"))
  symlinkSync(join(root, "node_modules/effect"), join(copy, "node_modules/effect"))   // one Effect, two shems
  const other = (yield* Effect.promise(() => import(pathToFileURL(join(copy, "src/shem/index.js")).href))) as typeof import("../src/shem/index.js")
  const Greeter = Actor.define("greeter102", { methods: { hi: { result: Schema.String } } })
  const made = () => other.Actor.implement(Greeter)({ methods: { hi: ({ succeed }) => [succeed("hi")] } })
  const program = Effect.gen(function* () { return yield* Actor.client(Greeter)().hi() })
  // the copy's implementation, hosted by the copy, on this copy's provider: the copies interoperate
  const mixed = yield* Effect.exit(program.pipe(Effect.provide(other.ShemProvider.host(made()).pipe(Layer.provideMerge(ShemProvider.memory)))))
  assert.ok(Exit.isSuccess(mixed) && mixed.value === "hi", `the copies do not interoperate: ${String(mixed)}`)
  // the copy's implementation, hosted by this copy's `host`
  const hosted = yield* Effect.exit(program.pipe(Effect.provide(ShemProvider.host(made() as never).pipe(Layer.provideMerge(ShemProvider.memory)))))
  assert.ok(Exit.isSuccess(hosted) && hosted.value === "hi", `hosting the copy's implementation: ${String(hosted).slice(0, 200)}`)
}) as never)

// ---------------------------------------------------------------- ADV10-3
// Decision 191 respells actor keys where a provider delivers, through the
// callee's definition. A method tool's `to` is respelled when the tool is
// made without the definition (tools.ts `methodTool`: `respelled(undefined,
// key)`, its JSON sorted), and `Fn.toolkit`'s handler starts the actor with
// `provider.start(to.actor, { id: to })` before calling it. The memory
// provider's `start` (launch.ts) calls `LocalSystem.ensure(id)`, which hosts
// the id as given (local.ts `host`, no respelling): when the key's Schema
// encoding differs from its JSON (a Date spelled "2026-01-01"), a second
// actor is started and stored under that spelling (its start runs: here a
// function call), while the call itself, delivered through `deliver`, goes to
// the actor the definition's spelling names.
let starts3 = 0
const Started3 = Fn.define("started103", {})
const started3 = Fn.implement(Started3)(() => Effect.sync(() => { starts3++ }))
const Day3 = Actor.define("day103", { make: { day: Schema.Date }, methods: { add: {}, value: { result: Schema.Number } } })
const day3 = Actor.implement(Day3)({
  state: Schema.Number, calls: { s: Call.one(Started3) },
  on: { start: ({ argument, request }) => { const state = (() => 0)(); return { state, do: [request.s()] } } },
  methods: {
    add: ({ state, succeed }) => ({ state: state + 1, do: [succeed()] }),
    value: ({ state, succeed }) => [succeed(state)]
  }
})
const adv103 = check("ADV10-3 a method tool's call through Fn.toolkit starts no second actor for its key", Effect.gen(function* () {
  const saved = new Map<string, string>()
  const store = Layer.succeed(ShemProvider.Store, { save: (id: string, snap: string) => { saved.set(id, snap) }, load: (id: string) => saved.get(id), ids: () => [...saved.keys()] })
  // the constructor argument { day: 2026-01-01 }, as a person (or a URL) spells it
  const target = { actor: "day103", key: `arg:{"day":"2026-01-01"}` }
  const { toolkit, handlers } = Fn.toolkit(Actor.tool(Day3.methods.add, { to: target as never }))
  const v = yield* Effect.gen(function* () {
    const tk = yield* (toolkit as any)
    yield* Effect.flatMap(tk.handle("add", {}), (s: any) => Stream.runDrain(s))   // models send {} for no arguments (decision 194)
    yield* Effect.sleep("20 millis")
    return yield* Actor.fromId(Day3)(target as never).value()
  }).pipe(Effect.provide(Layer.provideMerge(handlers as never, ShemProvider.host(day3).pipe(Layer.provide(started3), Layer.provideMerge(ShemProvider.persistent), Layer.provide(store)))))
  assert.equal(v, 1, "the add did not reach the actor Actor.fromId reaches")
  const actors = [...saved.keys()].filter((k) => k.startsWith("day103/"))
  assert.deepEqual([actors.length, starts3], [1, 1], `actors stored for one constructor argument: ${JSON.stringify(actors)}; starts run: ${starts3}`)
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv101
  yield* adv102
  yield* adv103
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
