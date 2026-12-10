// Adversarial compile-time checks, pass 12: type-safety holes an adversarial
// read found (decision 194). Each line marked "rejects a correct program"
// once failed to compile; each expected error names a wrong program that
// once compiled.
// Type-only: every check is inside a function never called.
import { Effect, Layer, Schema, Exit } from "effect"
import type * as McpServer from "effect/ai/McpServer"
import { Actor, Fn, Harness, Mcp, Model, ShemProvider, Workspace, Call, Method } from "../src/shem/index.js"

const model = Model.scripted(() => ({ text: "done" }))
const Other = Fn.define("other12", { argument: { x: Schema.Number }, result: Schema.Number })
const other = Fn.implement(Other)(({ x }) => Effect.succeed(x))
const Shop = Actor.define("shop12", { methods: { buy: { argument: { item: Schema.String }, result: Schema.Number } } })

// 1. (Incomplete, decision 193.) The overlap tests decide a generic name only
//    when its constraint is a pattern disjoint from the other name
//    (`price.${string}`). Every regression so far uses such a pattern; with
//    the plainest constraint, `N extends string`, `IsFunctionRequirement` cannot
//    tell `[N & ("create:…" | "shem.…")] extends [never]`, so the requirement stays
//    a deferred conditional that no `Fn.implement(F)` discharges.
//    (a) A helper that defines a function, calls it from an actor and
//        implements it cannot host the actor.
export const hostCallerOfStringName = <const N extends string>(name: N) => {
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
//    (b) The same for a loop harness whose tool the helper defines.
export const runHarnessWithStringName = <const N extends string>(name: N) => {
  const F = Fn.define(name, { argument: { x: Schema.Number }, result: Schema.Number })
  // rejects a correct program: the harness, its tool implemented, the model, the memory provider
  const layer: Layer.Layer<any, never, never> = ShemProvider.host(Harness.loop({ tools: [F], workspaceTools: false })).pipe(Layer.provide(Fn.implement(F)(({ x }) => Effect.succeed(x))), Layer.provide(model), Layer.provide(ShemProvider.memory))
  return layer
}
//    (c) Its owner test, `[O & ""] extends [never]`, cannot tell an actor
//        named `N extends string` from a function: a request by id to a
//        method of the helper's actor becomes a requirement `Fn.Available<"get", …>`
//        that no Layer provides (calls to actors by id are not requirements).
export const hostCallerOfStringActor = <const N extends string>(name: N) => {
  const Svc = Actor.define(name, { methods: { get: { result: Schema.Number } } })
  const Caller = Actor.define("caller12", { methods: { run: { argument: { id: Actor.idSchema(Svc) }, result: Schema.Number } } })
  const caller = Actor.implement(Caller)({
    methods: {
      run: Method.implement(Caller.methods.run)({
        calls: { get: Call.one(Svc.methods.get) },
        on: {
          start: ({ argument: state, request }) => [request.get(undefined, state.id)],
          response: { get: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] }
        }
      })
    }
  })
  // rejects a correct program: an actor calling another by id, hosted with the memory provider
  const layer: Layer.Layer<any, never, never> = ShemProvider.host(caller).pipe(Layer.provide(ShemProvider.memory))
  return layer
}

// 2. (Incomplete, decision 193.) `Clash<X, E>` treats a name not known as one
//    literal as no clash (it is checked when built), but tests overlap first:
//    for `N extends string`, `[N & "workspace"] extends [never]` and
//    `OneLiteral<N>` both defer, so `HostedTwice` and `NamedTwice` never
//    reduce, and the requirement reads `{ "...used twice": unknown }`.
//    (Decision 194: a known limit, documented in the guide. TypeScript cannot
//    tell whether a name constrained only as `string` is "workspace", so a
//    helper constrains its names to a pattern of its own, and the checks
//    reduce; with any `string` the duplicate requirement stays unresolved.)
export const runStringNamedWithWorkspace = <const N extends `reviewer.${string}`>(name: N) => {
  // a named harness (its name a pattern of its own) and the workspace, the model, the memory provider
  const layer: Layer.Layer<any, never, never> = ShemProvider.host(Harness.loop({ as: Harness.named(name) }), Workspace.files).pipe(Layer.provide(model), Layer.provide(ShemProvider.memory))
  return layer
}
export const mcpServeStringNamedAndOther = <const N extends `tool.${string}`>(name: N) => {
  const F = Fn.define(name, { argument: { x: Schema.Number }, result: Schema.Number })
  // two functions hosted, both implemented (the helper's name a pattern of its own)
  const layer: Layer.Layer<never, never, McpServer.McpServer> = Mcp.serve(F, Other).pipe(Layer.provide(Fn.implement(F)(({ x }) => Effect.succeed(x))), Layer.provide(other))
  return layer
}

// 3. (Regression, decision 193.) A loop harness keys its function slots by
//    place, `keyof Ts & `${number}``, which is never for an array type: tools
//    given as an array (or a spread into the list) add no function slots, so
//    the harness needs none of them. Before, slots were keyed from
//    `Ts[number]`, which an array has. The guide's own `Mcp.tools` example,
//    `Harness.loop({ tools: mcp.definitions })`, now runs without
//    `mcp.layer`.
const Price12 = Fn.define("price12", { argument: { item: Schema.String }, result: Schema.Number })
const priceTools: ReadonlyArray<typeof Price12> = [Price12]
export const hostHarnessWithArrayTools = () => {
  // @ts-expect-error the harness's tool price12 is not implemented
  const layer: Layer.Layer<any, never, never> = ShemProvider.host(Harness.loop({ tools: priceTools, workspaceTools: false })).pipe(Layer.provide(model), Layer.provide(ShemProvider.memory))
  return layer
}
export const hostHarnessWithSpreadTools = () => {
  // @ts-expect-error the harness's tool price12 is not implemented
  const layer: Layer.Layer<any, never, never> = ShemProvider.host(Harness.loop({ tools: [...priceTools, Other], workspaceTools: false })).pipe(Layer.provide(model), Layer.provide(other), Layer.provide(ShemProvider.memory))
  return layer
}
export const hostHarnessWithMcpTools = (mcp: Mcp.Tools) => {
  // @ts-expect-error the MCP tools' Layer is not provided
  const layer: Layer.Layer<any, never, never> = ShemProvider.host(Harness.loop({ tools: mcp.definitions })).pipe(Layer.provide(model), Layer.provide(ShemProvider.memory))
  return layer
}

// 4. `request(id)` with an id that carries no definition offers the methods
//    of the children awaiting that actor type (`RefFromSlots<S, N>`, testing
//    `owner extends N`). For an id of either of two types
//    (`Actor.Id<"a12"> | Actor.Id<"b12">`, so N is `"a12" | "b12"`), a child
//    awaiting only `a12.get` makes `request(id).get()` an output (`Routed`);
//    when the id is a `b12`, no child awaits `b12.get` (the runtime routes by
//    the id's actor and name), and what the handler returns is `{ trigger }`,
//    not an output: the request is not made.
const A12 = Actor.define("a12", { methods: { get: { result: Schema.Number } } })
const Runner = Actor.define("runner12", { methods: { run: { result: Schema.Number } } })
export const clientOfEitherId = (id: Actor.Id<"a12"> | Actor.Id<"b12">) => Actor.implement(Runner)({
  methods: {
    run: Method.implement(Runner.methods.run)({
      calls: { get: Call.one(A12.methods.get) },
      on: {
        // @ts-expect-error no child awaits b12.get: only `.trigger()` is allowed
        start: ({ request }) => [request.get(undefined, id)],
        response: { get: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] }
      }
    })
  }
})
