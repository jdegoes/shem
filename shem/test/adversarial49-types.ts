// Adversarial compile-time checks, pass 49: type-safety holes an adversarial read found (decision 231).
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, TestRuntime, Timer } from "../src/shem/index.js"

// 1. Decision 230 made `Fn.implement` of Shem's own definitions (`Timer.Sleep`, `Actor.create(D)`) give nothing
//    callable, as every host answers them itself; but `TestRuntime.provide` takes them (`f: Fn<Sg>`: both are
//    `kind: "function"`, which decision 191's "functions only" admits), and the runtime answers `shem.sleep` and
//    `create:…` before it looks up a provided function (runtime.ts, `shem.sleep` → a timer; `create:` → a
//    creation), so a test "speeding up" its timers, or faking a creation, compiles and is silently ignored.
const Counter49 = Actor.define("counter49", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
export const provideShemsOwn = () => {
  const rt = new TestRuntime()
  // @ts-expect-error Timer.Sleep is Shem's own: the runtime answers it, so this implementation never runs
  rt.provide(Timer.Sleep, () => ({ ok: true, result: undefined }))
  // @ts-expect-error a creation is Shem's own: the runtime answers it, so this implementation never runs
  rt.provide(Actor.create(Counter49), () => ({ ok: true, result: Actor.upsert(Counter49)({ start: 0 }) }))
  return rt
}

// 2. (Over-tight.) `TestRuntime.invoke` takes the argument as a required parameter typed through a conditional
//    (`OneSig<Sg, Sg["argument"]>`), so TypeScript's "a trailing void parameter may be left out" never applies:
//    a method that takes nothing must be invoked with an explicit `undefined`, though every client form leaves
//    it out (`ArgsOf`: `c.next()`, `Actor.messages(D).next()`).
export const invokeTakesNothing = () => {
  const rt = new TestRuntime()
  const id = rt.create(Counter49)({ start: 0 })
  // (decision 232: a documented limit, the void argument written out; leaving it out let a helper generic over the
  // method leave out a required one, adversarial50-types.ts 1)
  // @ts-expect-error the limit: TestRuntime.invoke takes a void argument written out
  const h = rt.invoke(id, Counter49.methods.next)
  return h
}
