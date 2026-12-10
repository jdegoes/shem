/**
 * Adversarial regressions, pass 62: each check is a bug an adversarial read
 * found (it failed before its fix; decision 244). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Model, ShemProvider, TestRuntime, Timer, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV62-1
// Decision 243: "One takes nothing check (`takesNothingOf`: void or undefined, or a union of them) for every route
// and tool: ... the loop harness and the model". The harness's tool spec still reads its own copy of the old check:
// `spec` (Harness.ts:213) wraps an argument in `{ value }` when `wrapsValue` says so, and `wrapsValue`
// (internal/tools.ts:156) returns false only for an AST tagged `Void` or `Undefined`; a `void | undefined` union falls
// through to its JSON Schema, whose root has no `type: "object"`, so it is wrapped. The model is then told the tool
// takes a required `value` (`Model.languageModel` gives the provider `{"type":"object","properties":{"value":...},
// "required":["value"]}`), where a `Schema.Void` tool, and the same tool through `Fn.toolkit` (which asks
// `takesNothing` first), take the empty object.
const VU = Schema.Union([Schema.Void, Schema.Undefined])
const ToolVU = Fn.define("adv62toolvu", { argument: VU, result: Schema.String })
const ToolVoid = Fn.define("adv62toolvoid", { result: Schema.String })
const toolVU = Fn.implement(ToolVU)(() => Effect.succeed("vu"))
const toolVoid = Fn.implement(ToolVoid)(() => Effect.succeed("void"))
const adv1 = check("ADV62-1 Harness.loop: a tool whose argument is void | undefined is offered taking nothing, as a void one is", Effect.gen(function* () {
  let seen: ReadonlyArray<Model.ToolSpec> | undefined
  const model = Model.scripted((a) => { seen ??= a.tools; return { text: "done" } })
  const env = ShemProvider.host(Harness.loop({ tools: [ToolVU, ToolVoid], workspaceTools: false })).pipe(
    Layer.provide(Layer.mergeAll(model, toolVU, toolVoid)), Layer.provideMerge(ShemProvider.memory))
  yield* (Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "", workspace: null })
    yield* Ch.runDrain(h.prompt({ text: "go" }))
  }).pipe(Effect.provide(env)) as Effect.Effect<void>)
  const params = (name: string) => JSON.stringify(seen?.find((t) => t.name === name)?.parameters)
  // (the void tool's spec: the shape every tool taking nothing should have, with no `value` to give)
  assert.equal(params("adv62toolvoid"), JSON.stringify({ representation: { _tag: "Void", checks: [] }, references: {} }))
  assert.ok(!params("adv62toolvu").includes(`"value"`), `the void | undefined tool is offered with a required value: ${params("adv62toolvu")}`)
}) as never)

// ---------------------------------------------------------------- ADV62-2
// Decision 243: "TestRuntime caps a sleep as the host does, from the wall clock's now (its own clock starts at 0, so
// sleeps past 2189 from today fired)". The fix (runtime.ts:463) caps `Date.now() + millis`, the wall clock at the
// moment of the sleep, ignoring how far the test has advanced its own clock (`this.now`); the timer itself is due at
// `this.now + millis`. A host caps `processNow + millis` where `processNow` is the time the sleep starts, so on a provider a
// sleep started 120 years from now that lasts 60 more (ending past 2189) is never scheduled; on TestRuntime, after
// `advance(120 years)`, the same sleep is scheduled (2026 + 60 < 2189) and fires on the next `advance`: a test passes
// that the program, run that long, would fail.
const Nap = Actor.define("adv62nap", { methods: { go: { argument: Schema.Number, result: Schema.String } } })
const nap = Actor.implement(Nap)({
  methods: {
    go: Method.implement(Nap.methods.go)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ argument: state, request }) => [request.t({ millis: state })], response: { t: ({ succeed }) => [succeed("fired")] } }
    })
  }
})
const adv2 = check("ADV62-2 TestRuntime: a sleep started after the test clock advanced is capped from that time, as a host caps it from when it starts", Effect.gen(function* () {
  const year = 365.25 * 24 * 3600 * 1000
  const rt = new TestRuntime().register(nap)
  rt.advance(120 * year)                               // the test's clock: 120 years on
  rt.invoke(Actor.idFor(Nap)(), Nap.methods.go, 60 * year); rt.run()
  // the host's verdict for a sleep starting then: its due time is past its last timer, so it is never scheduled
  const hostNeverSchedules = !(Date.now() + 120 * year + 60 * year < Date.UTC(2189, 0, 1))
  const scheduled = rt.timers.size
  rt.advance(60 * year)
  assert.deepEqual({ hostNeverSchedules, scheduled, inbox: rt.inbox.length }, { hostNeverSchedules: true, scheduled: 0, inbox: 0 })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
