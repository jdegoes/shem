// Adversarial compile-time checks, pass 11 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 193). Each expected
// error names a wrong program that once compiled.
import { Effect, Schema } from "effect"
import { Actor, Child, Fn, Harness } from "shem"
import { serve } from "./shem-golem.js"

// G-11a. `ServeOptions<As>` is a conditional on `FunctionsNeeded<As>`, which
//        defers when an actor calls a function whose name is generic (a
//        helper's: `FunctionNeeds` tests `N extends "create:…" | "shem.…"`),
//        and `FunctionsNeeded` is `Extract<…, FnAvailable<any, any>>`, whose
//        deferred constraint carries `any`: against the deferred options any
//        Layer providing some function is accepted. Here the actor calls the
//        helper's price function, and `functions` implements only another.
const Shop = Actor.define("shop11", { methods: { buy: { argument: { item: Schema.String }, result: Schema.Number } } })
const Unrelated = Fn.define("unrelated11", { argument: { x: Schema.Number }, result: Schema.Number })
const unrelated = Fn.implement(Unrelated)(({ x }) => Effect.succeed(x))
export const serveWithoutCalledFunction = <const N extends `price.${string}`>(name: N) => {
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
  // @ts-expect-error the actor calls the helper's price function, which `functions` does not implement
  return serve({ actors: [shop], functions: unrelated })
}
// The same for a native harness with a tool the helper defines: neither the
// tool nor the model (`model.turn`) is implemented.
export const serveHarnessWithoutModel = <const N extends `tool.${string}`>(name: N) => {
  const F = Fn.define(name, { argument: { x: Schema.Number }, result: Schema.Number })
  // @ts-expect-error the harness calls the model and its tool, neither of which `functions` implements
  return serve({ actors: [Harness.native({ tools: [F], workspaceTools: false })], functions: unrelated })
}
