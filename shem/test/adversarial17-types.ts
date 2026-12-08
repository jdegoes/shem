// Adversarial compile-time checks, pass 17: type-safety holes an adversarial
// read found (decision 199). Each `@ts-expect-error` names a wrong program that
// once compiled; each line marked "rejects a correct program" once failed to
// compile.
// Type-only: every check is inside a function never called.
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, Harness, Model, ShemProvider } from "../src/shem/index.js"

// 1. (Over-tight, decision 198.) `Fn.implement` now gives
//    `Layer<FnAvailableOf<Sg>>`, which a generic helper cannot name: the public
//    evidence type is `Fn.Available<N, Sg>`, and `FnAvailableOf` is not exported.
//    A helper whose result is annotated with the public type no longer builds,
//    though for every `Sg` (`any` included) the Layer provides that evidence.
//    (Decision 199: the evidence an implementation provides is exported as
//    `Fn.AvailableOf<Sg>`, the type a helper generic over a whole signature
//    names; `Fn.Available<Sg["name"], Sg>` would split no union, but cannot
//    stand for `any`, which provides `Fn.Available<string, Signature>`.)
export const helperReturningImplementation = <Sg extends Fn.Signature>(f: Fn.Fn<Sg>, run: Fn.Implementation<Sg, never>) => {
  // the implementation's Layer, typed with the exported evidence of its signature
  const layer: Layer.Layer<Fn.AvailableOf<Sg>> = Fn.implement(f)(run)
  return layer
}

// 2. `ShemProvider.remote` distributes over a union of definitions: given one
//    definition typed as a union (`which ? A : B`), it provides the evidence of
//    both, though at runtime it resolves and adds only the one it was given.
//    `ShemProvider.host` refuses a union of implementations (decision 191);
//    `remote` does not, for functions or actors.
const UA = Fn.define("ua17", { result: Schema.Number })
const UB = Fn.define("ub17", { result: Schema.Number })
declare const which: boolean
const UF = which ? UA : UB
export const remoteUnionFunction = () => {
  const layer = ShemProvider.remote({ functions: [UF] })
  // @ts-expect-error the Layer resolves one of ua17 and ub17, not both
  const both: Effect.Effect<unknown, ShemProvider.Unavailable, ShemProvider.ShemProvider> = Effect.provide(Effect.zip(Fn.client(UA), Fn.client(UB)), layer)
  return both
}
const RA = Actor.define("ra17", { methods: { go: { result: Schema.Number } } })
const RB = Actor.define("rb17", { methods: { go: { result: Schema.Number } } })
const RU = which ? RA : RB
export const remoteUnionActor = () => {
  const layer = ShemProvider.remote({ actors: [RU] })
  // @ts-expect-error the Layer resolves one of ra17 and rb17, not both
  const both: Effect.Effect<unknown, ShemProvider.Unavailable, ShemProvider.ShemProvider> = Effect.provide(Effect.zip(Actor.client(RA)().go(), Actor.client(RB)().go()), layer)
  return both
}

// 3. (Incomplete, decision 198.) `FnAvailableOf` distributes over a union
//    signature, so `Fn.implement` of a function typed `Fn<A | B>` (an upcast,
//    no cast) provides evidence for both A and B, though it implements only the
//    one function it was given (its runtime name). Before decision 198 it gave
//    `FnAvailable<"ua17" | "ub17", A | B>`, which discharged neither.
type SA = Fn.SignatureOf<typeof UA>
type SB = Fn.SignatureOf<typeof UB>
export const implementUnionSignature = () => {
  const F: Fn.Fn<SA | SB> = UA
  const layer = Fn.implement(F)(() => Effect.succeed(1))
  // @ts-expect-error the Layer implements ua17 only
  const b: Effect.Effect<unknown> = Effect.provide(Fn.client(UB), layer)
  return b
}

// 4. (Over-tight, decision 193: a loop harness keys its slots by place.)
//    Method tools are still keyed by name (`tool:${T["name"]}` in
//    `NativeSlots`), so a helper that names a method tool with its own generic
//    name, even a pattern and even for a concrete actor, cannot host the
//    harness: its requirements (`ChildDefs` over a generic key) do not reduce.
const model = Model.scripted(() => ({ text: "done" }))
const Fixed = Actor.define("fixed17", { methods: { go: { result: Schema.Number } } })
const fixed = Actor.implement(Fixed)({ methods: { go: ({ succeed }) => [succeed(1)] } })
export const hostHarnessWithNamedTool = <const N extends `svc.${string}`>(name: N) => {
  const h = Harness.loop({ tools: [Actor.tool(Fixed.methods.go, { to: Actor.idFor(Fixed)(), name })], workspaceTools: false })
  // rejects a correct program: the harness needs only the model
  const env: Layer.Layer<never, never, never> = ShemProvider.host(h, fixed).pipe(Layer.provide(model), Layer.provide(ShemProvider.memory))
  return env
}
