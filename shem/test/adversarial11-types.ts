// Adversarial compile-time checks, pass 11: type-safety holes an adversarial
// read found (decision 193). Each line marked "rejects a correct program"
// once failed to compile; each expected error names a wrong program that
// once compiled.
// Type-only: every check is inside a function never called.
import { Effect, Layer, Schema, Exit } from "effect"
import type * as McpServer from "effect/ai/McpServer"
import { Actor, Fn, Harness, Mcp, Model, ShemProvider, TestRuntime, Workspace, Call, Method } from "../src/shem/index.js"
import type { AnyActorImpl } from "../src/shem/Provider.js"

const model = Model.scripted(() => ({ text: "done" }))
const Other = Fn.define("other11", { argument: { x: Schema.Number }, result: Schema.Number })
const other = Fn.implement(Other)(({ x }) => Effect.succeed(x))

// 1. `FnAvailableOf<Sg>` (`Sg extends Signature ? FnAvailable<Sg["name"], Sg>`)
//    narrows Sg in its true branch to `Signature & Sig<N, …>` when the name is
//    generic, and `FnAvailable` holds its signature invariantly, so the
//    evidence `Fn.implement(F)` provides (`FnAvailable<N, Sig<N, …>>`) never
//    discharges the requirement. A generic helper that defines a function and
//    implements it (decision 189) cannot serve it over MCP, build a toolkit's
//    handlers, or host an actor that calls it. (`FunctionRequirements` and
//    `CreationRequirements` defer on the generic name too.)
export const mcpOfDefined = <const N extends `tool.${string}`>(name: N) => {
  const F = Fn.define(name, { argument: { x: Schema.Number }, result: Schema.Number })
  // rejects a correct program: the function hosted, implemented
  const layer: Layer.Layer<never, never, McpServer.McpServer> = Mcp.serve(F).pipe(Layer.provide(Fn.implement(F)(({ x }) => Effect.succeed(x))))
  return layer
}
export const toolkitHandlersOfDefined = <const N extends `tool.${string}`>(name: N) => {
  const F = Fn.define(name, { argument: { x: Schema.Number }, result: Schema.Number })
  // rejects a correct program: the toolkit's handlers, the function implemented
  const handlers: Layer.Layer<any, never, ShemProvider.ShemProvider> = Fn.toolkit(F).handlers.pipe(Layer.provide(Fn.implement(F)(({ x }) => Effect.succeed(x))))
  return handlers
}
const Shop = Actor.define("shop11", { methods: { buy: { argument: { item: Schema.String }, result: Schema.Number } } })
export const hostCallerOfDefined = <const N extends `price.${string}`>(name: N) => {
  const Price = Fn.define(name, { argument: { item: Schema.String }, result: Schema.Number })
  const shop = Actor.implement(Shop)({
    methods: {
      buy: Method.implement(Shop.methods.buy)({
        calls: { price: Call.one(Price) },
        on: {
          start: ({ argument: state, request }) => [request.price({ item: state.item })],
          response: { price: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] }
        }
      })
    }
  })
  // rejects a correct program: the actor hosted, the function it calls implemented
  const layer: Layer.Layer<any, never, never> = ShemProvider.host(shop).pipe(Layer.provide(Fn.implement(Price)(() => Effect.succeed(1))), Layer.provide(ShemProvider.memory))
  return layer
}

// 2. (Incomplete, decisions 191-192.) `HostedTwice<Is>` is in `host`'s
//    requirements so a generic helper can host, but beside any other
//    implementation it still defers on the generic name (`NameIfOne<H>`, then
//    `"workspace" extends Seen`), so the requirement never reduces to never:
//    adversarial9-types.ts 2 only checks that the call compiles. A named
//    harness beside its workspace (the guide's pairing) cannot be run.
export const runNamedWithWorkspace = <const N extends `reviewer.${string}`>(name: N) => {
  // rejects a correct program: a named harness and the workspace, the model, the memory provider
  const layer: Layer.Layer<any, never, never> = ShemProvider.host(Harness.loop({ as: Harness.named(name) }), Workspace.files).pipe(Layer.provide(model), Layer.provide(ShemProvider.memory))
  return layer
}

// 3. (Incomplete, decision 192.) `NamedTwice<Ts>` likewise defers once a list
//    holds a generic-named tool and any other: `Mcp.serve`, `Fn.toolkit` and
//    `Harness.loop` accept the list (adversarial10-types.ts 4), but the
//    requirement they add never reduces, so the Layer cannot be completed.
//    (`DuplicateName`'s `Seen` starts as `LiteralName<H>` of the generic first
//    tool, and every later `ToolName<H> extends Seen` defers on it;
//    `Actor.tool`'s `NameOr<N, …>` also defers a generic name given as a
//    string.)
const Approver = Actor.define("approver11", { methods: { approve: { argument: { why: Schema.String }, result: Schema.Boolean } } })
const approver = Actor.implement(Approver)({ methods: { approve: ({ succeed }) => [succeed(true)] } })
export const toolkitTwoCompleted = <const N extends `tool.${string}`>(name: N, id: Actor.Id<"approver11", typeof Approver>) => {
  // rejects a correct program: a bound method tool named by the helper and a function, the actor hosted, the function implemented
  const handlers: Layer.Layer<any, never, never> = Fn.toolkit(Actor.tool(Approver.methods.approve, { name, to: id }), Other).handlers.pipe(Layer.provide(other), Layer.provideMerge(ShemProvider.host(approver)), Layer.provide(ShemProvider.memory))
  return handlers
}

// 4. (Incomplete, decision 192.) `register`'s result `ItsOwn<I, this>` is a
//    conditional deferred in a generic helper, and a deferred conditional has
//    no `register` (or any member): a generic helper registers once, and can
//    neither chain nor register a loop harness for a definition it is given.
export const registerTwice = <I extends AnyActorImpl, J extends AnyActorImpl>(i: I, j: J) =>
  // rejects a correct program: two implementations, chained as TestRuntime's API is
  new TestRuntime().register(i).register(j)
export const registerHarnessOf = <D extends Harness.HarnessDefinition<any>>(d: D) => {
  // rejects a correct program: a loop harness implementing D, registered
  const rt: TestRuntime = new TestRuntime().register(Harness.loop({ as: d }))
  return rt
}

// 5. A loop harness keys its function tools' slots by name
//    (`fn:${SignatureOf<F>["name"]}`, Harness.ts LoopSlots); with a generic
//    name the mapped type's keys are generic, `ChildDefs` defers, and the
//    harness's requirements never reduce: a generic helper cannot run a harness with
//    a tool it defines, though `Fn.toolkit` and `Mcp.serve` accept that tool.
export const runHarnessWithDefined = <const N extends `tool.${string}`>(name: N) => {
  const F = Fn.define(name, { argument: { x: Schema.Number }, result: Schema.Number })
  // rejects a correct program: the harness, its tool implemented, the model, the memory provider
  const layer: Layer.Layer<any, never, never> = ShemProvider.host(Harness.loop({ tools: [F], workspaceTools: false })).pipe(Layer.provide(Fn.implement(F)(({ x }) => Effect.succeed(x))), Layer.provide(other), Layer.provide(model), Layer.provide(ShemProvider.memory))
  return layer
}

// 6. `FunctionRequirements` tells a function request from a method request by
//    `Sg["owner"] extends ""`, deferred when the owner is a generic actor name:
//    a loop harness with a method tool bound to an actor of a generic-named
//    definition needs `Fn.Available<"steer", …>`, as if the method were a
//    function, which no Layer provides. (`Fn.toolkit` of the same tool works.)
export const runHarnessWithNamedTool = <const N extends `reviewer.${string}`>(name: N, id: Actor.Id<N, ReturnType<typeof Harness.named<N>>>) => {
  const D = Harness.named(name)
  // rejects a correct program: a harness steering another (named) harness, both hosted
  const layer: Layer.Layer<any, never, never> = ShemProvider.host(Harness.loop({ tools: [Actor.tool(D.methods.steer, { to: id })] }), Harness.loop({ as: D })).pipe(Layer.provide(model), Layer.provide(ShemProvider.memory))
  return layer
}

// 7. `request(F)(…)` in a handler is routed through `Route<S, Sg>`, whose
//    `SlotsNamed` (`Q["name"] extends N`) and `SlotFor` (`Sg extends Signature
//    ? Same<Sg, Q>`, narrowed to `Signature & Sig<N, …>`) defer on a generic
//    name: the guide's way to call a declared function is refused in a generic
//    helper (only `call(child, …)` compiles).
export const clientOfDefined = <const N extends `price.${string}`>(name: N) => {
  const Price = Fn.define(name, { argument: { item: Schema.String }, result: Schema.Number })
  return Actor.implement(Shop)({
    methods: {
      buy: Method.implement(Shop.methods.buy)({
        calls: { price: Call.one(Price) },
        on: {
          // rejects a correct program: a request to the function the child declares
          start: ({ argument: state, request }) => [request.price({ item: state.item })],
          response: { price: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] }
        }
      })
    }
  })
}
