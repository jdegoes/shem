// Adversarial compile-time checks, pass 12 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 194). Each expected
// error names a wrong program that once compiled.
import { Effect, Schema, Exit } from "effect"
import { Actor, Fn, Harness, Model, Call, Method } from "shem"
import { host, cleanupFromEnv } from "./shem-golem.js"

const model = Model.scripted(() => ({ text: "done" }))
const Price = Fn.define("price12", { argument: { item: Schema.String }, result: Schema.Number })
const priceTools: ReadonlyArray<typeof Price> = [Price]

// G-12a. A loop harness's tools given as an array (not a tuple literal)
//        contribute no function slots (`keyof Ts & \`${number}\`` is never for
//        an array), so `functions` need not implement them.
export const hostHarnessWithArrayTools = () =>
  // @ts-expect-error the harness calls price12, which `functions` does not implement
  host({ cleanup: cleanupFromEnv, actors: [Harness.loop({ tools: priceTools, workspaceTools: false })], functions: model })

// G-12b. `FunctionsRequired` keeps only function evidence (`OnlyFnEvidence`),
//        so a loop harness's declared requirements that no Layer provides (a bound
//        tool whose id's definition lacks the tool's method, decision 192)
//        are dropped: `host` refuses this harness (adversarial10-types.ts 5),
//        Golem's `host` accepts it.
const Clock = Actor.define("clock12", { methods: { wait: { result: Schema.String } } })
const Clock2 = Actor.define("clock12", { methods: { wait: { argument: { n: Schema.Number }, result: Schema.Number } } })
export const hostToolOfAnotherDefinition = (clock: Actor.Id<"clock12", typeof Clock2>) =>
  // @ts-expect-error the id names Clock2, whose wait is not the tool's (Clock's)
  host({ cleanup: cleanupFromEnv, actors: [Harness.loop({ tools: [Actor.tool(Clock.methods.wait, { to: clock })], workspaceTools: false })], functions: model })

// G-12c. `FunctionRequirements` tells a function from Shem's own requests by the overlap
//        of its name with `create:${string} | shem.${string}`, which is
//        undecidable for a helper's `N extends string` (any string overlaps),
//        so `HostOptions` defers and the call is refused though `functions`
//        implements the one function the actor calls.
const Shop = Actor.define("shop12", { methods: { buy: { argument: { item: Schema.String }, result: Schema.Number } } })
const shopOf = <const N extends string>(name: N) => {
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
  return { Price, shop }
}
export const hostCalledFunctionOfStringName = <const N extends string>(name: N) => {
  const { Price, shop } = shopOf(name)
  // rejects a correct program: the function the actor calls, implemented
  return host({ cleanup: cleanupFromEnv, actors: [shop], functions: Fn.implement(Price)(() => Effect.succeed(1)) })
}
