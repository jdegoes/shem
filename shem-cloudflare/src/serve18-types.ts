// Adversarial compile-time checks, pass 18 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 200). Each
// `@ts-expect-error` names a wrong program that once compiled.
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, Harness, Model } from "shem"
import { serve } from "./shem-cloudflare.js"

const model = Model.scripted(() => ({ text: "done" }))
const Fixed = Actor.define("fixed18", { methods: { go: { result: Schema.Number } } })
const Price = Fn.define("price18", { result: Schema.Number })

// CF-18a. A native harness reads each tool by `Ts[K] extends MethodTool<…>`,
//         which does not distribute: a tool typed as a union of a function and
//         a method tool (`which ? Price : Actor.tool(…)`) gets a function slot
//         only, so the actor type the method tool calls is not among the
//         called ones (`ActorTypesCalled`), and `serve` takes a harness that
//         may call an actor type it does not serve.
export const unionToolNotServed = (which: boolean) => {
  const tool = which ? Price : Actor.tool(Fixed.methods.go, { to: Actor.upsert(Fixed)(), name: "price18" })
  // @ts-expect-error the tool may call fixed18, which is not served
  return serve({ actors: [Harness.native({ tools: [tool], workspaceTools: false })], functions: Layer.merge(model, Fn.implement(Price)(() => Effect.succeed(1))) })
}
// (control, not a hole: the method tool alone is refused)
export const methodToolNotServed = () => {
  // @ts-expect-error the tool calls fixed18, which is not served
  return serve({ actors: [Harness.native({ tools: [Actor.tool(Fixed.methods.go, { to: Actor.upsert(Fixed)(), name: "price18" })], workspaceTools: false })], functions: model })
}
