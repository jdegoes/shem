/**
 * Adversarial regressions, pass 109: each check is a bug found by the generators of pass 109 (`test/properties/
 * consistency.ts`, the real-provider pass of `bookkeeping.ts`, the extended grammar of `faults.ts`, and the value
 * positions of `json-grammar.ts`), and each fails before its fix. Prints `ok - <name>` or `not ok - <name>` per check;
 * any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Context, Effect, Exit, Layer, Logger, Schema } from "effect"
import { Actor, Fn, ShemProvider, Timer, Call, Method } from "../src/shem/index.js"
import { SYSTEM } from "../src/shem/internal/launch.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
const silently = <A, E, R>(e: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error }
  console.log = () => {}; console.error = () => {}
  return Effect.ensuring(e, Effect.sync(() => { Object.assign(console, saved) }))
})
/** The in-process system a memory or SQLite provider runs (its bookkeeping, read as the property reads it). */
const systemOf = Effect.map(Effect.service(ShemProvider.ShemProvider), (p) => (p as unknown as Record<symbol, Record<string, Map<unknown, unknown>>>)[SYSTEM]!)

// ---------------------------------------------------------------- ADV109-1
// A function call that ends before its executor returns (an implementation failing or dying at once, with no
// asynchronous step before) left its port in memory for good, one per such call. LocalSystem.deliver (internal/
// local.ts, `case "function"`) removed the port when the call's end was answered, then set it once the executor
// returned: an end answered synchronously, inside the executor, came first, and the port set after it was never
// removed. Found by bookkeeping.ts on real providers (memory, a function call whose callee crashes).
const F1 = Fn.define("adv109f1", { argument: { how: Schema.String }, result: Schema.Number, error: Schema.String })
const A1 = Actor.define("adv109a1", { methods: { go: { argument: { how: Schema.String }, result: Schema.String } } })
const a1 = (Actor.implement(A1) as any)({
  calls: { f: Call.many(F1) },
  methods: {
    go: (Method.implement as any)(A1.methods.go)({
      state: Schema.String, calls: { f: Call.one(F1) },
      on: { start: ({ argument, request }: any) => ({ state: argument.how, do: [request.f({ how: argument.how })] }), response: { f: ({ response, succeed }: any) => [succeed(Exit.isSuccess(response) ? "ok" : Exit.hasInterrupts(response) ? "interrupted" : "failed")] } }
    })
  }
})
const f1 = (Fn.implement(F1) as any)(({ how }: { how: string }) => how === "fail" ? Effect.fail("at once") : Effect.die(new Error("at once")))
const adv1 = silently(Effect.scoped(Effect.gen(function* () {
  const ctx = yield* Layer.build((ShemProvider.host as any)(a1).pipe(Layer.provide(f1), Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)) as Layer.Layer<ShemProvider.ShemProvider>)
  const outcomes = yield* Effect.provide(Effect.gen(function* () {
    const c = Actor.client(A1)() as any
    return [yield* c.go({ how: "fail" }), yield* c.go({ how: "die" })]
  }), ctx)
  assert.deepEqual(outcomes, ["failed", "interrupted"])
  const sys = Context.get(ctx, ShemProvider.ShemProvider) as unknown as Record<symbol, Record<string, Map<unknown, unknown>>>
  assert.equal(sys[SYSTEM]!["functionPorts"]!.size, 0, "a function call that ended at once keeps its port")
})))
void systemOf

// ---------------------------------------------------------------- ADV109-2
// A turn the store refuses keeps the triggered requests and the timers it made, with a store that cannot list its ids
// (they are kept all in one entry, `~triggered` and `~timers`). LocalSystem's transport (internal/local.ts, `send` and
// `schedule`) writes that one entry inside the turn, before its snapshot; a refused snapshot undid only the per-key
// entries (`held.undo`), so the request stayed in memory (`triggered`) and in the entry, never sent, for good; and a
// restart re-sent it, so a turn the caller heard refused had its triggered request applied (likewise its timer armed).
// Found by bookkeeping.ts on real providers (memory-durable that cannot list ids, a triggered request, refused).
// (Since decision 481 the refused turn runs again and its caller hears that run: what the refused run made is never
// applied, and the run again's request or timer is, once.)
const B2 = Actor.define("adv109b2", { methods: { note: { argument: { s: Schema.String } }, log: { result: Schema.Array(Schema.String) } } })
const A2 = Actor.define("adv109a2", { methods: { go: { argument: { what: Schema.String } } } })
const b2 = Actor.implement(B2)({
  state: Schema.Array(Schema.String), methods: { note: ({ state, argument }) => ({ state: [...state, argument.s] }), log: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: [] }) }
})
const a2 = (Actor.implement(A2) as any)({
  calls: { z: Call.many(Timer.Sleep), note: Call.one(B2.methods.note) },
  methods: { go: ({ argument, request, trigger }: any) => argument.what === "trigger" ? [trigger.note({ s: "from a refused turn" }, Actor.idFor(B2)())] : [request.z({ millis: 30 })] },
  on: { response: { z: ({ trigger }: any) => [trigger.note({ s: "from a refused turn's timer" }, Actor.idFor(B2)())] } }
})
/** A store that cannot list its ids, refusing (once) the snapshot of adv109a2 whose turn wrote `~triggered` or `~timers`
 *  just before it (the turn's held writes come right before its snapshot). */
const unlisted = () => {
  const m = new Map<string, string>()
  const state = { armed: true, last: "" }
  return { m, state, store: { save: (k: string, v: string) => Effect.sync(() => {
    const refuse = state.armed && k.startsWith("adv109a2/") && (state.last === "~triggered" || state.last === "~timers")
    state.last = k
    if (refuse) { state.armed = false; throw new Error("the store is full") }
    m.set(k, v)
  }), load: (k: string) => m.get(k), saveClients: () => Effect.void, loadClients: () => undefined } }
}
const adv2 = (what: "trigger" | "timer") => silently(Effect.gen(function* () {
  const { m, store } = unlisted()
  const env = () => (ShemProvider.host as any)(a2, b2).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet)) as Layer.Layer<ShemProvider.ShemProvider>
  const kept = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const heard = yield* Effect.exit(Effect.provide(Actor.client(A2)().go({ what }), ctx))
    assert.ok(Exit.isSuccess(heard), `the refused turn's caller heard ${String(heard)}, not the run again's outcome`)
    yield* Effect.sleep(80)
    const sys = Context.get(ctx, ShemProvider.ShemProvider) as unknown as Record<symbol, Record<string, Map<unknown, unknown>>>
    return { triggered: sys[SYSTEM]!["triggered"]!.size, timers: sys[SYSTEM]!["timers"]!.size }
  }))
  assert.deepEqual(kept, { triggered: 0, timers: 0 }, "the refused turn's triggered request or timer stays in memory")
  for (const k of ["~triggered", "~timers"]) assert.ok(m.get(k) === undefined || m.get(k) === "[]", `the store keeps ${k}: ${m.get(k)}`)
  // (and a restart applies nothing of the refused turn)
  const log = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    yield* Effect.sleep(80)
    return yield* Effect.provide(Actor.client(B2)().log(), ctx)
  }))
  // (the refused run's request or timer never applied: only the run again's, once)
  assert.deepEqual(log, [what === "trigger" ? "from a refused turn" : "from a refused turn's timer"], "after a restart, the refused run's request was applied, or the run again's other than once")
}))

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV109-1 a function call that fails or dies at once leaves no port in memory (memory provider)", adv1 as never)
  yield* check("ADV109-2 a refused turn's triggered request leaves memory and the store, and only its run again's is applied, once, across a restart (a store that cannot list its ids)", adv2("trigger") as never)
  yield* check("ADV109-3 a refused turn's timer leaves memory and the store, and only its run again's fires, once, across a restart (a store that cannot list its ids)", adv2("timer") as never)
})).then(() => process.exit(failed ? 1 : 0))
