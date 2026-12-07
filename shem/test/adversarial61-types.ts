// Adversarial compile-time checks, pass 61: type-safety holes an adversarial read found (decision 243).
// Type-only: every check is inside a function never called.
import { Effect, Schema } from "effect"
import { Actor, Child, Fn, TestRuntime } from "../src/shem/index.js"

// 1. An argument (or constructor) declared `Schema.Never` takes no value, yet every "may it be left out?" test
//    (`ArgsAll`, `ArgsOf`, `ConstructorArgs`, node.ts's `OneCallArgs`/`AcrossArgs`) reads `[never] extends [void]`
//    as true, so the call takes no argument: `c()` compiles, and at runtime `undefined` is refused by
//    `Schema.Never` (the client's `Schema.asserts`, the constructor's `toJson`, `upsertInput`): a defect on every
//    call. A natural slip for "no argument" (`Schema.Never` is what `yields`/`receives`/`error` default to).
const Never61 = Fn.define("never61", { argument: Schema.Never, result: Schema.Number })
const NeverActor61 = Actor.define("neveractor61", { make: Schema.Never, methods: { go: { argument: Schema.Never, result: Schema.Number } } })
export const neverArgumentClient61 = () => Effect.gen(function* () {
  const c = yield* Fn.client(Never61)
  // @ts-expect-error the argument is never: no call can be made
  const r: number = yield* c()
  // @ts-expect-error the argument is never: no call can be made
  yield* c.trigger()
  // @ts-expect-error the argument is never: no call can be made
  yield* c.schedule(new Date())
  return r
})
export const neverConstructor61 = () => Effect.gen(function* () {
  // @ts-expect-error the constructor is never: no actor can be created
  const a = yield* Actor.create(NeverActor61)()
  // @ts-expect-error the constructor is never: no actor can be named
  const b = yield* Actor.client(NeverActor61)()
  // @ts-expect-error the constructor is never: no actor can be named
  const id = Actor.upsert(NeverActor61)()
  return [a, b, id]
})
export const neverMethodArgument61 = (a: Actor.Client<typeof NeverActor61>) => Effect.gen(function* () {
  // @ts-expect-error the method's argument is never: no call can be made
  const r: number = yield* a.go()
  // @ts-expect-error the method's argument is never: no call can be made
  yield* a.go.submit()
  // @ts-expect-error the method's argument is never: no message can be built
  const m = Actor.messages(NeverActor61).go()
  return [r, m]
})
export const neverTestRuntime61 = (rt: TestRuntime) => {
  // @ts-expect-error the constructor is never: no actor can be created
  return rt.create(NeverActor61)()
}
const Self61 = Actor.define("self61", { methods: { run: { result: Schema.Number } } })
export const neverInActor61 = (): void => { Actor.implement(Self61)({
  children: { n: Child.one(Never61) },
  methods: { run: ({ call, client, succeed }) => [
    // @ts-expect-error the argument is never: no request can be made
    call("n"),
    // @ts-expect-error the argument is never: no request can be made
    client(Never61)(),
    succeed(1)] }
}) }
