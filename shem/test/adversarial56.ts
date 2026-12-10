/**
 * Adversarial regressions, pass 56: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import { Actor, ShemProvider, TestRuntime, Timer, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV56-1
// Decision 237's TestRuntime fix is incomplete. A provider's host runs a creation's answer as a turn within the
// processing (host.ts `process`/`turnOnce`): what that turn requests joins the END of the processing's openings
// (`opened.push(o)`), after the openings the processing still holds. TestRuntime now answers the creation at the front
// (runtime.ts `begin` -> `endFrom(..., true)`), but the `done` turn's own openings are then delivered at the
// front too (runtime.ts `process`: `this.deliver(f.to, f.message, true)`), AHEAD of the processing's remaining openings.
// So the requests are begun in another order: here the creating turn opens [mk (a creation), s1 (a sleep)],
// and `done.mk` opens s2 (a sleep of the same length). On every provider s1 is set first (memory, Cloudflare by
// its timer sequence, Golem by its placement), so s1 ends first; on TestRuntime s2 is set first and ends first.
// (Any request order is observable the same way: calls to another actor arrive in the other order.)
const Made = Actor.define("adv56made", { make: { n: Schema.Number }, methods: {} })
const made = Actor.implement(Made)({ state: Schema.Number, methods: {},
  on: { start: ({ argument }: any) => ({ state: argument.n }) } } as never)
const Timed = Actor.define("adv56timed", { methods: { go: { result: Schema.String } } })
const fin = (state: ReadonlyArray<string>, succeed: (s: string) => unknown) => state.length === 2 ? { state, do: [succeed(state.join(","))] } : { state }
const timed = Actor.implement(Timed)({
  methods: {
    go: Method.implement(Timed.methods.go)({
      state: Schema.Array(Schema.String), calls: { mk: Call.one(Actor.create(Made)), s1: Call.one(Timer.Sleep), s2: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }: any) => ({ state: [], do: [request.mk({ n: 1 }), request.s1({ millis: 30 })] }),
        response: {
          mk: ({ request }: any) => [request.s2({ millis: 30 })],
          s1: ({ state, succeed }: any) => fin([...state, "s1"], succeed),
          s2: ({ state, succeed }: any) => fin([...state, "s2"], succeed)
        }
      }
    } as never)
  }
} as never)
const adv1 = check("ADV56-1 TestRuntime: what a creation's done turn requests is begun after the processing's other openings, as a provider's host begins it", Effect.gen(function* () {
  const rt = new TestRuntime().register(made as never).register(timed as never)
  const fiber = Effect.runFork((rt.messageClient(Timed as never, Actor.idFor(Timed)() as never) as any)({ _tag: "go", argument: undefined }) as Effect.Effect<string, unknown>)
  rt.run()
  rt.advance(30)
  rt.run()
  const testRuntime = yield* Fiber.join(fiber)
  const memory = yield* (Effect.gen(function* () {
    const c = Actor.client(Timed)()
    return yield* ((c as any).go() as Effect.Effect<string>)
  }).pipe(Effect.provide(ShemProvider.host(made as never, timed as never).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<string>)
  assert.deepEqual({ testRuntime }, { testRuntime: memory })
}) as never)

// ---------------------------------------------------------------- ADV56-2
// The same order, without a creation: the root cause is general. A provider's host runs one processing's openings
// breadth-first (host.ts `processOnce`: what an opening turn requests is pushed after the openings still queued);
// TestRuntime runs them depth-first (runtime.ts `process` delivers each turn's openings at the queue's front, ahead
// of the processing's remaining ones). Here the invocation opens [r, s1], r a request node whose start (run in its
// opening turn) opens its own sleep t. On memory s1 is set before t (s1 ends first); on TestRuntime t is set
// first, ahead of s1, and ends first.
const Waiter = Actor.define("adv56waiter", { methods: { wait: {} } })
const waiter = Actor.implement(Waiter)({ methods: { wait: Method.implement(Waiter.methods.wait)({} as never) } } as never)
const Nested = Actor.define("adv56nested", { methods: { go: { result: Schema.String } } })
const r = Call.handled(Waiter.methods.wait, {
  emit: Schema.String,
  calls: { t: Call.one(Timer.Sleep) },
  on: { start: ({ request }: any) => [request.t({ millis: 30 })], response: { t: ({ emit }: any) => [emit("t")] } }
} as never)
const nested = Actor.implement(Nested)({
  methods: {
    go: Method.implement(Nested.methods.go)({
      state: Schema.Array(Schema.String), calls: { r: Call.one(r as never), s1: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }: any) => ({ state: [], do: [request.r(undefined, Actor.idFor(Waiter)()), request.s1({ millis: 30 })] }),
        emitted: { r: ({ state, succeed, element }: any) => fin([...state, element], succeed) },
        response: { s1: ({ state, succeed }: any) => fin([...state, "s1"], succeed) }
      }
    } as never)
  }
} as never)
const adv2 = check("ADV56-2 TestRuntime: one processing's openings run breadth-first, as a provider's host runs them, so what an opening turn requests is begun after the processing's other openings", Effect.gen(function* () {
  const rt = new TestRuntime().register(waiter as never).register(nested as never)
  const fiber = Effect.runFork((rt.messageClient(Nested as never, Actor.idFor(Nested)() as never) as any)({ _tag: "go", argument: undefined }) as Effect.Effect<string, unknown>)
  rt.run()
  rt.advance(30)
  rt.run()
  const testRuntime = yield* Fiber.join(fiber)
  const memory = yield* (Effect.gen(function* () {
    const c = Actor.client(Nested)()
    return yield* ((c as any).go() as Effect.Effect<string>)
  }).pipe(Effect.provide(ShemProvider.host(waiter as never, nested as never).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<string>)
  assert.deepEqual({ testRuntime }, { testRuntime: memory })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
