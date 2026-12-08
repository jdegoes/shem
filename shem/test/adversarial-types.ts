// Adversarial compile-time checks: type-safety holes an adversarial read
// found (decision 183). Each expected error below names a wrong program
// that once compiled (were the hole back, tsc would report the directive
// unused); each line marked "rejects a correct program" once failed to
// compile. Type-only: every check is inside a function never called.
import { Effect, Layer, Schema } from "effect"
import { Actor, Child, Fn, Harness, Http, Invocation, Mcp, ShemProvider } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

const Price = Fn.define("price", { argument: { item: Schema.String }, result: Schema.Number })
const Ticks = Fn.define("ticks", { argument: Schema.Number, yields: Schema.Number })
const Clock = Actor.define("clock", { methods: { wait: { result: Schema.String } } })
const A = Actor.define("a", { methods: { m: { result: Schema.Number } } })
const B = Actor.define("b", { methods: { m: { result: Schema.Number } } })
const a = Actor.implement(A)({ methods: { m: ({ succeed }) => [succeed(1)] } })
const b = Actor.implement(B)({ methods: { m: ({ succeed }) => [succeed(1)] } })

// 1. Actor.Available is keyed by name only: hosting one definition is
//    evidence for any other definition with the same name.
export const sameName = () => {
  const A2 = Actor.define("a", { methods: { other: { argument: Schema.String, result: Schema.String } } })
  // @ts-expect-error evidence for actor "a" is not evidence for another definition named "a"
  const run: Effect.Effect<unknown> = Effect.provide(Actor.client(A2)().other("x"), ShemProvider.host(a).pipe(Layer.provideMerge(ShemProvider.memory)))
  return run
}

// 2. ActorAvailable<"a" | "b"> is one service, not two: providing the two
//    types one at a time never discharges it.
export const unionOfActors = () => {
  const served = Http.handler(A, B)
  // once rejected, a correct program: both actor types are hosted, one Layer after the other
  const stepwise: Effect.Effect<unknown, never, ShemProvider.ShemProvider> = Effect.provide(Effect.provide(served, ShemProvider.host(a)), ShemProvider.host(b))
  return stepwise
}
// ... and an actor that creates its own type and another cannot be hosted at all
const Tree = Actor.define("tree", { methods: { grow: {} } })
const tree = Actor.implement(Tree)({
  methods: {
    grow: Child.callee(Tree.methods.grow, {
      children: { self: Child.one(Actor.create(Tree)), leaf: Child.one(Actor.create(A)) },
      on: { start: ({ call }) => [call("self", undefined), call("leaf", undefined)], done: { self: () => [], leaf: ({ succeed }) => [succeed()] } }
    })
  }
})
export const selfCreating = () => {
  // once rejected, a correct program: tree is hosted here, and "a" is provided
  const hosted: Layer.Layer<never, never, ShemProvider.ShemProvider> = ShemProvider.host(tree).pipe(Layer.provide(ShemProvider.host(a)))
  return hosted
}

// 3. Requests by name through a method's definition name no actor.
const Waiter = Actor.define("waiter", { methods: { go: {} } })
export const unaddressed = () => Actor.implement(Waiter)({
  children: { w: Child.one(Clock.methods.wait) },
  methods: {
    // @ts-expect-error a request to an actor's method names the actor (request(Clock.methods.wait) has no id)
    go: ({ request }) => [request(Clock.methods.wait)()]
  }
})

// 4. A raw actor method is accepted as a harness tool (it names no actor,
//    and the harness's requirements do not mention it).
export const rawMethodTool = () => {
  // @ts-expect-error a method is a tool only through Actor.tool(method, { to }) or a binding
  return Harness.loop({ tools: [Clock.methods.wait] })
}

// 5. Actor.tool accepts a function's definition.
export const functionAsMethodTool = () => {
  // @ts-expect-error Actor.tool takes an actor's method, not a function
  return Actor.tool(Price)
}

// 6. Mcp.serve skips the tool checks Fn.toolkit makes: a streaming function
//    is served as a tool (and hangs when called).
// (decision 196: a requirement no Layer provides, so a helper forwarding its list builds: the error is
// where the Layer is provided)
export const streamingMcpTool = (implemented: Layer.Layer<Fn.Available<"ticks", Fn.SignatureOf<typeof Ticks>>>) => {
  // @ts-expect-error a streaming function is not a tool (a tool call is one value)
  const served: Layer.Layer<never, never, McpRequirement> = Mcp.serve(Ticks).pipe(Layer.provide(implemented))
  return served
}
type McpRequirement = Layer.Services<ReturnType<typeof Mcp.serve<[]>>>

// 7. An unbound method tool is accepted by Fn.toolkit (it throws when built).
export const unboundToolkit = () => {
  // @ts-expect-error Fn.toolkit's method tools must be bound (Actor.tool(method, { to })): a need no Layer provides
  const handlers: Layer.Layer<unknown, never, ShemProvider.ShemProvider> = Fn.toolkit(Actor.tool(Clock.methods.wait)).handlers
  return handlers
}

// 8. Invocation.attach does not tie the receipt to the definition given.
export const foreignReceipt = (receipt: Invocation.Receipt<Fn.SignatureOf<typeof Clock.methods.wait>>) =>
  // @ts-expect-error a receipt of a clock's method is not re-attached through "a"'s definition
  Invocation.attach(A)(receipt)

void Cli; void b
