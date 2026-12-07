// Adversarial compile-time checks, pass 9: type-safety holes an adversarial
// read found (decision 191). Each plain line below once errored, a correct
// program the types rejected; each expected error names a wrong program
// that once compiled.
// Type-only: every check is inside a function never called.
import { Schema } from "effect"
import { Actor, Harness, ShemProvider, TestRuntime, Workspace } from "../src/shem/index.js"
import type { AnyActorImpl } from "../src/shem/Provider.js"

// 1. (Over-tight, from decision 190.) `host`'s `NotOneImpl` check is a
//    conditional type over each implementation's type, deferred while that
//    type mentions a type parameter, so a generic helper can no longer host
//    a native harness for any harness definition, nor host an
//    implementation it is given. Both compiled before decision 190.
export const hostHarnessOf = <D extends Harness.HarnessDefinition<any>>(d: D) =>
  // rejects a correct program: hosting a native harness implementing D
  ShemProvider.host(Harness.native({ as: d }))
export const hostGiven = <I extends AnyActorImpl>(impl: I) =>
  // rejects a correct program: hosting the one implementation given
  ShemProvider.host(impl)

// 2. (Incomplete, decision 189.) Decision 189 lets a generic helper host a
//    native harness under a name it is given (adversarial7-types.ts, 6),
//    but only alone: beside any other implementation (the workspace it
//    works in, as the guide hosts them) `TwiceNamed` is deferred on the
//    generic name, and the call is refused.
export const hostNamedWithWorkspace = <const N extends `reviewer.${string}`>(name: N) =>
  // rejects a correct program: a named harness and the workspace, side by side
  ShemProvider.host(Harness.native({ as: Harness.named(name) }), Workspace.files)

// 3. (Over-tight, from decision 190.) `Actor.tool(method, { to })` checks
//    the id with `HasMethod<D, Sg>`, a conditional type deferred while D is
//    a type parameter, so a generic helper cannot bind a definition's own
//    method to an id of that very definition. It compiled before.
export const steerTool = <D extends Harness.HarnessDefinition<any>>(d: D, id: Actor.Id<D["name"], D>) =>
  // rejects a correct program: D's steer, bound to an actor of D
  Actor.tool(d.methods.steer, { to: id })

// 4. `TestRuntime.register` takes `{ definition }`, the shape decision 190
//    stopped `host` taking: an object naming a definition (no handlers, no
//    children: the engine reads `children` when the actor starts), or one
//    implementation relabelled with another's definition (a's `get`,
//    answering a number, registered as b9's, whose `get` answers a string).
const A = Actor.define("a9", { methods: { get: { result: Schema.Number } } })
const B = Actor.define("b9", { methods: { get: { result: Schema.String } } })
const a = Actor.implement(A)({ methods: { get: ({ succeed }) => [succeed(1)] } })
export const registerNonImplementation = () => {
  // @ts-expect-error an object naming a definition is not an implementation of it
  new TestRuntime().register({ definition: A })
}
export const registerRelabelled = () => {
  // (decision 193: refused when registered, as host refuses it; since the type-grammar suite also in the types, as
  // a spread drops the implementation's brand, `Implemented`, a class's private member)
  // @ts-expect-error a spread copy, relabelled, is not what Actor.implement made
  const rt: TestRuntime = new TestRuntime().register({ ...a, definition: B })
  return rt
}

// 5. `TestRuntime.provide` takes any `Definition<Sg>`, an actor's method
//    included (decision 185 refuses a method where a function is expected
//    in `Fn.implement`, `Fn.client`, `Http.handler`): the stub is filed
//    under the method's bare name, and no request ever reaches it.
export const provideMethod = () => {
  // @ts-expect-error an actor's method is not a function to provide
  new TestRuntime().provide(A.methods.get, () => ({ ok: true, result: 1 }))
}
