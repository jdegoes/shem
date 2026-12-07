// Adversarial compile-time checks, pass 8: type-safety holes an adversarial
// read found (decision 190). Each expected error below names a wrong program
// that once compiled. Type-only: every check is inside a function never
// called.
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider } from "../src/shem/index.js"

// 1. `host` reads each implementation's definition distributively
//    (`DefinitionOfImpl`), so an implementation typed as a union, here one
//    of two chosen at runtime, provides `Actor.Available` for both
//    definitions though only one is hosted. With `flag` true, B's client
//    finds no evidence for b8 (a missing-service defect).
const A = Actor.define("a8", { methods: { get: { result: Schema.Number } } })
const B = Actor.define("b8", { methods: { get: { result: Schema.String } } })
const a = Actor.implement(A)({ methods: { get: ({ succeed }) => [succeed(1)] } })
const b = Actor.implement(B)({ methods: { get: ({ succeed }) => [succeed("x")] } })
export const hostEither = (flag: boolean) => {
  // @ts-expect-error one of a and b is hosted, not both: B is not certainly available
  const both: Effect.Effect<string, never, ShemProvider.ShemProvider> = Effect.provide(Effect.flatMap(Actor.client(B)(), (c) => c.get()), ShemProvider.host(flag ? a : b))
  return both
}

// 2. `AnyActorImpl` (decision 189) is `{ role: "actor"; definition }`, so any
//    object with those two fields is hosted as an implementation: it
//    provides A's evidence and needs nothing (`AllRequests` finds no
//    `children`). At runtime `requirements` reads its missing `children`.
export const hostNonImplementation = () => {
  // @ts-expect-error an object naming a definition is not an implementation of it
  const layer: Layer.Layer<Actor.Available<"a8", typeof A>, never, ShemProvider.ShemProvider> = ShemProvider.host({ role: "actor", definition: A })
  return layer
}

// 3. `Actor.tool(method, { to })` checks only that the id's actor name is the
//    method's owner; decision 189 takes the id's definition as the actor
//    type the toolkit needs. An id typed by Clock2 bound to Clock's wait
//    therefore makes the handlers need Clock2, which hosting clock2
//    satisfies, and the handlers die when built (Clock2's wait is not
//    Clock's).
const Clock = Actor.define("clock8", { methods: { wait: { result: Schema.String } } })
const Clock2 = Actor.define("clock8", { methods: { wait: { argument: { n: Schema.Number }, result: Schema.Number } } })
const clock2 = Actor.implement(Clock2)({ methods: { wait: ({ succeed, argument }) => [succeed(argument.n)] } })
export const toolOfAnotherDefinition = (clock: Actor.Id<"clock8", typeof Clock2>) => {
  // @ts-expect-error the id names Clock2, whose wait is not the tool's (Clock's)
  const layer: Layer.Layer<never, never, ShemProvider.ShemProvider> = Fn.toolkit(Actor.tool(Clock.methods.wait, { to: clock })).handlers.pipe(Layer.provide(ShemProvider.host(clock2)))
  return layer
}

// 4. Decision 189 moves the reserved-name check to an overload, which a
//    generic helper's name never matches: the helper's result is a function
//    for every name, so a reserved one (`shem.`) gives a function that
//    `remote` accepts. Decision 188's deferred check gave no function here.
const defineCounter = <const N extends string>(name: N) => Fn.define(name, { result: Schema.Number })
//    (Decision 190: not checked in the types, a helper's name being generic
//    there; `Fn.define` refuses a reserved name when it runs, as the guide
//    says. A helper wanting the check in its types constrains its name.)
export const reservedThroughHelper = () =>
  ShemProvider.remote({ functions: [defineCounter("shem.count8")] })

// 2b. (Found while fixing 2.) One implementation relabelled with another
//     definition is not an implementation of that definition.
export const hostRelabelled = () => {
  // @ts-expect-error a's behaviour under b's definition is no implementation of B
  const layer: Layer.Layer<Actor.Available<"b8", typeof B>, never, ShemProvider.ShemProvider> = ShemProvider.host({ ...a, definition: B })
  return layer
}
