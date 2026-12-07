/**
 * Adversarial regressions, pass 75: each check is a bug an adversarial read
 * found (it failed before its fix; decision 258). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Child, ShemProvider, TestRuntime } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV75-1
// The model (research/shem-actor-function-model.md, "Lifetimes" 2): "Each started node gets one stopping turn, which
// may send and end invocations but may not start requests; then removal is forced, and every open invocation in the
// subtree is interrupted." The engine's `remove` (internal/engine.ts) applies a Stopping decision as an `ev` op with
// `stop: true` and never runs `structural` on its outputs, and `effects` skips an `End` of a stopping op
// (`else if (op.stop) continue`): a `succeed`/`fail` (or `succeedFor`) given in `stopping` is dropped silently, with no
// defect (a `call` there is one), and the caller hears interruption. A `send` or an `emit` there does reach its
// invocation, so only ending is lost. Here an invocation whose linked child ends answers -1 from its stopping turn.
const Q = Actor.define("q75r", { methods: { work: { argument: { n: Schema.Number }, result: Schema.Number } } })
const q = Actor.implement(Q)({ methods: { work: ({ argument, succeed }) => [succeed(argument.n * 2)] } })
const P = Actor.define("p75r", { methods: { go: { argument: { n: Schema.Number }, result: Schema.Number, yields: Schema.String } } })
const p = Actor.implement(P)({
  methods: {
    go: Child.invocation(P.methods.go, {
      children: { w: Child.linked(Q.methods.work) },
      startWith: { w: (s) => ({ argument: { n: s.n }, to: Actor.upsert(Q)() }) },
      // the linked child ended, so I end too: my last turn answers my caller
      on: { stopping: ({ input, succeed, emit }) => input.cause.kind === "child" ? [emit("stopping"), succeed(-1)] : [] }
    })
  }
})
const adv1 = check("ADV75-1 an invocation's stopping turn ends its invocation with succeed (memory and TestRuntime)", Effect.gen(function* () {
  const memory = yield* Effect.gen(function* () {
    const c = yield* Actor.client(P)()
    const elements: Array<string> = []
    const exit = yield* Effect.exit(Ch.runForEach(c.go({ n: 3 }), (e: string) => Effect.sync(() => { elements.push(e) })))
    return { elements, end: Exit.isSuccess(exit) ? `= ${exit.value}` : Exit.hasInterrupts(exit) ? "interrupted" : String(exit.cause) }
  }).pipe(Effect.provide(ShemProvider.host(p).pipe(Layer.provideMerge(ShemProvider.host(q)), Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(p).register(q)
  const h = rt.invoke(Actor.upsert(P)(), P.methods.go, { n: 3 }); rt.run()
  const testRuntime = rt.inbox.filter((l) => l.startsWith(h.id)).map((l) => l.slice(h.id.length + 1))
  assert.deepEqual({ memory, testRuntime, defects: rt.defects },
    { memory: { elements: ["stopping"], end: "= -1" }, testRuntime: ['"stopping"', "= -1"], defects: [] })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
