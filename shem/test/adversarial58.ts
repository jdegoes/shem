/**
 * Adversarial regressions, pass 58: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpTest from "effect/ai/McpTest"
import { Actor, Fn, Mcp, ShemProvider, TestRuntime, Timer, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// A callee that records the order in which its two waiting invocations are interrupted by their caller
// (each method's `ended` turn appends its letter).
const B = Actor.define("adv58b", { methods: { waitA: {}, waitB: {}, log: { result: Schema.Array(Schema.String) } } })
const b = Actor.implement(B)({
  state: Schema.Array(Schema.String), methods: {
    waitA: Method.implement(B.methods.waitA)({} as never),
    waitB: Method.implement(B.methods.waitB)({} as never),
    log: ({ state, succeed }: any) => [succeed(state)]
  },
  on: { start: () => ({ state: [] }), ended: { waitA: ({ state }: any) => ({ state: [...state, "A"] }), waitB: ({ state }: any) => ({ state: [...state, "B"] }) } }
} as never)
/** The callee's log after one `go` of `a` (whose invocation crashes), on TestRuntime and on memory. */
const both = (A: any, a: any, after: (rt: TestRuntime) => void) => Effect.gen(function* () {
  const rt = new TestRuntime().register(a as never).register(b as never)
  rt.invoke((Actor.idFor as any)(A)() as never, A.methods.go as never, undefined as never)
  rt.run()
  after(rt)
  const f = Effect.runFork((rt.messageClient(B as never, Actor.idFor(B)() as never) as any)({ _tag: "log", argument: undefined }) as Effect.Effect<ReadonlyArray<string>>)
  rt.run()
  const testRuntime = yield* Fiber.join(f)
  const orig = { error: console.error, log: console.log }
  console.error = console.log = () => {}   // (memory logs the crash)
  // (restored by Effect.ensuring, not a `finally`: a failed or interrupted `yield*` skips a generator's `finally`)
  yield* Effect.gen(function* () {
    const memory = yield* (Effect.gen(function* () {
      yield* Effect.exit(((Actor.client as any)(A)() as any).go() as Effect.Effect<unknown, unknown>)
      yield* Effect.sleep("100 millis")
      return yield* ((Actor.client(B)() as any).log() as Effect.Effect<ReadonlyArray<string>>)
    }).pipe(Effect.provide(ShemProvider.host(a as never, b as never).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<ReadonlyArray<string>>)
    assert.deepEqual({ testRuntime }, { testRuntime: memory })
  }).pipe(Effect.ensuring(Effect.sync(() => { Object.assign(console, orig) })))
})

// ---------------------------------------------------------------- ADV58-1
// A crash interrupts the invocation's requests in another order on TestRuntime than on every provider.
// A provider's host (host.ts `crashed`) first runs the Remove turn, whose outputs interrupt the removed subtree's
// requests in post-order (engine.ts `outputs`, `del`: `postOrder` = the subtree's nodes reversed, so the request
// opened last is told first), and only then the requests left over. TestRuntime's `crashed` (runtime.ts) tells the
// callees itself BEFORE its Remove processing, walking `this.routes` in insertion order (the request opened first is told
// first); its own Remove processing, as a normal removal (an invocation that succeeds with its requests open), keeps the
// providers' order. Here `go` opens [b1 (B.waitA), b2 (B.waitB), s (a sleep)] and its `done.s` throws: memory
// interrupts waitB then waitA (log ["B","A"]); TestRuntime waitA then waitB (["A","B"]).
const A1 = Actor.define("adv58a1", { methods: { go: {} } })
const a1 = Actor.implement(A1)({
  methods: {
    go: Method.implement(A1.methods.go)({
      calls: { b1: Call.one(B.methods.waitA), b2: Call.one(B.methods.waitB), s: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }: any) => [request.b1(undefined, Actor.idFor(B)()), request.b2(undefined, Actor.idFor(B)()), request.s({ millis: 10 })],
        response: { s: () => { throw new Error("boom") } }
      }
    } as never)
  }
} as never)
const adv1 = check("ADV58-1 TestRuntime: a crash interrupts the invocation's requests in post-order, as a provider's host's Remove turn does", both(A1, a1, (rt) => { rt.advance(10); rt.run() }) as never)

// ---------------------------------------------------------------- ADV58-2
// The same, for a crash in a request's opening turn. The host (host.ts `crashed`) runs the Remove turn first
// (interrupting the invocation's other requests), and tells the crashed request's own callee last (its loop over
// `outgoing`, `handle === input.handle.id`); TestRuntime tells that callee first (runtime.ts `crashed`:
// `if (input._tag === "Opened") this.endFrom(me, input.handle, ...)` before the Remove processing). Here `go` opens
// [b (B.waitB), c (a request node to B.waitA whose start throws)]: memory interrupts waitB then waitA (["B","A"]);
// TestRuntime waitA then waitB (["A","B"]).
const A2 = Actor.define("adv58a2", { methods: { go: {} } })
const crashy = Call.handled(B.methods.waitA, { on: { start: () => { throw new Error("boom") } } } as never)
const a2 = Actor.implement(A2)({
  methods: {
    go: Method.implement(A2.methods.go)({
      calls: { b: Call.one(B.methods.waitB), c: Call.one(crashy as never) },
      on: { start: ({ request }: any) => [request.b(undefined, Actor.idFor(B)()), request.c(undefined, Actor.idFor(B)())] }
    } as never)
  }
} as never)
const adv2 = check("ADV58-2 TestRuntime: a crash in a request's opening turn tells that request's callee after the invocation's other requests, as a provider's host does", both(A2, a2, () => {}) as never)

// ---------------------------------------------------------------- ADV58-3
// A Shem function served with `Mcp.serve` and imported back with `Mcp.tools` / `Mcp.register` changes a string
// result that reads as JSON into another value. Effect AI's MCP server answers a result whose JSON is a string as
// that raw text (McpProtocol `unwrapStringStructuredContent`: `"123"` goes as the text `123`, not `"123"`), and
// `Mcp.ts` `functionOf` reads a single text block as JSON (`JSON.parse(t)`, "as Mcp.serve answers"), so the string
// "123" comes back as the number 123, "true" as true, "null" as null (a string that is not JSON, "hello", survives).
const Echo = Fn.define("adv58echo", { argument: { v: Schema.String }, result: Schema.String })
const echo = Fn.implement(Echo)(({ v }) => Effect.succeed(v))
const adv3 = check("ADV58-3 Mcp: a string result that reads as JSON comes back from Mcp.serve through Mcp.register as the same string", Effect.scoped(Effect.gen(function* () {
  const client = yield* McpTest.makeClient(Mcp.serve(Echo).pipe(Layer.provide(echo)), { protocols: [McpProtocol.v2025_11_25] })
  const got = yield* (Effect.gen(function* () {
    yield* Mcp.register(client)
    const registry = yield* ShemProvider.registry
    const out: Array<unknown> = []
    for (const v of ["hello", "123", "true", "null"]) out.push(yield* registry.call("adv58echo", { v }))
    return out
  }).pipe(Effect.provide(ShemProvider.memory)))
  assert.deepEqual(got, ["hello", "123", "true", "null"])
})) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
  yield* adv3
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
