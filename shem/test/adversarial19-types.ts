// Adversarial compile-time checks, pass 19: type-safety holes an adversarial
// read found (decision 201). Each `@ts-expect-error` names a wrong program
// that once compiled.
// Type-only: every check is inside a function never called.
import { Effect, Layer, Schema } from "effect"
import { Actor, Child, Fn, Harness, ShemProvider } from "../src/shem/index.js"

// 1. Provided evidence is read from every element a list may hold, not from the
//    elements it surely holds: `ProvidedImpls` and `ProvidedActors`/`ProvidedFns`
//    map over a union of tuples (`withA ? [a] : []`) member by member and over an
//    array (`ReadonlyArray<I>`, possibly empty) by its element type, so `host` and
//    `remote` provide evidence for what may not be there, and `host` drops the
//    creation need such an element would meet. (Decision 200: provided evidence
//    does not split over unions.)
const A = Actor.define("a19", { methods: { go: { result: Schema.Number } } })
const B = Actor.define("b19", { methods: { go: { result: Schema.Number } } })
const F = Fn.define("f19", { result: Schema.Number })
const a = Actor.implement(A)({ methods: { go: ({ succeed }) => [succeed(1)] } })
const b = Actor.implement(B)({ children: { c: Child.many(Actor.create(A)) }, methods: { go: ({ call, succeed }) => [call("c"), succeed(1)] } })
export const hostMaybeNeeds = (withA: boolean) => {
  // @ts-expect-error b creates a19, which may not be hosted
  const env: Layer.Layer<never, never, never> = ShemProvider.host(b, ...(withA ? [a] : [])).pipe(Layer.provide(ShemProvider.memory))
  return env
}
export const hostMaybeClient = (withA: boolean) => {
  const program = Effect.flatMap(Actor.client(A)(), (c) => c.go())
  // @ts-expect-error a19 may not be hosted
  const run: Effect.Effect<number> = program.pipe(Effect.provide(ShemProvider.host(...(withA ? [a] : [])).pipe(Layer.provideMerge(ShemProvider.memory))))
  return run
}
export const hostArray = (impls: ReadonlyArray<typeof a>) => {
  // @ts-expect-error the array may be empty: no a19 is surely hosted
  const l: Layer.Layer<Actor.AvailableOf<typeof A>, never, ShemProvider.ShemProvider> = ShemProvider.host(...impls)
  return l
}
export const remoteMaybe = (withA: boolean) => {
  // @ts-expect-error a19 may not be resolved
  const l: Layer.Layer<Actor.AvailableOf<typeof A>, ShemProvider.Unavailable, ShemProvider.ShemProvider> = ShemProvider.remote({ actors: withA ? [A] : [] })
  return l
}
export const remoteFunctionsArray = (fs: ReadonlyArray<typeof F>) => {
  // @ts-expect-error the array may be empty: f19 is not surely resolved
  const l: Layer.Layer<Fn.AvailableOf<Fn.SignatureOf<typeof F>>, ShemProvider.Unavailable, ShemProvider.ShemProvider> = ShemProvider.remote({ functions: fs })
  return l
}
// (control, not a hole: b alone is refused)
export const hostNeedsControl = () => {
  // @ts-expect-error b creates a19, which is not hosted
  const env: Layer.Layer<never, never, never> = ShemProvider.host(b).pipe(Layer.provide(ShemProvider.memory))
  return env
}

// 2. A linked child the children may hold needs no `startWith`, and the engine
//    then calls `d.startWith![name]!` on an undefined `startWith` when the actor
//    starts. (a) An optional slot (`{ ...(cond ? { g: Child.linked(G) } : {}) }`):
//    `LinkedChildren` tests `S[K] extends One<any, true>`, which `One | undefined`
//    fails. (b) A ternary of records whose keys differ (`cond ? { g: … } : {}`)
//    infers no `S`, which falls back to its constraint `Slots`; `string extends
//    keyof S` then reads it as "no children", so the linked child's request is no
//    need either. Since decision 313 such children, keyed by `string`, are refused
//    where they are given.
const G = Fn.define("g19", { argument: { n: Schema.Number }, result: Schema.Number })
const C = Actor.define("c19", { methods: { go: { result: Schema.Number } } })
export const optionalLinked = (withG: boolean) => {
  // @ts-expect-error a linked child that may be there needs a startWith
  return Actor.implement(C)({ children: { ...(withG ? { g: Child.linked(G) } : {}) }, methods: { go: ({ succeed }) => [succeed(1)] } })
}
export const ternaryLinked = (withG: boolean) =>
  // @ts-expect-error children: the key `string` is not a string literal (decision 313)
  Actor.implement(C)({ children: withG ? { g: Child.linked(G) } : {}, methods: { go: ({ succeed }) => [succeed(1)] } })

// 3. `Fn.toolkit`'s toolkit has a tool for every member of a union-typed tool
//    (`ToolsOf` keys each `ToolName<T>`), though the toolkit holds the one it was
//    given: `tools.q19` is typed a Tool, and is undefined when `which` holds.
//    (The handlers' Layer likewise provides a handler for each member.)
const P = Fn.define("p19", { result: Schema.Number })
const Q = Fn.define("q19", { result: Schema.String })
export const unionToolkit = (which: boolean) => {
  const { toolkit } = Fn.toolkit(which ? P : Q)
  // @ts-expect-error the toolkit may hold no tool q19
  const name: string = toolkit.tools.q19.name
  return name
}

// 4. `Harness.named("")` gives an actor definition named "" (refused only when it
//    runs), though `Actor.define("")` gives none: `named` is generic in its name,
//    so it always resolves `define`'s general overload.
export const namedEmpty = () => {
  // @ts-expect-error an actor's name may not be "" (a function's owner)
  const H: Actor.Definition<string, any, any> = Harness.named("")
  return H
}
// (control, not a hole: Actor.define("") gives no definition)
export const defineEmpty = () => {
  // @ts-expect-error an actor's name may not be ""
  const D: Actor.Definition<string, any, any> = Actor.define("", { methods: {} })
  return D
}
