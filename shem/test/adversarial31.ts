/**
 * Adversarial regressions, pass 31: each check is a bug an adversarial read
 * found (it failed before its fix; decision 213). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, ShemProvider, TestRuntime, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const outcome = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? e.value : Exit.hasInterrupts(e) ? "interrupted" : Exit.hasDies(e) ? "died" : String(e)

// ---------------------------------------------------------------- ADV31-1
// An actor creates an actor that is refused at its start (its initial state does not encode, decision 212;
// the same for an `on.start` that throws). On every provider the host completes a creation itself, at once
// (`ActorHost.begin`: the init wire goes out and the request ends with the new id), so the creator's
// `done` hears ok; TestRuntime starts the created actor synchronously (`Runtime.begin` -> `make`) and ends
// the creation interrupted instead: the creator takes the other branch.
const Half1 = Actor.define("half311", { make: { n: Schema.Number }, methods: { get: { result: Schema.Number } } })
const half1 = Actor.implement(Half1)({
  state: Schema.Int, methods: { get: ({ state, succeed }) => [succeed(state)] },
  on: { start: ({ argument: { n } }) => ({ state: n }) }
})
const Maker1 = Actor.define("maker311", { methods: { make: { result: Schema.String } } })
const maker1 = Actor.implement(Maker1)({
  methods: {
    make: Method.implement(Maker1.methods.make)({
      calls: { c: Call.one(Actor.create(Half1)) },
      on: {
        start: ({ request }) => [request.c({ n: 0.5 })],
        response: { c: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? "created" : "not created")] }
      }
    })
  }
})
const adv311 = check("ADV31-1 TestRuntime: an actor's creation of an actor refused at its start answers as on memory (the provider's host completes a creation with its id)", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Maker1)()
    return outcome(yield* Effect.exit(Effect.timeout(c.make(), "1 second")))
  }).pipe(Effect.provide(ShemProvider.host(maker1, half1).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(maker1).register(half1)
  const h = rt.invoke(Actor.idFor(Maker1)(), Maker1.methods.make, undefined); rt.run()
  const onRt = rt.inbox.find((l) => l.startsWith(h.id))
  assert.deepEqual({ memory: onMemory, rt: onRt }, { memory: "created", rt: `${h.id} = "created"` })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv311
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
