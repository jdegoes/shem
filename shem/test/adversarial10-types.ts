// Adversarial compile-time checks, pass 10: type-safety holes an adversarial
// read found (decision 192). Each line marked "rejects a correct program"
// once failed to compile; each expected error names a wrong program that
// once compiled.
// Type-only: every check is inside a function never called.
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, Harness, Mcp, Model, ShemProvider, TestRuntime } from "../src/shem/index.js"
import type { AnyActorImpl } from "../src/shem/Provider.js"

// 1. (Over-tight, decision 191.) `TestRuntime.register` checks `ItsOwn<I>` in
//    its argument (`impl: I & ItsOwn<I>`), a conditional type deferred while
//    I is a type parameter: a generic helper cannot register the
//    implementation it is given, though `host` now hosts it
//    (adversarial9-types.ts, `hostGiven`).
export const registerGiven = <I extends AnyActorImpl>(impl: I) =>
  // rejects a correct program: registering the one implementation given
  new TestRuntime().register(impl)

// 2. (Over-tight, decision 191.) `HostedTwice<Is>` in `host`'s requirements
//    is deferred while the one implementation's name is generic, so a
//    generic helper hosting a single named harness (decision 189's case) can
//    no longer discharge its requirements: one implementation is never
//    hosted twice, but the requirement never reduces to never.
const model = Model.scripted(() => ({ text: "done" }))
export const runNamedHarness = <const N extends `reviewer.${string}`>(name: N) =>
  // rejects a correct program: one named harness, its model, the memory provider
  Effect.runPromise(Effect.provide(Effect.void, ShemProvider.host(Harness.native({ as: Harness.named(name) })).pipe(Layer.provide(model), Layer.provide(ShemProvider.memory))))

// 3. `Fn.toolkit` checks each tool with `BoundOnly<Unary<T>>` in its
//    arguments; `Unary`'s `OneValue` reads `string extends Sg["name"]`,
//    deferred on a generic name, and `BoundOnly`'s `infer` keeps the
//    deferred type from accepting the function. A generic helper cannot make
//    a toolkit of the (unary) function it defines (`Mcp.serve` and
//    `Harness.native`, which check `Unary` alone, accept it).
export const toolkitOfDefined = <const N extends `tool.${string}`>(name: N) =>
  // rejects a correct program: a toolkit of one unary function
  Fn.toolkit(Fn.define(name, { argument: { x: Schema.Number }, result: Schema.Number }))

// 4. `UniqueTools<Ts>` sits in the arguments of `Fn.toolkit`, `Mcp.serve` and
//    `Harness.native({ tools })`. Its `DuplicateName` skips names not known
//    as one literal, but a generic name is neither known nor not known: the
//    check is deferred and the list refused as soon as it holds any other
//    tool.
const Other = Fn.define("other10", { argument: { x: Schema.Number }, result: Schema.Number })
const Approver = Actor.define("approver10", { methods: { approve: { argument: { why: Schema.String }, result: Schema.Boolean } } })
export const mcpServeTwo = <const N extends `tool.${string}`>(name: N) =>
  // rejects a correct program: a function of a helper's name, and another
  Mcp.serve(Fn.define(name, { argument: { x: Schema.Number }, result: Schema.Number }), Other)
export const nativeTwo = <const N extends `tool.${string}`>(name: N) =>
  // rejects a correct program: a method tool named by the helper, and a function
  Harness.native({ tools: [Actor.tool(Approver.methods.approve, { name }), Other] })
export const toolkitTwo = <const N extends `tool.${string}`>(name: N, id: Actor.Id<"approver10", typeof Approver>) =>
  // rejects a correct program: a bound method tool named by the helper, and a function
  Fn.toolkit(Actor.tool(Approver.methods.approve, { name, to: id }), Other)

// 5. (Incomplete, decision 191.) Decision 190 refused a bound method tool
//    whose id names a definition without the tool's method in
//    `Actor.tool`'s arguments; decision 191 moved the check to `Fn.toolkit`'s
//    requirements only. A native harness takes the same tool unchecked: an
//    id typed by Clock2 bound to Clock's wait (no argument, answering a
//    string) is hosted beside clock2 (whose wait takes `{ n }` and answers a
//    number), and the harness's call reaches an actor whose method is not
//    the tool's. (Cloudflare's `serve` catches it, by `ActorTypesCalled`.)
const Clock = Actor.define("clock10", { methods: { wait: { result: Schema.String } } })
const Clock2 = Actor.define("clock10", { methods: { wait: { argument: { n: Schema.Number }, result: Schema.Number } } })
const clock2 = Actor.implement(Clock2)({ methods: { wait: ({ succeed, argument }) => [succeed(argument.n)] } })
export const nativeToolOfAnotherDefinition = (clock: Actor.Id<"clock10", typeof Clock2>) => {
  // @ts-expect-error the id names Clock2, whose wait is not the tool's (Clock's)
  const layer: Layer.Layer<Actor.Available<"harness", typeof Harness.Harness> | Actor.Available<"clock10", typeof Clock2>, never, never> = ShemProvider.host(Harness.native({ tools: [Actor.tool(Clock.methods.wait, { to: clock })], workspaceTools: false }), clock2).pipe(Layer.provide(model), Layer.provide(ShemProvider.memory))
  return layer
}
