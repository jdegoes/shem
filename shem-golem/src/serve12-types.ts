// Adversarial compile-time checks, pass 12 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 194). Each expected
// error names a wrong program that once compiled.
import { Effect, Schema } from "effect"
import { Actor, Child, Fn, Harness, Model } from "shem"
import { serve } from "./shem-golem.js"

const model = Model.scripted(() => ({ text: "done" }))
const Price = Fn.define("price12", { argument: { item: Schema.String }, result: Schema.Number })
const priceTools: ReadonlyArray<typeof Price> = [Price]

// G-12a. A native harness's tools given as an array (not a tuple literal)
//        contribute no function slots (`keyof Ts & \`${number}\`` is never for
//        an array), so `functions` need not implement them.
export const serveHarnessWithArrayTools = () =>
  // @ts-expect-error the harness calls price12, which `functions` does not implement
  serve({ actors: [Harness.native({ tools: priceTools, workspaceTools: false })], functions: model })

// G-12b. `FunctionsNeeded` keeps only function evidence (`OnlyFnEvidence`),
//        so a native harness's declared needs that no Layer provides (a bound
//        tool whose id's definition lacks the tool's method, decision 192)
//        are dropped: `host` refuses this harness (adversarial10-types.ts 5),
//        Golem's `serve` accepts it.
const Clock = Actor.define("clock12", { methods: { wait: { result: Schema.String } } })
const Clock2 = Actor.define("clock12", { methods: { wait: { argument: { n: Schema.Number }, result: Schema.Number } } })
export const serveToolOfAnotherDefinition = (clock: Actor.Id<"clock12", typeof Clock2>) =>
  // @ts-expect-error the id names Clock2, whose wait is not the tool's (Clock's)
  serve({ actors: [Harness.native({ tools: [Actor.tool(Clock.methods.wait, { to: clock })], workspaceTools: false })], functions: model })

// G-12c. `FunctionNeeds` tells a function from Shem's own requests by the overlap
//        of its name with `create:${string} | shem.${string}`, which is
//        undecidable for a helper's `N extends string` (any string overlaps),
//        so `ServeOptions` defers and the call is refused though `functions`
//        implements the one function the actor calls.
const Shop = Actor.define("shop12", { methods: { buy: { argument: { item: Schema.String }, result: Schema.Number } } })
const shopOf = <const N extends string>(name: N) => {
  const Price = Fn.define(name, { argument: { item: Schema.String }, result: Schema.Number })
  const shop = Actor.implement(Shop)({
    methods: {
      buy: Child.invocation(Shop.methods.buy, {
        children: { price: Child.one(Price) },
        on: {
          start: ({ state, call }) => [call("price", { item: state.item })],
          done: { price: ({ input, succeed }) => input.ok ? [succeed(input.result)] : [] }
        }
      })
    }
  })
  return { Price, shop }
}
export const serveCalledFunctionOfStringName = <const N extends string>(name: N) => {
  const { Price, shop } = shopOf(name)
  // rejects a correct program: the function the actor calls, implemented
  return serve({ actors: [shop], functions: Fn.implement(Price)(() => Effect.succeed(1)) })
}
