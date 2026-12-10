/**
 * Adversarial regressions, pass 29: each check is a bug an adversarial read
 * found (it failed before its fix; decision 211). Prints `ok - <name>` or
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
const outcome = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? e.value : Exit.hasInterrupts(e) ? "interrupted" : String(e)

// ---------------------------------------------------------------- ADV29-1
const Bad1 = Actor.define("bad291", { methods: { get: { result: Schema.Number } } })
const bad1 = Actor.implement(Bad1)({
  state: Schema.Number, methods: { get: ({ state, succeed }) => [succeed(state)] },
  on: { start: ({ argument }) => ({ state: ((): number => { throw new Error("no") })() }) }
})
const adv291 = check("ADV29-1 TestRuntime.messageClient: a call to an actor for an argument whose start crashes ends interrupted, as on memory", Effect.gen(function* () {
  const onMemory = yield* Effect.exit(Effect.timeout(Actor.client(Bad1)().get(), "1 second")
    .pipe(Effect.provide(ShemProvider.host(bad1).pipe(Layer.provideMerge(ShemProvider.memory)))))
  const rt = new TestRuntime().register(bad1)
  const mc = rt.messageClient(Bad1, Actor.idFor(Bad1)())
  const onRt = outcome(yield* Effect.exit(Effect.timeout(mc({ _tag: "get", argument: undefined }) as Effect.Effect<unknown, unknown>, "1 second")))
  // memory: the call fails (the actor does not exist, ADV3-4), never a timeout; TestRuntime: interrupted, never a timeout
  assert.ok(Exit.isFailure(onMemory) && !String(onMemory).includes("Timeout"), `memory: ${String(onMemory)}`)
  assert.equal(onRt, "interrupted")
}) as never)

// ---------------------------------------------------------------- ADV29-2
const Quiet2 = Actor.define("quiet292", { methods: { get: { result: Schema.Number, yields: Schema.Never.annotate({ description: "nothing" }) } } })
const quiet2 = Actor.implement(Quiet2)({
  methods: { get: ({ succeed }) => [succeed(7)] }
})
const adv292 = check("ADV29-2 memory: a method whose yields is an annotated Schema.Never answers as an Effect, as its type says", Effect.gen(function* () {
  const c = Actor.client(Quiet2)()
  const r = yield* Effect.exit(Effect.timeout(c.get(), "1 second"))
  assert.equal(outcome(r), 7)
}).pipe(Effect.provide(ShemProvider.host(quiet2).pipe(Layer.provideMerge(ShemProvider.memory)))) as never)

// ---------------------------------------------------------------- ADV29-3
const Fix3 = Actor.define("fix293", { methods: { set: { argument: Schema.Number, result: Schema.Number }, get: { result: Schema.Number } } })
const fix3 = Actor.implement(Fix3)({
  state: Schema.Int, methods: {
    set: ({ argument, succeed }) => ({ state: argument, do: [succeed(argument)] }),
    get: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0.5 }) }
})
// (decision 212 reverses decision 211's choice: an initial state that does not encode is refused, as an
// `init` that throws, on every provider and TestRuntime alike; the check is that they agree. Since decision 373 an
// actor's first state is worked out from its `on.start` when it is created, as `init`'s was)
const adv293 = check("ADV29-3 TestRuntime and memory agree on an actor whose first state does not encode: refused, its calls not answered as if it ran", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const s = outcome(yield* Effect.exit(Effect.timeout(Actor.client(Fix3)().set(1), "1 second")))
    const g = outcome(yield* Effect.exit(Effect.timeout(Actor.client(Fix3)().get(), "1 second")))
    return { set: s, get: g }
  }).pipe(Effect.provide(ShemProvider.host(fix3).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(fix3)
  const id = Actor.idFor(Fix3)()
  const s = rt.invoke(id, Fix3.methods.set, 1); rt.run()
  const g = rt.invoke(id, Fix3.methods.get, undefined); rt.run()
  assert.ok(typeof onMemory.set !== "number" && typeof onMemory.get !== "number", `memory answered ${JSON.stringify(onMemory)}`)
  assert.deepEqual(rt.inbox, [`${s.id} interrupted`, `${g.id} interrupted`])
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv291
  yield* adv293
  yield* adv292
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
