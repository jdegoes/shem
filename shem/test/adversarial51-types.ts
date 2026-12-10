// Adversarial compile-time checks, pass 51: type-safety holes an adversarial read found (decision 233).
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, Fn, TestRuntime, Timer, Call } from "../src/shem/index.js"

// 1. Decision 232's `ArgsAll` reached messages, method and message clients, triggers, `submit` and function
//    clients, but not an implementation's `request(id)` (node.ts `Build`, still `VoidArgs` per member through
//    `BuildOf`'s distribution): with an id of a definition typed as a union (`Actor.idFor(c ? Dv : Dn)`, or
//    `Actor.idOf` of such a client), `request(id).go()` is a union of builders, the void member's taking
//    `[argument?: void]`, so the argument may be left out though the actor may be dn51, whose go takes { s }.
const Dv51 = Actor.define("dv51", { make: { a: Schema.Number }, methods: { go: { result: Schema.Number } } })
const Dn51 = Actor.define("dn51", { make: { b: Schema.String }, methods: { go: { argument: { s: Schema.String }, result: Schema.Number } } })
const Self51 = Actor.define("self51", { methods: { run: { result: Schema.Number } } })
//    (Since decision 380 a trigger names its call, not an id: a call whose definition may be either actor's go is no
//    one call, so `trigger.go` is refused whatever its argument; the void-member rule is checked on a function
//    typed as a union of signatures, one call (Fu51, defined at 4).)
export const clientOfUnionIdLeavesOut = (c: boolean, both: { a: number } & { b: string }) => {
  const id = Actor.idFor(c ? Dv51 : Dn51)(both)
  return Actor.implement(Self51)({
    calls: { go: Call.one(c ? Dv51.methods.go : Dn51.methods.go), f: Call.one(Fu51) },
    methods: { run: ({ request, succeed, trigger }) => [
      // @ts-expect-error the call may be dn51's go or dv51's: no one call to trigger
      trigger.go(undefined, id),
      // @ts-expect-error the function may be fs51, which takes { s }
      trigger.f(),
      succeed(1)] }
  })
}
// 2. (Over-tight.) The same: the void member's builder takes `void`, so the union's call takes `void & { s }`,
//    and the argument every member accepts (dv51's go, taking void, takes any: `Schema.Void` encodes any value)
//    is refused; `Actor.client(c ? Dv51 : Dn51)(both)` takes it (`cl.go({ s })`).
//    (Since decision 380, on the one call typed as a union of signatures: the call to either actor's go, above, is
//    refused, as `request.<call>` refuses it.)
export const clientOfUnionIdGivesArgument = () => Actor.implement(Self51)({
  calls: { f: Call.one(Fu51) },
  methods: { run: ({ request, succeed, trigger }) => [
    // (accepted since decision 380: { s } fits both members, fv51 taking void, which takes any; the over-tightness
    // this section recorded is gone for the one call typed as a union of signatures)
    trigger.f({ s: "x" }),
    succeed(1)] }
})

// 3. Decision 232's `TestRuntime.provide` overload for Shem's own names takes `run: never`; an implementation
//    fails it and falls through to the general overload, which takes `Timer.Sleep` and a creation. Decision 231's
//    regressions pass only because their `() => ({ ok: true, … })` is not context-sensitive: checked first
//    against `never`, its `ok` widens to `boolean` and the general overload then refuses it. An implementation
//    with a parameter (re-checked per overload), or `ok: true as const`, compiles, and is refused only when run.
const Counter51 = Actor.define("counter51", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
export const provideShemsOwnTyped = (rt: TestRuntime) => {
  // @ts-expect-error Timer.Sleep is Shem's own: the runtime answers it, so this implementation never runs
  rt.provide(Timer.Sleep, (_input) => ({ ok: true, result: undefined }))
  // @ts-expect-error Timer.Sleep is Shem's own: the runtime answers it, so this implementation never runs
  rt.provide(Timer.Sleep, () => ({ ok: true as const, result: undefined }))
  // @ts-expect-error a creation is Shem's own: the runtime answers it, so this implementation never runs
  rt.provide(Actor.create(Counter51), (_input) => ({ ok: true, result: Actor.idFor(Counter51)({ start: 0 }) }))
}

// 4. (Over-tight.) A linked slot typed as a union whose members differ in taking an argument (one void): its
//    `startWith` must give the intersection of the members' start values (node.ts `StartsOfMembers`), here
//    `void & { s }`, which nothing fits; decision 232's rule (a void member takes any) is not applied, so such a
//    slot can never be started, though `{ s }` fits both (fv51 takes any value).
const Fv51 = Fn.define("fv51", { result: Schema.Number })
const Fs51 = Fn.define("fs51", { argument: { s: Schema.String }, result: Schema.Number })
const Fu51: Fn.Fn<Fn.SignatureOf<typeof Fv51> | Fn.SignatureOf<typeof Fs51>> = Fv51
export const startUnionLinkedSignature = Actor.implement(Self51)({
  calls: { f: Call.linked(Fu51) },
  // rejects a correct program: { s } fits both members
  startWith: { f: () => ({ s: "x" }) },
  methods: { run: ({ succeed }) => [succeed(1)] }
})
export const startUnionLinkedSlot = (c: boolean) => Actor.implement(Self51)({
  calls: { f: c ? Call.linked(Fv51) : Call.linked(Fs51) },
  // rejects a correct program: { s } fits both members
  startWith: { f: () => ({ s: "x" }) },
  methods: { run: ({ succeed }) => [succeed(1)] }
})
