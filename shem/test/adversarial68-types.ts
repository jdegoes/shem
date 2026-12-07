// Adversarial compile-time checks, pass 68: type-safety holes an adversarial read found (decision 251).
// Type-only: every check is inside a function never called.
import { Effect, Layer, Schema } from "effect"
import type * as Tool from "effect/ai/Tool"
import { Fn, Harness, Model, ShemProvider } from "../src/shem/index.js"

// 1. (Over-tight.) `Harness.native` checks its tools in its argument (`tools?: { [K in keyof Ts]: Unary<Ts[K]> }`,
//    a conditional), which does not reduce in a helper generic over its tools, so no such helper can be written:
//    one forwarding its list (as `Fn.toolkit` and `Mcp.serve` take it, decision 196) is refused at the call, and
//    without the type argument the list is lost (`Native<readonly AnyTool[]>`), so hosting the harness needs
//    `Fn.Available<string, Signature>`, which no function's Layer provides; one taking a single tool is refused too.
//    Each plain line below errors; the same helper over `Fn.toolkit` builds.
const Price68 = Fn.define("price68", { argument: { item: Schema.String }, result: Schema.Number })
const price68 = Fn.implement(Price68)(() => Effect.succeed(1))
const model68 = Model.scripted(() => ({ text: "ok" }))
export const nativeToolsHelper68 = () => {
  const forwarding = <const Ts extends ReadonlyArray<Fn.AnyTool>>(...tools: Ts) => Harness.native<Ts>({ tools, workspaceTools: false })
  const single = <F extends Fn.Fn<any>>(f: F) => Harness.native({ tools: [f], workspaceTools: false })
  const inferred = <const Ts extends ReadonlyArray<Fn.AnyTool>>(...tools: Ts) => Harness.native({ tools, workspaceTools: false })
  const hosted: Layer.Layer<any, never, never> = ShemProvider.host(inferred(Price68)).pipe(Layer.provide(Layer.merge(model68, price68)), Layer.provide(ShemProvider.memory))
  // (for contrast, compiles: the same forwarding helper over Fn.toolkit)
  const kit = <const Ts extends ReadonlyArray<Fn.AnyTool>>(...tools: Ts) => Fn.toolkit(...tools)
  const handlers: Layer.Layer<any, never, never> = kit(Price68).handlers.pipe(Layer.provide(price68))
  return [forwarding, single, hosted, handlers]
}

// 2. `Fn.ToolOf` (the tools of `Fn.toolkit`'s Effect AI toolkit) types a branded primitive argument's parameters as
//    `{ readonly value: never }`: in `ToolParams`, the `[A] extends [ReadonlyArray<unknown>]` test, nested under
//    `[A] extends [UnionToIntersection<A>]`, holds of `string & Brand<…>` (TypeScript narrows `A` there to never), so
//    a tool call's params read as never and any use of them compiles. At run time the parameters are
//    `{ value: <the string> }` (its JSON Schema is a string, so `wrapsValue` wraps it), as for a plain string.
const UserId68 = Schema.String.pipe(Schema.brand("UserId68"))
const Lookup68 = Fn.define("lookup68", { argument: UserId68, result: Schema.String })
const Cents68 = Fn.define("cents68", { argument: Schema.Number.pipe(Schema.brand("Cents68")), result: Schema.String })
export const brandedToolParams68 = () => {
  const { toolkit } = Fn.toolkit(Lookup68, Cents68)
  const lookup = null as unknown as Tool.Parameters<typeof toolkit.tools.lookup68>
  const cents = null as unknown as Tool.Parameters<typeof toolkit.tools.cents68>
  // @ts-expect-error the parameters are { value: <a UserId68 string> }, not a number
  const n: number = lookup.value
  // @ts-expect-error the parameters are { value: <a Cents68 number> }, not a string
  const s: string = cents.value
  return [n, s]
}
