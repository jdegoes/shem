/**
 * Adversarial regressions, pass 32: each check is a bug an adversarial read
 * found (it failed before its fix; decision 214). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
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

// ---------------------------------------------------------------- ADV32-1
// `TestRuntime.create(D)(argument)` hands the argument to `on.start` as given (runtime.ts `create` -> `make` ->
// `start`: `impl.init(input)`), never through the constructor Schema. Every provider sends it encoded
// (local.ts `create`: `encode(constructorSchema, argument)`, as an `init` wire carries it) and the host
// decodes it (host.ts `ActorHost.start`: `decodeWith(constructorSchema, argument)`): undeclared keys are
// dropped, and a value the Schema refuses is refused. So `on.start` sees another value under TestRuntime.
const Made1 = Actor.define("made321", { make: { n: Schema.Number }, methods: { keys: { result: Schema.Array(Schema.String) } } })
const made1 = Actor.implement(Made1)({
  state: Schema.Array(Schema.String), methods: { keys: ({ state, succeed }) => [succeed(state)] },
  on: { start: ({ argument: a }) => ({ state: Object.keys(a).sort() }) }
})
const adv321 = check("ADV32-1 TestRuntime.create: on.start sees the constructor argument through its Schema, as on memory (undeclared keys dropped)", Effect.gen(function* () {
  const arg = { n: 1, extra: 2 }
  const onMemory = yield* Effect.gen(function* () {
    const c = yield* Actor.create(Made1)(arg)
    return outcome(yield* Effect.exit(Effect.timeout(c.keys(), "1 second")))
  }).pipe(Effect.provide(ShemProvider.host(made1).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(made1)
  const id = rt.create(Made1)(arg)
  const h = rt.invoke(id, Made1.methods.keys, undefined); rt.run()
  assert.deepEqual({ memory: onMemory, rt: rt.inbox.find((l) => l.startsWith(h.id)) }, { memory: ["n"], rt: `${h.id} = ["n"]` })
}) as never)

// ---------------------------------------------------------------- ADV32-2
// A message client's argument that its method's Schema refuses (0.5 for a `Schema.Int`). On memory the
// client encodes it before anything is sent (local.ts `open`: `encode(m.schemas.argument, argument)`
// throws inside the port's start): a defect at the caller, and the actor never sees it. TestRuntime's
// message client delivers the raw value (runtime.ts `invokeFor` -> `Invoked`), and the actor's turn
// encodes it (`process`: `r.engine.messages.encode`), which throws: the actor's turn "crashed" (a defect
// blamed on the actor) and the caller hears interruption instead of the defect.
const Put2 = Actor.define("put322", { methods: { put: { argument: Schema.Int, result: Schema.Number } } })
const put2 = Actor.implement(Put2)({ methods: { put: ({ argument, succeed }) => [succeed(argument)] } })
const adv322 = check("ADV32-2 TestRuntime.messageClient: an argument its Schema refuses is the caller's defect, as on memory (not an interruption and a crash of the actor's turn)", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Put2)()
    return outcome(yield* Effect.exit(Effect.timeout(c.put(0.5), "1 second")))
  }).pipe(Effect.provide(ShemProvider.host(put2).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(put2)
  const onRt = outcome(yield* Effect.exit(Effect.timeout(rt.messageClient(Put2, Actor.idFor(Put2)())({ _tag: "put", argument: 0.5 }) as Effect.Effect<unknown, unknown>, "1 second")))
  assert.deepEqual({ memory: onMemory, rt: onRt, crashed: rt.defects.filter((d) => d.includes("a defect; its call ends interrupted")) }, { memory: "died", rt: "died", crashed: [] })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv321
  yield* adv322
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
