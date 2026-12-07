// Adversarial compile-time checks, pass 71: type-safety holes an adversarial read found (decision 254).
// Type-only: every check is inside a function never called.
import { Effect } from "effect"
import * as Ch from "effect/Channel"
import { Fn, Mcp } from "../src/shem/index.js"

// 1. `Mcp.tools` types the server's tools as `Fn<Signature>`, whose `yields` and `receives` are `unknown`, so every
//    form of call reads them as streaming (`Streams<Signature>` is true): `Fn.client` gives a Channel and no
//    `trigger`/`schedule`, and `Fn.intercept`'s `next` is a Channel. At run time an MCP tool is one value: its
//    definition's `yields` and `receives` are `Schema.Never` (`functionOf`), so the client's call is an Effect (with
//    `trigger`), and running it as a Channel dies (`toTransform(...) is not a function`).
declare const source71: Mcp.ToolSource
export const mcpToolIsOneValue71 = () => {
  const ok = Effect.gen(function* () {
    const mcp = yield* Mcp.tools(source71)
    const search = yield* Fn.client(mcp.definitions[0]!).pipe(Effect.provide(mcp.layer))
    // rejects a correct program: the call is an Effect
    const answer: unknown = yield* search({ query: "tea" })
    // rejects a correct program: a call that is one value can be triggered
    yield* search.trigger({ query: "tea" })
    return answer
  })
  const wrong = Effect.gen(function* () {
    const mcp = yield* Mcp.tools(source71)
    const search = yield* Fn.client(mcp.definitions[0]!).pipe(Effect.provide(mcp.layer))
    // @ts-expect-error an MCP tool's call is one value (an Effect), not a Channel
    return yield* Ch.runCollect(search({ query: "tea" }))
  })
  // rejects a correct program: an interceptor of an MCP tool wraps an Effect
  const logged = Effect.map(Mcp.tools(source71), (mcp) =>
    Fn.intercept(mcp.definitions[0]!, (argument, next) => Effect.tap(next, (r) => Effect.log(argument, r)))(mcp.layer))
  return [ok, wrong, logged]
}
