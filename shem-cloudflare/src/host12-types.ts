// Adversarial compile-time checks, pass 12 (type-only; never run, and not
// bundled): holes an adversarial read found (decision 194). Each expected
// error names a wrong program that once compiled.
import { Schema } from "effect"
import { Fn, Harness, Model } from "shem"
import { host } from "./shem-cloudflare.js"

const model = Model.scripted(() => ({ text: "done" }))
const Price = Fn.define("price12", { argument: { item: Schema.String }, result: Schema.Number })
const priceTools: ReadonlyArray<typeof Price> = [Price]

// CF-12a. A loop harness's tools given as an array (not a tuple literal)
//         contribute no function slots (`keyof Ts & \`${number}\`` is never
//         for an array), so `functions` need not implement them.
export const hostHarnessWithArrayTools = () =>
  // @ts-expect-error the harness calls price12, which `functions` does not implement
  host({ actors: [Harness.loop({ tools: priceTools, workspaceTools: false })], functions: model })
