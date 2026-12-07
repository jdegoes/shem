/**
 * Adversarial regressions, pass 19: each check is a bug an adversarial read
 * found (it failed before its fix; decision 201). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Schema } from "effect"
import { Mcp } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV19-1
// Pass 18's fix to `namedRefs` (Mcp.ts) picks a pointer ref's name by
// counting up from `pointers.size` until the name is not one of the server's
// own definitions. It does not skip the names earlier pointers took: the
// first pointer skips the server's `shem.ref0` and takes `shem.ref1`, the
// second starts at 1 again (`pointers.size` is 1) and takes `shem.ref1` too,
// so the second pointer's target overwrites the first's. Here `c` (a number,
// by `#/properties/b`) becomes a boolean (the target of `#/properties/d`): a
// call the server accepts is refused, and one it refuses is sent.
const echoSource = (inputSchema: unknown): Mcp.ToolSource => ({
  listTools: () => Effect.succeed({ tools: [{ name: "echo", description: "Echo", inputSchema }] }),
  callTool: (r) => Effect.succeed({ content: [{ type: "text", text: JSON.stringify(r.arguments) }], structuredContent: r.arguments })
})
const adv191 = check("ADV19-1 two pointer refs beside a server definition named shem.ref0 each keep their own target through Mcp.tools", Effect.gen(function* () {
  const mcp = yield* Mcp.tools(echoSource({
    type: "object",
    properties: { a: { $ref: "#/$defs/shem.ref0" }, b: { type: "number" }, c: { $ref: "#/properties/b" }, d: { type: "boolean" }, e: { $ref: "#/properties/d" } },
    required: ["a", "c", "e"],
    $defs: { "shem.ref0": { type: "string" } }
  }))
  const argument = mcp.definitions[0]!.schemas.argument as Schema.Top
  const valid = Schema.decodeUnknownExit(argument as never)({ a: "x", c: 1, e: true })
  const invalid = Schema.decodeUnknownExit(argument as never)({ a: "x", c: true, e: true })
  assert.ok(Exit.isSuccess(valid), `the argument the server's schema accepts ({ a: "x", c: 1, e: true }) is refused: ${String(Exit.isFailure(valid) ? valid.cause : "").split("\n")[0]}`)
  assert.ok(Exit.isFailure(invalid), `the argument the server's schema refuses ({ a: "x", c: true, e: true }) is accepted`)
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv191
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
