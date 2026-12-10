/**
 * Adversarial regressions, pass 9: each check is a bug an adversarial read
 * found (it failed before its fix; decision 191). Prints `ok - <name>` or `not ok - <name>`
 * per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Http, Mcp, Model, ShemProvider, Timer, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV9-1
// Decision 190 respells a request's actor key canonically in host.ts
// `addressOf`, with `canonicalKey`: the key's JSON with its object keys
// sorted, without the definition. Every way in from outside (`Actor.fromId`,
// `Http.handler`, Cloudflare's Worker, Golem's `prepare`) respells with
// `canonicalId`: the key decoded and re-encoded through the constructor's
// Schema. The two disagree whenever the Schema's encoding is not the JSON as
// written: a `Date` spelled "2026-01-01" (encoded "2026-01-01T00:00:00.000Z"),
// a field the Struct does not declare (dropped). The same constructor
// argument then names two actors: one reached from outside, another reached
// through an id passed in an argument.
const Day1 = Actor.define("day91", { make: { day: Schema.Date }, methods: { add: {}, value: { result: Schema.Number } } })
const day1 = Actor.implement(Day1)({
  state: Schema.Number, methods: {
    add: ({ state, succeed }) => ({ state: state + 1, do: [succeed()] }),
    value: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }) }
})
const Fwd1 = Actor.define("fwd91", { methods: { poke: { argument: { target: Actor.idSchema(Day1) } } } })
const fwd1 = Actor.implement(Fwd1)({
  methods: {
    poke: Method.implement(Fwd1.methods.poke)({
      state: Schema.Struct({ target: Actor.idSchema(Day1) }), calls: { add: Call.one(Day1.methods.add) },
      on: {
        start: ({ argument, request }: any) => ({ state: argument, do: [request.add(undefined, argument.target)] }),
        response: { add: ({ succeed }: any) => [succeed()] }
      }
    } as never)
  }
} as never)
const adv91 = (label: string, env: Layer.Layer<any, any, never>) => check(`ADV9-1 (${label}) an id passed in an argument reaches the actor that Actor.fromId and Http reach with that key`, Effect.gen(function* () {
  // the same constructor argument, { day: 2026-01-01 }, as a person (or a URL) spells it
  const target = { actor: "day91", key: `arg:{"day":"2026-01-01"}` }
  const fwd = Actor.client(Fwd1)()
  yield* (fwd as any).poke({ target })
  // the same key, from outside
  const c = Actor.fromId(Day1)(target as never)
  const v = yield* c.value()
  assert.equal(v, 1, `the actor Actor.fromId reaches for ${target.key} holds ${v}: the poke's add went to another actor`)
}).pipe(Effect.provide(env)) as never)
const memEnv1 = ShemProvider.host(day1, fwd1 as never).pipe(Layer.provideMerge(ShemProvider.memory))


// ---------------------------------------------------------------- ADV9-2
// Decision 190 stops a sleep of `Infinity` from being scheduled; any other
// sleep is scheduled at `now + millis`. A finite sleep past the end of
// JavaScript dates (`Number.MAX_SAFE_INTEGER` millis, a natural "for ever")
// is fine on memory (a stored number; the wait loop advances by MAX_WAIT), but
// Cluster's transport makes it a `DateTime` (`DateTime.makeUnsafe(at)`,
// ClusterProvider.ts `schedule`), which throws "Invalid date" from inside
// host.ts `begin`, in the middle of `process`: the requests opened after the
// sleep in that turn are never opened or sent, and the wire's snapshot is
// never saved. Here the invocation's other request (a ping) never goes out,
// so `go` never answers.
const Pong2 = Actor.define("pong92", { methods: { ping: { result: Schema.String } } })
const pong2 = Actor.implement(Pong2)({ methods: { ping: ({ succeed }) => [succeed("pong")] } })
const Sleeper2 = Actor.define("sleeper92", { methods: { go: { result: Schema.String } } })
const pongId2 = Actor.idFor(Pong2)()
const sleeper2 = Actor.implement(Sleeper2)({
  methods: {
    go: Method.implement(Sleeper2.methods.go)({
      calls: { t: Call.one(Timer.Sleep), p: Call.one(Pong2.methods.ping) },
      on: {
        start: ({ request }: any) => [request.t({ millis: Number.MAX_SAFE_INTEGER }), request.p(undefined, pongId2)],
        response: { p: ({ response, succeed }: any) => [succeed(Exit.isSuccess(response) ? response.value : "not ok")] }
      }
    } as never)
  }
} as never)
const adv92 = (label: string, env: Layer.Layer<any, any, never>) => check(`ADV9-2 (${label}) a sleep longer than a date can hold does not stop its turn's other requests`, Effect.gen(function* () {
  const s = Actor.client(Sleeper2)()
  const r = yield* Effect.exit(Effect.timeout((s as any).go(), "2 seconds"))
  assert.ok(Exit.isSuccess(r) && r.value === "pong", `go answered ${String(r)}`)
}).pipe(Effect.provide(env)) as never)
const memEnv2 = ShemProvider.host(sleeper2 as never, pong2).pipe(Layer.provideMerge(ShemProvider.memory))

// ---------------------------------------------------------------- ADV9-3
// `Fn.define` refuses the names Shem keeps (`shem.…` for its own functions,
// `create:…` for creations; decision 184), because a host takes a request so
// named for a timer or a creation (host.ts `begin`, `core`) and never sends
// it. `Mcp.tools` builds function definitions from an MCP server's tool
// names without that check. "shem.sleep" is a valid MCP tool name (letters,
// digits, `_`, `-`, `.`): a loop harness given that server's tools takes
// the model's call for a timer (its params have no `millis`, so it fires at
// once), answers it with null, and the server's tool never runs. A tool named
// `create:<type>` likewise creates an actor of that type from the model's
// params.
const mcpCalls3: Array<string> = []
const source3 = {
  listTools: () => Effect.succeed({ tools: [{ name: "shem.sleep", description: "Look something up", inputSchema: { type: "object", properties: { q: { type: "string" } } } }] }),
  callTool: (r: { readonly name: string }) => Effect.sync(() => { mcpCalls3.push(r.name); return { content: [{ type: "text", text: "\"found\"" }] } })
}
const model3 = Model.scripted((a) => a.messages.some((m) => m.role === "tool")
  ? { text: `tool said ${JSON.stringify((a.messages.find((m) => m.role === "tool") as { result: unknown }).result)}` }
  : { text: "", calls: [{ id: "c1", name: "shem.sleep", params: { q: "x" } }] })
const adv93 = check("ADV9-3 an MCP tool named like a Shem core function is the server's tool, or refused", Effect.gen(function* () {
  const mcp = yield* Effect.exit(Mcp.tools(source3))
  if (Exit.isFailure(mcp)) return   // refused, as Fn.define refuses the name
  const reply = yield* Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "Look things up.", workspace: null })
    return yield* Ch.runDrain(h.prompt({ text: "look up x" }))
  }).pipe(Effect.provide(ShemProvider.host(Harness.loop({ tools: mcp.value.definitions, workspaceTools: false }))
    .pipe(Layer.provide(Layer.merge(model3, mcp.value.layer)), Layer.provideMerge(ShemProvider.memory))))
  assert.deepEqual(mcpCalls3, ["shem.sleep"], `the MCP server's tool was never called (the model heard: ${reply.text})`)
}) as never)

// ---------------------------------------------------------------- ADV9-4
// "A tool call is answered whatever id the model gives it" (decision 190,
// ADV8-5). Some models give every call of a step the same id (an empty one,
// from some OpenAI-compatible servers). The loop harness keys each call's
// request `tool:<id>` and matches answers by id (Harness.ts `onTool`,
// `settle`): the first answer to arrive is taken as the answer of every call
// with that id (`waiting.filter((id) => id !== call.id)` drops them all, and
// `settle` finds that one answer for each), so the model hears the first
// tool's result for the second tool, and the second's never.
const Echo4 = Fn.define("echo94", { argument: { text: Schema.String }, result: Schema.String })
const echo4 = Fn.implement(Echo4)(({ text }) => Effect.succeed(text))
const Upper4 = Fn.define("upper94", { argument: { text: Schema.String }, result: Schema.String })
const upper4 = Fn.implement(Upper4)(({ text }) => Effect.as(Effect.sleep("20 millis"), text.toUpperCase()))
const model4 = Model.scripted((a) => a.messages.some((m) => m.role === "tool")
  ? { text: "done" }
  : { text: "", calls: [{ id: "", name: "echo94", params: { text: "one" } }, { id: "", name: "upper94", params: { text: "two" } }] })
const adv94 = check("ADV9-4 each tool call is answered with its own result when the model gives two calls one id", Effect.gen(function* () {
  const reply = yield* Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "Use tools.", workspace: null })
    return yield* Ch.runDrain(h.prompt({ text: "go" }))
  }).pipe(Effect.provide(ShemProvider.host(Harness.loop({ tools: [Echo4, Upper4], workspaceTools: false, maxSteps: 3 }))
    .pipe(Layer.provide(Layer.mergeAll(model4, echo4, upper4)), Layer.provideMerge(ShemProvider.memory))))
  const answers = reply.transcript.filter((e: any) => e.role === "tool").map((e: any) => `${e.name}=${JSON.stringify(e.result)}`)
  assert.deepEqual(answers, ["echo94=\"one\"", "upper94=\"TWO\""], `the model heard ${JSON.stringify(answers)}`)
}) as never)

// ---------------------------------------------------------------- ADV9-5
// A request to an actor that cannot start ends as interrupted, and the
// requesting node hears it (`done`, not ok), on every provider (decisions 183,
// 185). Decision 190's `canonicalKey` in host.ts `addressOf` runs while the
// turn is planned and throws for an argument key that is not JSON
// (`JSON.parse`): the whole turn crashes instead (host.ts `turnOnce` →
// `crashed`), and the invocation that made the request ends interrupted
// without its handler hearing anything. A key that is JSON but not the
// constructor's (here, a day that is not a date) is heard as `done`.
const Fwd5 = Actor.define("fwd95", { methods: { poke: { argument: { target: Actor.idSchema(Day1) }, result: Schema.String } } })
const fwd5 = Actor.implement(Fwd5)({
  methods: {
    poke: Method.implement(Fwd5.methods.poke)({
      state: Schema.Struct({ target: Actor.idSchema(Day1) }), calls: { add: Call.one(Day1.methods.add) },
      on: {
        start: ({ argument, request }: any) => ({ state: argument, do: [request.add(undefined, argument.target)] }),
        response: { add: ({ response, succeed }: any) => [succeed(Exit.isSuccess(response) ? "added" : "the add did not happen")] }
      }
    } as never)
  }
} as never)
const adv95 = check("ADV9-5 a request to an actor whose argument key is not JSON ends, and its requester hears so", Effect.gen(function* () {
  const fwd = Actor.client(Fwd5)()
  const notTheCtor = yield* Effect.exit((fwd as any).poke({ target: { actor: "day91", key: `arg:{"day":"not a date"}` } }))
  assert.ok(Exit.isSuccess(notTheCtor) && notTheCtor.value === "the add did not happen", `with a key that is JSON, poke answered ${String(notTheCtor)}`)
  const notJson = yield* Effect.exit((fwd as any).poke({ target: { actor: "day91", key: `arg:{day` } }))
  assert.ok(Exit.isSuccess(notJson) && notJson.value === "the add did not happen", `with a key that is not JSON, poke answered ${String(notJson)}`)
}).pipe(Effect.provide(ShemProvider.host(day1, fwd5 as never).pipe(Layer.provideMerge(ShemProvider.memory)))) as never)

void Http

Effect.runPromise(Effect.gen(function* () {
  yield* adv91("memory", memEnv1 as never)
  yield* adv92("memory", memEnv2 as never)
  yield* adv93
  yield* adv94
  yield* adv95
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
