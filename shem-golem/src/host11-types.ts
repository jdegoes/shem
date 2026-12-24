// Adversarial compile-time checks, pass 11 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 193). Each expected
// error names a wrong program that once compiled.
import { Effect, Schema, Exit } from "effect"
import { Actor, Fn, Harness, Call, Method } from "shem"
import { host, cleanupFromEnv } from "./shem-golem.js"

// G-11a. `HostOptions<As>` is a conditional on `FunctionsRequired<As>`, which
//        defers when an actor calls a function whose name is generic (a
//        helper's: `FunctionRequirements` tests `N extends "create:…" | "shem.…"`),
//        and `FunctionsRequired` is `Extract<…, FnAvailable<any, any>>`, whose
//        deferred constraint carries `any`: against the deferred options any
//        Layer providing some function is accepted. Here the actor calls the
//        helper's price function, and `functions` implements only another.
const Shop = Actor.define("shop11", { methods: { buy: { argument: { item: Schema.String }, result: Schema.Number } } })
const Unrelated = Fn.define("unrelated11", { argument: { x: Schema.Number }, result: Schema.Number })
const unrelated = Fn.implement(Unrelated)(({ x }) => Effect.succeed(x))
export const hostWithoutCalledFunction = <const N extends `price.${string}`>(name: N) => {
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
  // @ts-expect-error the actor calls the helper's price function, which `functions` does not implement
  return host({ cleanup: cleanupFromEnv, actors: [shop], functions: unrelated })
}
// The same for a loop harness with a tool the helper defines: neither the
// tool nor the model (`model.step`) is implemented.
export const hostHarnessWithoutModel = <const N extends `tool.${string}`>(name: N) => {
  const F = Fn.define(name, { argument: { x: Schema.Number }, result: Schema.Number })
  // @ts-expect-error the harness calls the model and its tool, neither of which `functions` implements
  return host({ cleanup: cleanupFromEnv, actors: [Harness.loop({ tools: [F], workspaceTools: false })], functions: unrelated })
}
