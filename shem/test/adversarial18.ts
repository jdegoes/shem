/**
 * Adversarial regressions, pass 18: each check is a bug an adversarial read
 * found (it failed before its fix; decision 200). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Fn, Http, Mcp, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV18-1
// Pass 17's `namedRefs` (Mcp.ts) names each non-definition pointer ref
// `shem.ref<n>` and writes it into the same definitions map as the schema's
// own named definitions, without checking the name is free. A server schema
// with a definition of that name (any name is a server's to choose) and a
// pointer ref has its definition replaced by the pointer's target: here `a`
// (a string, by `$defs["shem.ref0"]`) becomes a number (the target of
// `#/properties/b`), so a call the server accepts is refused and one it
// refuses is sent.
const echoSource = (inputSchema: unknown): Mcp.ToolSource => ({
  listTools: () => Effect.succeed({ tools: [{ name: "echo", description: "Echo", inputSchema }] }),
  callTool: (r) => Effect.succeed({ content: [{ type: "text", text: JSON.stringify(r.arguments) }], structuredContent: r.arguments })
})
const adv181 = check("ADV18-1 an MCP tool whose schema names a definition shem.ref0 and has a pointer ref keeps that definition through Mcp.tools", Effect.gen(function* () {
  const mcp = yield* Mcp.tools(echoSource({
    type: "object",
    properties: { a: { $ref: "#/$defs/shem.ref0" }, b: { type: "number" }, c: { $ref: "#/properties/b" } },
    required: ["a", "c"],
    $defs: { "shem.ref0": { type: "string" } }
  }))
  const argument = mcp.definitions[0]!.schemas.argument as Schema.Top
  const valid = Schema.decodeUnknownExit(argument as never)({ a: "x", c: 1 })
  const invalid = Schema.decodeUnknownExit(argument as never)({ a: 1, c: 1 })
  assert.ok(Exit.isSuccess(valid), `the argument the server's schema accepts ({ a: "x", c: 1 }) is refused: ${String(Exit.isFailure(valid) ? valid.cause : "")}`)
  assert.ok(Exit.isFailure(invalid), `the argument the server's schema refuses ({ a: 1, c: 1 }) is accepted`)
}) as never)

// ---------------------------------------------------------------- ADV18-2
// Decision 198 refuses a client of one definition of a function name whose
// Layer holds another's implementation (two definitions merged into one
// Layer leave the last: `Fn.client`'s `sameFunction`), and decision 199 the
// providers' equivalents. `Http.handler` takes its functions' services by
// name (`Effect.service(fnKey(name))`, Http.ts) with no such check: listed
// with one definition, it serves the other's implementation at
// `POST /fn/<name>` (under the other's Schemas), and the types cannot tell
// (both definitions are available in the merged Layer).
const Twin181a = Fn.define("twin181", { argument: Schema.String, result: Schema.String })
const Twin181b = Fn.define("twin181", { argument: Schema.String, result: Schema.Number })
const twins181 = Layer.mergeAll(Fn.implement(Twin181a)((s) => Effect.succeed(`twin a answered ${s}`)), Fn.implement(Twin181b)((s) => Effect.succeed(s.length)))
const adv182 = check("ADV18-2 Http.handler listing one definition of a function name does not serve another definition's implementation of it", Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.gen(function* () {
    const handle = yield* Http.handler(Twin181a)
    const r = yield* Effect.promise(() => handle(new Request("http://shem/fn/twin181", { method: "POST", body: JSON.stringify("hello") })))
    return { status: r.status, body: yield* Effect.promise(() => r.text()) }
  }).pipe(Effect.provide(Layer.merge(twins181, ShemProvider.memory))))
  // refused (as Fn.client refuses), or at least never answered by the other implementation
  if (Exit.isSuccess(exit)) assert.ok(!(exit.value.status === 200 && exit.value.body === "5"), `POST /fn/twin181 was answered by the other definition's implementation: ${exit.value.status} ${exit.value.body}`)
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv181
  yield* adv182
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
