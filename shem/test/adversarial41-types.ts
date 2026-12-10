// Adversarial compile-time checks, pass 41: type-safety holes an adversarial read found.
// Type-only: every check is inside a function never called.
import { Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, Call, Method } from "../src/shem/index.js"

const Price41 = Fn.define("price41", { argument: Schema.Number, result: Schema.String })
const Host41 = Actor.define("host41", { methods: { go: {}, wait: { argument: Schema.Number, result: Schema.String } } })
/** A Layer hosting Host41 that needs only the provider: what a host of an actor calling price41 must not be. */
type HostedAlone41 = Layer.Layer<Actor.AvailableOf<typeof Host41>, never, ShemProvider.ShemProvider>
/** `wait` handled by an invocation child that calls price41. */
const waitByPrice41 = Method.implement(Host41.methods.wait)({ calls: { p: Call.many(Price41) }, on: { start: ({ argument: state, request }) => [request.p(state)] } })
/** An implementation whose method's invocation child calls price41. */
const byMethod41 = Actor.implement(Host41)({ methods: { go: () => [], wait: waitByPrice41 } })
/** An implementation whose own child calls price41 (no invocation children at all). */
const byChild41 = Actor.implement(Host41)({
  calls: { p: Call.many(Price41) },
  methods: { go: ({ request }) => [request.p(1)], wait: ({ succeed }) => [succeed("x")] }
})

// 1. `Actor.AnyImplementation<D>` as an annotation or a non-generic parameter erases every request: `AllRequests`
//    reads `children` and `_methods` from the implementation's type, and `AnyImplementation` has neither, so
//    `host` of it requires only the provider. Pass 40 refuses this erasure for an `Actor.Implementation<D, ST, S>`
//    annotation; `AnyImplementation` reopens it, for the actor's own children too (which that annotation kept).
export const annotated = () => {
  const i: Actor.AnyImplementation<typeof Host41> = byMethod41
  // @ts-expect-error the actor calls price41, which this Layer does not require
  const layer: HostedAlone41 = ShemProvider.host(i)
  return layer
}
export const annotatedChildren = () => {
  const i: Actor.AnyImplementation<typeof Host41> = byChild41
  // @ts-expect-error the actor's own child calls price41, which this Layer does not require
  const layer: HostedAlone41 = ShemProvider.host(i)
  return layer
}
/** A non-generic helper taking any implementation of Host41, as decision 222 suggests ("as a bound, or parameter type"). */
const hostParam41 = (impl: Actor.AnyImplementation<typeof Host41>) => ShemProvider.host(impl)
export const parameter = () => {
  // @ts-expect-error the actor calls price41, which this Layer does not require
  const layer: HostedAlone41 = hostParam41(byMethod41)
  return layer
}
/** Generic over the definition, not the implementation: the same erasure. */
const hostOfDef41 = <D extends Actor.Definition<string, any, any>>(impl: Actor.AnyImplementation<D>) => ShemProvider.host(impl)
export const genericDefinition = () => {
  // @ts-expect-error the actor's own child calls price41, which this Layer does not require
  const layer: HostedAlone41 = hostOfDef41(byChild41)
  return layer
}

// 2. Two definitions of one name that differ only in whether a method declares an `error`, `yields` or
//    `receives` are assignable to each other (both ways). `ActorDefinitionBase<N, C, M>` keeps the spec `M` as its
//    type argument and reaches the signatures' parts only through `MethodsOf<N, M>` (`Part<…>` conditionals),
//    so TypeScript's variance shortcut on `M` relates them (pass 5 fixed this for evidence, through `Meaning`,
//    and `SigOf` for functions; the definitions themselves still relate). So pass 40's
//    `Actor.AnyImplementation<D>` takes an implementation of the other definition, and `host` of it provides
//    evidence for a definition it does not implement; and a definition passes for the other wherever one is
//    expected.
//    (Decision 223: a known limit, documented. Definitions of one name whose specs differ only where a part is
//    left out are related by TypeScript's variance shortcut on the spec; an invariant marker over the resolved
//    signatures was tried and refused the any-typed definitions every API takes. Such a mix-up is refused at
//    runtime: `host` and a started actor compare the definition's fingerprint. The lines compile, wrongly,
//    kept as the record.)
const Quiet41 = Actor.define("same41", { methods: { wait: { argument: Schema.Number, result: Schema.String } } })
const Failing41 = Actor.define("same41", { methods: { wait: { argument: Schema.Number, result: Schema.String, error: Schema.String } } })
const Feeding41 = Actor.define("same41", { methods: { wait: { argument: Schema.Number, result: Schema.String, receives: Schema.Number } } })
const quiet41 = Actor.implement(Quiet41)({ methods: { wait: ({ succeed }) => [succeed("x")] } })
export const otherDefinitionsImplementation = () => {
  // (the limit: compiles; refused at runtime by fingerprint)
  const i: Actor.AnyImplementation<typeof Feeding41> = quiet41
  return i
}
export const otherDefinitionsImplementationFails = () => {
  // (the limit: compiles; refused at runtime by fingerprint)
  const i: Actor.AnyImplementation<typeof Failing41> = quiet41
  return i
}
export const definitionForAnother = () => {
  // (implemented as Failing41, a handler's `fail("boom")` would carry Quiet41's error Schema, Schema.Never)
  // (the limit: compiles; refused at runtime by fingerprint)
  const d: typeof Failing41 = Quiet41
  return d
}
export const definitionForAnotherReversed = () => {
  // (the limit: compiles; refused at runtime by fingerprint)
  const d: typeof Quiet41 = Feeding41
  return d
}
/** A helper implementing Failing41 from the definition it is given. */
const implementFailing41 = (d: typeof Failing41) => Actor.implement(d)({ methods: { wait: ({ fail }) => [fail("boom")] } })
export const helperTakesAnother = () => {
  // (the limit: compiles; refused at runtime by fingerprint)
  return implementFailing41(Quiet41)
}
