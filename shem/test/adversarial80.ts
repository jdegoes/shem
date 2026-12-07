/**
 * Adversarial regressions, pass 80: each check is a bug an adversarial read
 * found (each failed before its fix; decision 263). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Child, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV80-1
// (Found by the type pass.) A reaction is outputs, or `{ state, do }`; handlers are typed through inferred type
// parameters, where TypeScript checks a returned object for no excess keys, so `{ state, does: [...] }` (a misspelled
// `do`) compiles. `evolve` took its state and `effects` read `do ?? []`: the outputs were dropped silently (a one-turn
// method changed its state and was interrupted for not ending; an invocation child hung). Now such a reaction is that
// turn's defect, as a handler that throws: nothing changes, and the invocation ends interrupted.
const Tally80 = Actor.define("adv80tally", { methods: { bump: { result: Schema.Number }, slow: { result: Schema.Number }, value: { result: Schema.Number } } })
const tally80 = Actor.implement(Tally80)({
  state: Schema.Number,
  init: () => 0,
  methods: {
    bump: ({ state, succeed }) => ({ state: state + 1, does: [succeed(state + 1)] }),
    slow: Child.invocation(Tally80.methods.slow, { on: { start: ({ succeed }) => ({ state: undefined, does: [succeed(1)] }) } }),
    value: ({ state, succeed }) => [succeed(state)]
  }
})
const adv1 = check("ADV80-1 memory: a reaction with a key other than state and do is a defect, its turn undone", Effect.gen(function* () {
  const c = yield* Actor.client(Tally80)()
  const bumped = yield* Effect.exit(c.bump())
  assert.ok(Exit.isFailure(bumped) && Exit.hasInterrupts(bumped), `bump: ${String(bumped)}`)
  assert.equal(yield* c.value(), 0, "the misspelled reaction's state was kept")
  const slow = yield* Effect.exit(Effect.timeout(c.slow(), "5 seconds"))
  assert.ok(Exit.isFailure(slow) && Exit.hasInterrupts(slow), `the invocation child did not end interrupted: ${String(slow)}`)
}).pipe(Effect.provide(ShemProvider.host(tally80).pipe(Layer.provideMerge(ShemProvider.memory)))) as never)

// ---------------------------------------------------------------- ADV80-2
// (Found by the type pass.) An inline Schema mode only holds data: it never ends (`enter` and its parent's removal
// report no end), so `done` for a modes slot whose every case is one never runs. Refused when built, as decision 262
// refuses `yielded` for a child that emits nothing; a slot with a mode that can end, and a mode with no handlers of
// its own, are accepted.
const Lamp80 = Actor.define("adv80lamp", { methods: { toggle: {} } })
const adv2 = check("ADV80-2 done for a modes slot of only Schema modes is refused when built", Effect.sync(() => {
  assert.throws(() => Actor.implement(Lamp80)({
    children: { m: Child.modes({ off: Schema.Null, on: Schema.Number }) },
    on: { done: { m: () => [] } } as never,
    methods: { toggle: () => [] }
  }), /on\.done\.m would never run/)
  assert.throws(() => Child.invocation(Lamp80.methods.toggle, {
    children: { m: Child.modes({ off: Schema.Null }) },
    on: { done: { m: () => [] } } as never
  }), /on\.done\.m would never run/)
  // (those that can run are accepted, and a mode with only state is legitimate)
  Actor.implement(Lamp80)({
    children: { m: Child.modes({ off: Schema.Null, timed: Child.mode({ on: { start: ({ succeed }) => [succeed()] } }), held: Child.mode({ state: Schema.Number, init: () => 0 }) }) },
    on: { done: { m: () => [] } },
    methods: { toggle: () => [] }
  })
}))

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
