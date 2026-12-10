/**
 * Adversarial regressions, pass 20: each check is a bug an adversarial read
 * found (it failed before its fix; decision 202). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Cause, Effect, Exit, Layer, Option, Schema } from "effect"
import { Actor, Fn, Http, Mcp, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV20-1
// The registry's `call` (registry.ts, `settle`) reads every failed
// Exit that is not an interruption as a typed failure, and encodes
// `Exit.findErrorOption(exit)`'s value through the function's error Schema.
// A defect has no error: it encodes `undefined`. With an error Schema that
// refuses it (here `Literal("nope")`) the encode throws, and the call dies
// with a SchemaError (`Expected "nope"`), the implementation's own defect
// lost; so does an MCP tool's (`Mcp.register`: its error is `Schema.Unknown`,
// whose JSON codec refuses `undefined`: `Expected JSON value`), whose
// transport failure is a defect. Every provider ends a function call that defects as interrupted
// (execute.ts, `wireExitOf`), which `DynamicError` has: `Interrupted`.
const Boom = Fn.define("boom20", { argument: { x: Schema.Number }, result: Schema.Number, error: Schema.Literal("nope") })
const boom = Fn.implement(Boom)(({ x }) => x > 0 ? Effect.die(new Error("the implementation crashed")) : Effect.fail("nope" as const))
const crashing: Mcp.ToolSource = {
  listTools: () => Effect.succeed({ tools: [{ name: "flaky20", inputSchema: { type: "object", properties: {} } }] }),
  callTool: () => Effect.fail(new Error("the MCP server went away"))   // Mcp's functionOf dies on it (Effect.orDie)
}
/** What a dynamic call that defected may answer: interrupted (as on the wire), or the defect itself. */
const defectOk = (exit: Exit.Exit<unknown, unknown>, what: string) => {
  assert.ok(Exit.isFailure(exit), `${what}: succeeded`)
  const error = Exit.findErrorOption(exit)
  if (Option.isSome(error)) assert.deepEqual(error.value, { _tag: "Interrupted" }, `${what}: answered the typed failure ${JSON.stringify(error.value)} for a defect`)
  else assert.ok(!String(Cause.squash(exit.cause)).includes("SchemaError") && !String(Cause.squash(exit.cause)).includes("Expected"),
    `${what}: died with ${String(Cause.squash(exit.cause))}, not the implementation's defect`)
}
const adv201 = check("ADV20-1 a registry call of a function that defects is not answered as a typed failure or a Schema error (Registry.call)", Effect.gen(function* () {
  const registry = yield* ShemProvider.registry
  const failure = yield* Effect.exit(registry.call("boom20", { x: 0 }))
  assert.deepEqual(Exit.isFailure(failure) ? Option.getOrUndefined(Exit.findErrorOption(failure)) : undefined, { _tag: "Failure", error: "nope" })   // (control)
  defectOk(yield* Effect.exit(registry.call("boom20", { x: 1 })), "a typed function's defect")
  yield* Mcp.register(crashing)
  defectOk(yield* Effect.exit((yield* ShemProvider.registry).call("flaky20", {})), "an MCP tool's defect")
}).pipe(Effect.provide(ShemProvider.register(Boom).pipe(Layer.provide(boom), Layer.provideMerge(ShemProvider.memory)))) as never)

// ---------------------------------------------------------------- ADV20-2
// (Decision 202.) Golem's gateway refuses a path holding "/", "\" or a control
// character, however percent-encoded, so Http.provider sends such a key (and
// one starting with "~") as "~" and base64url, and every router reads both:
// here Http.handler, for keys of each kind.
const Named = Actor.define("named202", { make: { name: Schema.String }, methods: { name: { result: Schema.String } } })
const named = Actor.implement(Named)({ state: Schema.String, methods: { name: ({ state, succeed }) => [succeed(state)] },
  on: { start: ({ argument: { name } }) => ({ state: name }) } })
const adv202 = check("ADV20-2 keys holding / \\ a newline or a leading ~ reach their actors through Http.provider and Http.handler", Effect.gen(function* () {
  const handle = yield* Effect.provide(Http.handler(Named), yield* Layer.build(ShemProvider.host(named).pipe(Layer.provideMerge(ShemProvider.memory))))
  const paths: Array<string> = []
  const fetchIt: typeof fetch = (input, init) => { const r = new Request(input as string, init); paths.push(new URL(r.url).pathname); return handle(r) }
  const client = ShemProvider.remote({ actors: [Named] }).pipe(Layer.provideMerge(Http.provider("http://shem.test/", { fetch: fetchIt })))
  for (const name of ["plain", "team/a", "a\\b", "line\nbreak", "~tilde"]) {
    const got = yield* Effect.gen(function* () { return yield* Actor.client(Named)({ name }).name() }).pipe(Effect.provide(client))
    assert.equal(got, name)
  }
  assert.ok(paths.every((p) => !/%2F|%5C|%0A/i.test(p)), `a key went in the path as is: ${paths.join(" ")}`)
}).pipe(Effect.scoped) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv201
  yield* adv202
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
