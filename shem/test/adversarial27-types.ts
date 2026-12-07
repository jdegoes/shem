// Adversarial compile-time checks, pass 27: type-safety holes an adversarial
// read found (decision 209). Each `@ts-expect-error` names a wrong program that compiles
// today (tsc reports it unused, TS2578).
// Type-only: every check is inside a function never called.
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, TestRuntime } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

declare const runtime: TestRuntime

// 1. `Cli.App`'s `layer` is typed `Layer<unknown, unknown, never>`: a Layer
//    claiming to provide every service, so `Effect.provide(app.layer)`
//    discharges any requirement, evidence for functions and actor types the
//    application's Layer does not provide included (and decision 208's
//    `UnionDefinition`, which no Layer is to provide).
const A1 = Actor.define("a1u27", { methods: { go: { argument: { n: Schema.Number }, result: Schema.Number } } })
const NotInApp = Actor.define("notinappu27", { methods: { go: { result: Schema.Number } } })
const FNotInApp = Fn.define("fnotinappu27", { argument: { n: Schema.Number }, result: Schema.Number })
declare const appEnv: Layer.Layer<ShemProvider.ShemProvider | Actor.Available<"a1u27", typeof A1>>
const app = Cli.app([A1], appEnv)
export const cliAppLayerProvidesEverything = () => {
  const usesOthers = Effect.gen(function* () {
    const f = yield* Fn.client(FNotInApp)
    const o = yield* Actor.client(NotInApp)()
    return (yield* f({ n: 1 })) + (yield* o.go())
  })
  // @ts-expect-error the application's Layer provides neither fnotinappu27 nor notinappu27
  const run: Effect.Effect<number, unknown, never> = usesOthers.pipe(Effect.provide(app.layer))
  return run
}

// 2. `TestRuntime.invoke`, `send` and `provide` read a signature typed as a
//    union (`Fn.Definition<A | B>`, `Fn.Fn<A | B>`) as a whole: the argument,
//    the element sent and a function's result may fit only one member,
//    though at runtime the definition is one of them. Decision 205 reads
//    such a signature element by element (`FnClient`, `Norm`); these do not.
const M1 = Actor.define("m1u27", { methods: {
  go: { argument: { n: Schema.Number }, result: Schema.Number },
  st: { receives: Schema.Number, yields: Schema.Number } } })
const M2 = Actor.define("m1u27", { methods: {
  go: { argument: { s: Schema.String }, result: Schema.Number },
  st: { receives: Schema.String, yields: Schema.Number } } })
type Go1 = Fn.SignatureOf<typeof M1.methods.go>
type Go2 = Fn.SignatureOf<typeof M2.methods.go>
type St1 = Fn.SignatureOf<typeof M1.methods.st>
type St2 = Fn.SignatureOf<typeof M2.methods.st>
const F1 = Fn.define("fu27", { argument: { n: Schema.Number }, result: Schema.Number })
const F2 = Fn.define("fu27", { argument: { n: Schema.Number }, result: Schema.String })
declare const idM: Actor.Id<"m1u27", typeof M1>
export const testRuntimeUnionSignatures = (c: boolean) => {
  const go: Fn.Definition<Go1 | Go2> = c ? M1.methods.go : M2.methods.go
  // @ts-expect-error the method may be m2's go, whose argument is { s }
  runtime.invoke(idM, go, { n: 1 })
  const st: Fn.Definition<St1 | St2> = c ? M1.methods.st : M2.methods.st
  // (decision 209: invoke takes no union signature at all, its setup here included)
  // @ts-expect-error the method may be either st: TestRuntime.invoke takes no union signature
  const h = runtime.invoke(idM, st, undefined)
  // @ts-expect-error the method may be m2's st, which receives strings
  runtime.send(h, 1)
  const f: Fn.Fn<Fn.SignatureOf<typeof F1> | Fn.SignatureOf<typeof F2>> = c ? F1 : F2
  // @ts-expect-error the function may be F2, whose result is a string
  runtime.provide(f, () => ({ ok: true, result: 1 }))
}

// 3. `Actor.messageSchema` and `Actor.idSchema` of a definition typed as a
//    union: the Schema is one member's at runtime, but its type encodes any
//    member's message or id (`MessageOf` and `ActorId<D["name"], D>`
//    distribute), so encoding a message only the other member has, or the
//    other member's id, compiles and fails when it runs.
const U1 = Actor.define("u1u27", { methods: { go: { result: Schema.Number }, only1: { result: Schema.Number } } })
const U2 = Actor.define("u2u27", { methods: { go: { result: Schema.Number }, only2: { result: Schema.String } } })
export const schemasOfUnionDefinitions = (c: boolean) => {
  const messages = Actor.messageSchema(c ? U1 : U2)
  // @ts-expect-error the Schema may be u1u27's, which has no only2
  Schema.encodeSync(messages)({ _tag: "only2", argument: undefined })
  const ids = Actor.idSchema(c ? U1 : U2)
  // @ts-expect-error the Schema may be u1u27's, whose actor literal is not u2u27
  Schema.encodeSync(ids)(Actor.upsert(U2)())
}
