/**
 * Adversarial regressions, pass 59: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpTest from "effect/ai/McpTest"
import { Fn, Mcp, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV59-1
// Decision 240's fix is incomplete. `Mcp.serve` sends a result as its JSON text only when its Schema's JSON Schema
// has `type: "string"` at the root (tools.ts `encodesToString`); but Effect AI's server unwraps every result whose
// encoded VALUE is a string (McpProtocol `unwrapStringStructuredContent`: `typeof structuredContent !== "string"`).
// So a result Schema that may encode to a string without being `type: "string"` at its root still loses its
// quotes, and `Mcp.register`/`Mcp.tools` (Mcp.ts `functionOf`, `JSON.parse(t)`) read "123" back as the number 123:
// - `Schema.NullOr(Schema.String)` (JSON Schema `anyOf: [string, null]`), and an optional string,
//   `Schema.UndefinedOr(Schema.String)` (likewise),
// - `Schema.Union([Schema.String, Schema.Number])` (`anyOf`),
// - a named string, `Schema.String.annotate({ identifier: "Code" })` (`$ref` to a definition, which
//   `wrapsValue` follows and `encodesToString` does not).
const cases: ReadonlyArray<readonly [string, Schema.Top]> = [
  ["nullor", Schema.NullOr(Schema.String)],
  ["undefinedor", Schema.UndefinedOr(Schema.String)],
  ["union", Schema.Union([Schema.String, Schema.Number])],
  ["named", Schema.String.annotate({ identifier: "adv59Code" })]
]
const adv1 = check("ADV59-1 Mcp: a string result whose Schema is not `type: string` at its root (nullable, optional, a union, named) comes back from Mcp.serve through Mcp.register as the same string", Effect.scoped(Effect.gen(function* () {
  const got: Record<string, unknown> = {}
  for (const [k, schema] of cases) {
    const D = Fn.define(`adv59${k}`, { argument: { v: Schema.String }, result: schema as never })
    const impl = Fn.implement(D)(({ v }: { v: string }) => Effect.succeed(v) as never)
    const client = yield* McpTest.makeClient(Mcp.serve(D).pipe(Layer.provide(impl)) as never, { protocols: [McpProtocol.v2025_11_25] })
    got[k] = yield* (Effect.gen(function* () {
      yield* Mcp.register(client)
      const registry = yield* ShemProvider.registry
      return yield* registry.call(`adv59${k}`, { v: "123" })
    }).pipe(Effect.provide(ShemProvider.memory)))
  }
  assert.deepEqual(got, { nullor: "123", undefinedor: "123", union: "123", named: "123" })
})) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
