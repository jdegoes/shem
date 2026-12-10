/**
 * Adversarial regressions, pass 28: each check is a bug an adversarial read
 * found (it failed before its fix; decision 210). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Harness, Mcp, Model, ShemProvider, TestRuntime, Call } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV28-1
// TestRuntime only: a turn that calls twice into one `one` slot (the second
// call replaces the first). The host supersedes the first request before it
// is sent (`ActorHost.turnOnce`: `samePlace` -> splice, delete outgoing), so
// the callee never sees it. TestRuntime's `process` begins every Request of the
// turn (`later`), so the replaced request's invocation reaches the callee
// actor, runs, and changes its state; the replacement then sees that state.
const Tgt1 = Actor.define("tgt281", { methods: { add: { argument: Schema.Number, result: Schema.Number }, total: { result: Schema.Number } } })
const tgt1 = Actor.implement(Tgt1)({
  state: Schema.Number, methods: {
    add: ({ state, argument, succeed }) => ({ state: state + argument, do: [succeed(state + argument)] }),
    total: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }) }
})
const Src1 = Actor.define("src281", { methods: { go: {}, got: { result: Schema.Number } } })
const src1 = Actor.implement(Src1)({
  state: Schema.Number, calls: { p: Call.one(Tgt1.methods.add) },
  on: { start: () => ({ state: -1 }), response: { p: ({ response }) => ({ state: Exit.isSuccess(response) ? response.value : -2, do: [] }) } },
  methods: {
    go: ({ request }) => [request.p(1, Actor.idFor(Tgt1)()), request.p(2, Actor.idFor(Tgt1)())],
    got: ({ state, succeed }) => [succeed(state)]
  }
})
const adv281 = check("ADV28-1 TestRuntime: a request replaced by a later one in the same turn never reaches its callee actor, as on memory", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Src1)()
    yield* c.go()
    yield* Effect.sleep("50 millis")
    const t = Actor.client(Tgt1)()
    return { total: yield* t.total(), got: yield* c.got() }
  }).pipe(Effect.provide(ShemProvider.host(src1, tgt1).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(src1).register(tgt1)
  rt.invoke(Actor.idFor(Src1)(), Src1.methods.go, undefined); rt.run()
  const total = rt.invoke(Actor.idFor(Tgt1)(), Tgt1.methods.total, undefined); rt.run()
  const got = rt.invoke(Actor.idFor(Src1)(), Src1.methods.got, undefined); rt.run()
  const answer = (h: { id: string }) => rt.inbox.find((l) => l.startsWith(h.id))?.slice(h.id.length + 1)
  assert.deepEqual({ memory: onMemory, rt: { total: answer(total), got: answer(got) } }, { memory: { total: 2, got: 2 }, rt: { total: "= 2", got: "= 2" } })
}) as never)

// ---------------------------------------------------------------- ADV28-2
// TestRuntime only: a turn whose new state does not encode through the
// state Schema (here `Schema.Int`, given 0.5). The host makes it a crash
// (`ActorHost.plan`: `this.engine.snapshot(state)` before anything commits):
// a defect, the state kept, the invocation interrupted. TestRuntime's `process`
// encodes the log (inputs) but never the state, so it commits it and answers.
// So does an `on.start` whose state does not encode: every provider turn crashes
// (the actor answers nothing but interruption); TestRuntime answers 0.5.
const Int2 = Actor.define("int282", { methods: { bump: { argument: Schema.Number, result: Schema.Number }, get: { result: Schema.Number } } })
const int2 = Actor.implement(Int2)({
  state: Schema.Int, methods: {
    bump: ({ state, argument, succeed }) => ({ state: state + argument, do: [succeed(state + argument)] }),
    get: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }) }
})
const adv282 = check("ADV28-2 TestRuntime: a turn whose new state does not encode is a crash (state kept, invocation interrupted), as on memory", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Int2)()
    const b = yield* Effect.exit(c.bump(0.5))
    return { bump: Exit.isSuccess(b) ? b.value : Exit.hasInterrupts(b) ? "interrupted" : String(b), get: yield* c.get() }
  }).pipe(Effect.provide(ShemProvider.host(int2).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(int2)
  const id = Actor.idFor(Int2)()
  const b = rt.invoke(id, Int2.methods.bump, 0.5); rt.run()
  const g = rt.invoke(id, Int2.methods.get, undefined); rt.run()
  assert.deepEqual({ memory: onMemory, rt: rt.inbox }, { memory: { bump: "interrupted", get: 0 }, rt: [`${b.id} interrupted`, `${g.id} = 0`] })
}) as never)
const Half2 = Actor.define("half282", { methods: { get: { result: Schema.Number } } })
const half2 = Actor.implement(Half2)({
  state: Schema.Int, methods: { get: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 0.5 }) }
})
const adv282b = check("ADV28-2b TestRuntime: a start whose state does not encode answers nothing but interruption, as on memory", Effect.gen(function* () {
  // (decision 212: refused as an `on.start` that throws, on memory when the client is made)
  const onMemory = yield* Effect.gen(function* () {
    const g = yield* Effect.exit(Effect.timeout(Actor.client(Half2)().get(), "1 second"))
    return Exit.isSuccess(g) ? g.value : Exit.hasInterrupts(g) ? "interrupted" : "refused"
  }).pipe(Effect.provide(ShemProvider.host(half2).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(half2)
  const g = rt.invoke(Actor.idFor(Half2)(), Half2.methods.get, undefined); rt.run()
  assert.ok(typeof onMemory !== "number", `memory answered ${String(onMemory)}`)
  assert.deepEqual(rt.inbox, [`${g.id} interrupted`])
}) as never)

// ---------------------------------------------------------------- ADV28-3
// Memory/SQLite only: a function request no implementation answers. The
// executor (`makeProvider`'s `sys.executor`) returns `undefined` when it
// finds no implementation, and `LocalSystem.deliver` then only records a
// defect: the request is never answered and its node waits for ever. Every
// other provider runs `executeCall(undefined, ...)`, which ends it as
// interrupted (Cloudflare, Golem, Cluster), as TestRuntime does. The types
// let it through: runtime-known tools (`Mcp.tools`) all need one service,
// `Fn.Available<string, Signature>`, so one server's Layer discharges
// another server's tools. A harness given two MCP servers' tools, with one
// server's Layer, hangs on memory when the model calls the other's tool.
const source = (name: string): Mcp.ToolSource => ({
  listTools: () => Effect.succeed({ tools: [{ name, description: name, inputSchema: { type: "object", properties: {} } }] }),
  callTool: () => Effect.succeed({ content: [{ type: "text", text: JSON.stringify(name) }] })
})
const adv283 = check("ADV28-3 memory: a function request no implementation answers ends interrupted (as on every other provider), not never", Effect.gen(function* () {
  const a = yield* Mcp.tools(source("alpha283"))
  const b = yield* Mcp.tools(source("beta283"))
  const model = Model.scripted((arg) => arg.messages.some((m) => m.role === "tool")
    ? { text: `heard ${JSON.stringify(arg.messages.filter((m) => m.role === "tool").map((m) => (m as { result: unknown }).result))}` }
    : { text: "", calls: [{ id: "b1", name: "beta283", params: {} }] })
  const reply = yield* Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    return yield* Effect.timeout(Ch.runDrain(h.prompt({ text: "go" })), "1 second")
  }).pipe(Effect.provide(ShemProvider.host(Harness.loop({ tools: [...a.definitions, ...b.definitions], workspaceTools: false }))
    .pipe(Layer.provide(Layer.merge(model, a.layer)), Layer.provideMerge(ShemProvider.memory))))
  assert.equal(reply.text, `heard ["interrupted"]`)
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv281
  yield* adv282
  yield* adv282b
  yield* adv283
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
