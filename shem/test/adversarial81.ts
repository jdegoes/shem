/**
 * Adversarial regressions, pass 81: each check is a bug an adversarial read
 * found (each failed before its fix; decision 264). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, TestRuntime, Call, Method, Mode } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV81-1
// A handler table is read by plain indexing (implement.ts `pick`: `table[on][key]`), so a child slot named like an
// Object.prototype member ("constructor", "toString") whose `done` (or `yielded`) entry is absent, in a table that
// has others, finds the prototype's function as its handler: `Object` answers the context object itself, which
// decision 263's reaction check now refuses ("answered caller, callee, children, ..."), and `toString` answers a
// string. The turn is a defect: an invocation whose unhandled child ends is interrupted instead of going on.
const Up81 = Fn.define("up81", { argument: Schema.String, result: Schema.String })
const up81 = Fn.implement(Up81)((s) => Effect.succeed(s.toUpperCase()))
const Slow81 = Fn.define("slow81", { argument: Schema.String, result: Schema.String })
const slow81 = Fn.implement(Slow81)((s) => Effect.as(Effect.sleep("50 millis"), s))
const slotted = (slot: string) => {
  const D = Actor.define(`adv81slot-${slot}`, { methods: { go: { result: Schema.String } } })
  const impl = Actor.implement(D)({
    methods: {
      go: Method.implement(D.methods.go)({
        calls: { [slot]: Call.one(Up81), other: Call.one(Slow81) } as never,
        on: {
          start: ({ request }: any) => [request[slot]("x"), request.other("y")],
          response: { other: ({ response, succeed }: any) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] }
        } as never
      })
    }
  })
  return Effect.gen(function* () {
    const c = Actor.client(D)()
    return yield* Effect.exit(c.go())
  }).pipe(Effect.provide(ShemProvider.host(impl).pipe(Layer.provide(Layer.mergeAll(up81, slow81)), Layer.provideMerge(ShemProvider.memory))))
}
const adv1 = check("ADV81-1 a child slot named like an Object.prototype member, with no done handler of its own, is not a defect", Effect.gen(function* () {
  for (const slot of ["plain", "constructor", "toString"]) {
    const exit = yield* slotted(slot)
    assert.ok(Exit.isSuccess(exit) && exit.value === "y", `slot ${slot}: the invocation ended ${String(exit)}`)
  }
}) as never)

// ---------------------------------------------------------------- ADV81-2
// `Actor.implement` checks a method handled by an invocation child against the children with `k in children`,
// which reads the prototype too: a method named "toString" or "constructor" (which `Actor.define` accepts) is
// refused when built, "the child toString shares its name with a method handled by an invocation child", with no
// such child.
const adv2 = check("ADV81-2 a method named like an Object.prototype member can be handled by an invocation child", Effect.gen(function* () {
  for (const m of ["toString", "constructor"]) {
    const D = Actor.define(`adv81m-${m}`, { methods: { [m]: { result: Schema.Number } } as never })
    let impl: any
    try {
      impl = Actor.implement(D)({ methods: { [m]: Method.implement((D.methods as any)[m])({ on: { start: ({ succeed }: any) => [succeed(7)] } } as never) } } as never)
    } catch (e) { assert.fail(`method ${m}: refused when built: ${e instanceof Error ? e.message : String(e)}`) }
    const r = yield* Effect.gen(function* () {
      const c: any = Actor.client(D)()
      return yield* (c[m]() as Effect.Effect<number>)
    }).pipe(Effect.provide(ShemProvider.host(impl).pipe(Layer.provideMerge(ShemProvider.memory))))
    assert.equal(r, 7, `method ${m}`)
  }
}) as never)

// ---------------------------------------------------------------- ADV81-3
// (Found by properties/lifetimes-values.ts, seed p81-b.) A node that ends inside the actor (a mode, a request node)
// with a value its result Schema refuses (1.5 for `Schema.Int`): TestRuntime encodes every op of a turn
// (runtime.ts `line = ... r.engine.encode(op)`), so the parent's `done` decision, which carries that value, does not
// encode, and the turn is a defect (the method that entered the mode interrupted, the done handler not run). A
// provider's host (host.ts `plan`) only snapshots the new state, never encodes the turn's decisions, so on memory
// and SQLite the parent's `done` hears the value its Schema refuses, and the method succeeds.
const Enc81 = Actor.define("adv81enc", { methods: { go: { result: Schema.Number }, log: { result: Schema.String } } })
const enc81 = Actor.implement(Enc81)({
  state: Schema.String, modes: { idle: Schema.Null, run: Mode.make({ result: Schema.Int, on: { start: ({ succeed }) => [succeed(1.5)] } }) },
  methods: {
    go: ({ enter, succeed }) => [enter("run"), succeed(1)],
    log: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: "" }), response: { run: ({ state, response }) => ({ state: state + `done:${Exit.isSuccess(response) ? String(response.value) : "not ok"};` }) } }
})
const adv3 = check("ADV81-3 a mode's end its Schema refuses: memory and TestRuntime agree", Effect.gen(function* () {
  const rt = new TestRuntime().register(enc81)
  const id = Actor.idFor(Enc81)()
  const g = rt.invoke(id, Enc81.methods.go, undefined as never); rt.run()
  const l = rt.invoke(id, Enc81.methods.log, undefined as never); rt.run()
  const line = (h: { id: string }) => rt.inbox.find((x) => x.startsWith(h.id))?.slice(h.id.length + 1)
  const onRt = { go: line(g), log: line(l) }
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Enc81)()
    const go = yield* Effect.exit(c.go())
    yield* Effect.sleep("30 millis")
    const log = yield* c.log()
    return { go: Exit.isSuccess(go) ? `= ${go.value}` : "interrupted", log: `= ${JSON.stringify(log)}` }
  }).pipe(Effect.provide(ShemProvider.host(enc81).pipe(Layer.provideMerge(ShemProvider.memory))))
  assert.deepEqual(onMemory, onRt, `memory ${JSON.stringify(onMemory)}, TestRuntime ${JSON.stringify(onRt)}`)
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
  yield* adv3
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
