/**
 * Adversarial regressions, pass 30: each check is a bug an adversarial read
 * found (it failed before its fix; decision 212). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, ShemProvider, TestRuntime } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const outcome = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? e.value : Exit.hasInterrupts(e) ? "interrupted" : Exit.hasDies(e) ? "died" : String(e)

// ---------------------------------------------------------------- ADV30-1
// a one-turn method whose result is an annotated Schema.Void: the engine ends it for the handler only when
// the result Schema is the Schema.Void object itself (engine.ts identity check), so it is a defect, interrupted
const Acc1 = Actor.define("acc301", { methods: {
  add: { argument: Schema.Number, result: Schema.Void.annotate({ description: "nothing" }) },
  get: { result: Schema.Number }
} })
const acc1 = Actor.implement(Acc1)({
  state: Schema.Number, methods: {
    add: ({ state, argument }) => ({ state: state + argument }),
    get: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }) }
})
const adv301 = check("ADV30-1 a one-turn method whose void result Schema is annotated ends by itself, as with Schema.Void (memory and TestRuntime)", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Acc1)()
    return outcome(yield* Effect.exit(Effect.timeout(c.add(2), "1 second")))
  }).pipe(Effect.provide(ShemProvider.host(acc1).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(acc1)
  const h = rt.invoke(Actor.idFor(Acc1)(), Acc1.methods.add, 2); rt.run()
  assert.deepEqual({ memory: onMemory, rt: rt.inbox, defects: rt.defects }, { memory: undefined, rt: [`${h.id} = undefined`], defects: [] })
}) as never)

// ---------------------------------------------------------------- ADV30-2
// an actor whose initial state does not encode starts on memory and TestRuntime (decision 211); with a store
// (`persistent`), saving its first snapshot throws inside `hostOrThrow` after the host was kept, so the first
// reach is refused (a defect out of `Actor.client`) and the second one works
const Half2 = Actor.define("half302", { methods: { set: { argument: Schema.Number, result: Schema.Number } } })
const half2 = Actor.implement(Half2)({
  state: Schema.Int, methods: { set: ({ argument, succeed }) => ({ state: argument, do: [succeed(argument)] }) },
  on: { start: () => ({ state: 0.5 }) }
})
// (decision 212: such an actor is refused on every provider, as an `init` that throws; the check is that the
// persistent provider refuses it on every reach as memory does, not once and then starts it. Since decision 373 an
// actor's first state is worked out from its `on.start` when it is created, as `init`'s was)
const adv302 = check("ADV30-2 persistent: an actor whose first state does not encode is refused on every reach, as on memory (not refused once, then started)", Effect.gen(function* () {
  const run = Effect.gen(function* () {
    const first = outcome(yield* Effect.exit(Effect.timeout(Actor.client(Half2)().set(1), "1 second")))
    const second = outcome(yield* Effect.exit(Effect.timeout(Actor.client(Half2)().set(2), "1 second")))
    return { first, second }
  })
  const onMemory = yield* run.pipe(Effect.provide(ShemProvider.host(half2).pipe(Layer.provideMerge(ShemProvider.memory))))
  const onStore = yield* run.pipe(Effect.provide(ShemProvider.host(half2).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.memoryStore))))
  assert.deepEqual(onStore, onMemory)
  assert.ok(typeof onMemory.first !== "number" && typeof onMemory.second !== "number", `memory answered ${JSON.stringify(onMemory)}`)
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv301
  yield* adv302
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
