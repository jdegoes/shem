// Adversarial compile-time checks, pass 26: type-safety holes an adversarial
// read found (decision 208). Each `@ts-expect-error` names a wrong program
// that once compiled (or, where marked, a documented limit); each plain line
// marked "rejected" was a correct program the types refused.
// Type-only: every check is inside a function never called.
import { Effect, Schema } from "effect"
import { Actor, Fn, Invocation, ShemProvider, TestRuntime } from "../src/shem/index.js"

const D1 = Actor.define("d1u26", { methods: {
  go: { argument: { n: Schema.Number }, result: Schema.Number },
  only1: { result: Schema.Number } } })
const D2 = Actor.define("d2u26", { methods: { go: { argument: { n: Schema.Number }, result: Schema.Number } } })
const G2 = Actor.define("g2u26", { methods: { go: { argument: { s: Schema.String }, result: Schema.Number } } })
declare const id1: Actor.Id<"d1u26", typeof D1>
declare const receipt1: Invocation.Receipt<Actor.MessageOf<typeof D1> extends infer Mg ? Mg extends Actor.Message<infer Sg> ? (Sg extends { readonly name: "go" } ? Sg : never) : never : never>
declare const runtime: TestRuntime

// 1. A helper generic over a whole definition launders `NotUnion` (decision
//    207): inside the helper the result's conditional is deferred and its call
//    resolves on the true branch, so the helper's own result carries no
//    trace of the check, and a caller passing a union definition gets the
//    client form, tools or call decision 207 refuses when written directly.
//    (Each helper builds with a concrete definition; the check belongs in
//    what the applied call returns or requires, as decision 191's principle
//    says, not only in the unapplied function's type.)
const fromIdVia = <D extends Actor.Definition<string, any, any>>(d: D, id: Actor.Id<D["name"], D>) => Actor.fromId(d)(id)
const toolsVia = <D extends Actor.Definition<string, any, any>>(d: D, id: Actor.Id<D["name"], D>) => Actor.tools(d)(id)
const methodClientVia = <D extends Actor.Definition<string, any, any>>(d: D, mc: Actor.MessageClient<Actor.MessageOf<D>>) => Actor.methodClient(d)(mc)
const messageClientVia = <D extends Actor.Definition<string, any, any>>(d: D, cl: Actor.MethodClient<Actor.MessageOf<D>>) => Actor.messageClient(d)(cl)
const attachInvocationVia = <D extends Actor.Definition<string, any, any>>(d: D, r: Invocation.Receipt<Fn.SignatureOf<D["methods"][keyof D["methods"]]>>) => Invocation.attach(d)(r)
// (`TestRuntime.messageClient`'s conditional is on its own result, so an unapplied one reaches the
// caller as `never`; applied inside the helper, it is laundered the same way)
const testMessageClientApplied = <D extends Actor.Definition<string, any, any>>(d: D, id: Actor.Id<D["name"]>, m: Actor.MessageOf<D>) => runtime.messageClient(d, id)(m)

// (Decision 208: the check is now carried by what the applied call gives: an
// Effect's requirement no Layer provides (fromId, Invocation.attach), or a
// `never` result (method and message clients), refused where used. `Actor.tools`
// and `TestRuntime.messageClient` applied inside such a helper are a documented
// limit: their results carry no requirement to hold it.)
type Evidence = ShemProvider.ShemProvider | Actor.Available<"d1u26", typeof D1> | Actor.Available<"g2u26", typeof G2>
export const notUnionThroughHelpers = (c: boolean, mc: Actor.MessageClient<Actor.MessageOf<typeof D1 | typeof D2>>) => Effect.gen(function* () {
  // @ts-expect-error the definition may be g2u26; the id names d1u26 (a requirement no Layer provides)
  const viaFromId: Effect.Effect<unknown, unknown, Evidence> = fromIdVia(c ? D1 : G2, id1).only1()
  const ts = toolsVia(c ? D1 : G2, id1)   // (the limit: compiles)
  const meth = methodClientVia(c ? D1 : D2, mc)
  // @ts-expect-error a union definition gives no method client
  yield* meth.only1()
  const msg = messageClientVia(c ? D1 : D2, meth)
  // @ts-expect-error a union definition gives no message client
  yield* msg({ _tag: "only1", argument: undefined })
  // @ts-expect-error the definition may be g2u26; the receipt names d1u26 (a requirement no Layer provides)
  const reattached: Effect.Effect<unknown, unknown, Evidence> = attachInvocationVia(c ? D1 : G2, receipt1)
  yield* testMessageClientApplied(c ? D1 : D2, id1, { _tag: "only1", argument: undefined })   // (the limit: compiles)
  // (controls: one definition, the same annotation, builds)
  const viaFromIdOne: Effect.Effect<unknown, unknown, Evidence> = fromIdVia(D1, id1).only1()
  const reattachedOne: Effect.Effect<unknown, unknown, Evidence> = attachInvocationVia(D1, receipt1)
  return [ts, viaFromId, reattached, viaFromIdOne, reattachedOne]
})

// 2. `TestRuntime.create` infers the constructor argument `C` from
//    `ActorDefinition<N, C, any>`, whose phantom is covariant: for a union
//    definition it takes the wider member's argument (`{ a }`), though the
//    actor may be the member needing `{ a, b }` (the runtime hands the input
//    to `init` unchecked); and it refuses an argument fitting both members
//    when neither constructor is wider. `Actor.create` reads constructors
//    per member (`ConstructorArgs`, decisions 205 and 206); this does not.
const C1 = Actor.define("c1u26", { make: { a: Schema.Number }, methods: { go: { result: Schema.Number } } })
const C2 = Actor.define("c2u26", { make: { b: Schema.String }, methods: { go: { result: Schema.Number } } })
const C3 = Actor.define("c3u26", { make: { a: Schema.Number, b: Schema.String }, methods: { go: { result: Schema.Number } } })
export const runtimeCreateOfUnion = (c: boolean) => {
  // @ts-expect-error the actor may be c3u26, whose constructor needs b
  runtime.create(c ? C1 : C3)({ a: 1 })
}
export const runtimeCreateOfUnionRejected = (c: boolean) =>
  runtime.create(c ? C1 : C2)({ a: 1, b: "x" }) // rejected: fits both members' constructors
