// Adversarial compile-time checks, pass 50: type-safety holes an adversarial read found (decision 232).
// Type-only: every check is inside a function never called.
import { Effect, Schema } from "effect"
import { Actor, Call, Fn, TestRuntime } from "../src/shem/index.js"

// 1. (Regression of decision 231.) `TestRuntime.invoke` takes its argument as a rest tuple typed through a
//    conditional (`[Sg["argument"]] extends [void] ? [input?, key?] : [input, key?]`). In a helper generic in a
//    method's key, that conditional is deferred, and TypeScript checks a call giving no rest elements against a
//    deferred rest type without refusing it: the argument may be left out though the method may take one. Before
//    decision 231 (`input` a fixed parameter) this was refused ("Expected 3-4 arguments").
const E50 = Actor.define("e50", { methods: { none: { result: Schema.Number }, num: { argument: Schema.Number, result: Schema.Number } } })
export const invokeGenericKey = <K extends keyof typeof E50.methods>(rt: TestRuntime, id: Actor.Id<"e50">, k: K) =>
  // @ts-expect-error `k` may be "num", which takes a number: the argument may not be left out
  rt.invoke(id, E50.methods[k])
export const useInvokeGenericKey = (rt: TestRuntime) => invokeGenericKey(rt, Actor.idFor(E50)(), "num")

// 2. (Over-tight; regression of decision 231.) `TestRuntime.provide` reads the definition's name through a
//    conditional on `run` (`Sg["name"] extends `shem.${string}` | `create:${string}` ? never : SyncFunction<Sg>`),
//    which TypeScript does not reduce for a helper's generic name, even one constrained to a pattern of its own:
//    such a helper can no longer provide its function, though `Fn.implement` (an overload, decision 230) takes it
//    and the guide says helpers generic in a name get the same checks, decided once used.
const priced50 = <const N extends `price50.${string}`>(name: N) => Fn.define(name, { argument: Schema.Number, result: Schema.Number })
export const provideGenericName = <const N extends `price50.${string}`>(rt: TestRuntime, name: N) =>
  // rejects a correct program: the name is not Shem's own (and `Fn.implement(priced50(name))` is accepted)
  rt.provide(priced50(name), (n) => ({ ok: true, result: n + 1 }))
export const implementGenericName = <const N extends `price50.${string}`>(name: N) =>
  Fn.implement(priced50(name))((n) => Effect.succeed(n + 1))

// 3. A definition typed as a union whose members' method differ in taking an argument (one void, one not): the
//    client forms distribute per member (`EachConstructor`, `EachCall`, `FnClient`, each a union of functions
//    with `ArgsOf`'s `[argument?: A]` for the void member), and TypeScript calls a union of rest-tuple functions
//    with the fewest arguments any member takes. So the argument may be left out, though decisions 205/206 say
//    the call takes an argument fitting every member (the constructor's `ConstructorArgs`, computed once over the
//    union, does refuse it).
const Dv50 = Actor.define("dv50", { make: { a: Schema.Number }, methods: { go: { result: Schema.Number } } })
const Dn50 = Actor.define("dn50", { make: { b: Schema.String }, methods: { go: { argument: { s: Schema.String }, result: Schema.Number } } })
export const unionDefinitionVoidMember = (c: boolean, both: { a: number } & { b: string }) => Effect.gen(function* () {
  // @ts-expect-error the definition may be dn50, whose go takes { s }
  Actor.messages(c ? Dv50 : Dn50).go()
  const cl = Actor.client(c ? Dv50 : Dn50)(both)
  // @ts-expect-error the actor may be dn50, whose go takes { s }
  yield* cl.go()
  // @ts-expect-error the actor may be dn50, whose go takes { s }
  yield* cl.go.trigger()
})
const Fv50 = Fn.define("fv50", { result: Schema.Number })
const Fs50 = Fn.define("fs50", { argument: { s: Schema.String }, result: Schema.Number })
const Fu50: Fn.Fn<Fn.SignatureOf<typeof Fv50> | Fn.SignatureOf<typeof Fs50>> = Fv50
export const unionSignatureVoidMember = Effect.gen(function* () {
  const f = Fn.client(Fu50)
  // @ts-expect-error the function may be fs50, which takes { s }
  yield* f()
})

// 4. The same TypeScript rule on one definition, through a key typed as a union (a method chosen at runtime):
//    `Actor.messages(D)[k]` and a client's `c[k]` are a union of the methods' functions, so the argument may be
//    left out when any of them takes none; the message or call made for "num" then carries no argument.
//    (Decision 232: a documented limit, the guide says to give the argument: TypeScript calls a union of functions
//    over different methods with the fewest arguments any takes. These lines compile.)
export const unionKeyVoidMember = (k: "none" | "num", id: Actor.Id<"e50", typeof E50>) => Effect.gen(function* () {
  // (the limit) `k` may be "num", which takes a number
  Actor.messages(E50)[k]()
  const cl = Actor.client(E50)()
  // (the limit) `k` may be "num", which takes a number
  yield* cl[k]()
  // (the limit) `k` may be "num", which takes a number
  yield* cl[k].trigger()
})
// (Since decision 380 a handler's trigger names its call, and calls take fixed parameters: the limit does not reach
// it. A union of the calls needs what each needs, so `k` being "num" refuses the argument left out.)
export const unionKeyTrigger = (k: "none" | "num", id: Actor.Id<"e50", typeof E50>) => Actor.implement(Dv50)({
  calls: { none: Call.one(E50.methods.none), num: Call.one(E50.methods.num) },
  methods: { go: ({ trigger, succeed }) => [
    // @ts-expect-error `k` may be "num", which takes a number
    trigger[k](undefined, id),
    succeed(1)] }
})
