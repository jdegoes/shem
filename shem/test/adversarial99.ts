/**
 * Adversarial regressions, pass 99: each check is a bug an adversarial read
 * (most found by the grammar-wide JSON property, test/properties/json-grammar.ts)
 * found (each failed before its fix). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Option, Schema, Stream } from "effect"
import * as McpProtocol from "effect/ai/McpProtocol"
import * as McpTest from "effect/ai/McpTest"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Http, Mcp, Model, ShemProvider, TestRuntime } from "../src/shem/index.js"
import { fromJson, jsonCodec, toJson } from "../src/shem/internal/json.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "30 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

/** A value through JSON text and back, as the wire, the store and HTTP carry it. */
const trip = (s: Schema.Top, v: unknown): unknown => fromJson(s, JSON.parse(JSON.stringify(toJson(s, v))))
/** `trip`, failing with the encode's own message. */
const tripOrFail = (what: string, s: Schema.Top, v: unknown): unknown => {
  try { return trip(s, v) } catch (e) { return assert.fail(`${what}: ${String(e).split("\n").slice(0, 2).join(" ")}`) }
}

// ---------------------------------------------------------------- ADV99-1
// An optional key whose type has null and undefined (`Schema.optional(Schema.NullOr(X))`, which is
// `optionalKey(Union([NullOr(X), Undefined]))`) is carried by json.ts's `omitting` (internal/json.ts:68-75), whose
// decoded side is `Schema.optionalKey(Schema.make(typeSide))`: the type side keeps its members' encodings. When a
// member is encoded (a `Schema.Class`, `NumberFromString`, `DateFromString`, a struct with renamed keys), encoding
// runs that member's encoding on the decoded side first, then hands its output to the encoded side, which expects the
// decoded value again: a class instance is encoded as `{ name }` and then refused as "Expected P", so a valid value
// dies with a SchemaError (never written at all). Found by the grammar property.
class Person99 extends Schema.Class<Person99>("Person99")({ name: Schema.String }) {}
const adv1 = Effect.sync(() => {
  const S1 = Schema.Struct({ parent: Schema.optional(Schema.NullOr(Person99)) })
  const back = tripOrFail("an optional nullable class field", S1, { parent: new Person99({ name: "a" }) }) as { parent?: unknown }
  assert.ok(back.parent instanceof Person99, `read back as ${JSON.stringify(back)}`)
  assert.deepEqual(trip(S1, { parent: null }), { parent: null }, "the control: null")
  assert.deepEqual(trip(S1, {}), {}, "the control: left out")
  const S2 = Schema.Struct({ n: Schema.optional(Schema.NullOr(Schema.NumberFromString)) })
  assert.deepEqual(tripOrFail("an optional nullable NumberFromString field", S2, { n: 5 }), { n: 5 })
  const S3 = Schema.Struct({ at: Schema.optionalKey(Schema.NullishOr(Schema.DateFromString)) })
  const at = (tripOrFail("an optional nullish DateFromString key", S3, { at: new Date(0) }) as { at?: unknown }).at
  assert.ok(at instanceof Date && at.getTime() === 0, `read back as ${String(at)}`)
})

// ---------------------------------------------------------------- ADV99-2
// The same root cause in the engine: a child's `Done` message carries its result under an optional key
// (`outcome`, internal/implement.ts:172), so a result whose Schema has null and undefined goes through `omitting`.
// A native harness calling a tool whose result is `NullishOr(SomeClass)` crashed on the tool's answer ("a handler
// crashed: SchemaError: Expected C"), and the prompt's caller heard only an interruption. Found by the grammar
// property's provider paths.
class Answer99 extends Schema.Class<Answer99>("Answer99")({ k: Schema.String }) {}
const adv2 = Effect.gen(function* () {
  const F = Fn.define("adv99nullish", { argument: { x: Schema.String }, result: Schema.NullishOr(Answer99) })
  const f = Fn.implement(F)(() => Effect.succeed(new Answer99({ k: "a" })))
  const scripted = Model.scripted((t) => t.messages.some((m) => m.role === "tool") ? { text: "done" } : { text: "", calls: [{ id: "f", name: F.name, params: { x: "a" } as never }] })
  const env = ShemProvider.host(Harness.native({ tools: [F], workspaceTools: false }) as never).pipe(Layer.provide(Layer.merge(scripted, f)), Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<never>
  const exit = yield* Effect.exit(Effect.gen(function* () {
    const h = (yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })) as unknown as { prompt: (a: unknown) => Ch.Channel<unknown, unknown, { transcript: ReadonlyArray<{ role: string; result?: unknown; failed?: boolean }> }> }
    return yield* Ch.runDrain(h.prompt({ text: "go" }))
  }).pipe(Effect.provide(env)) as Effect.Effect<{ transcript: ReadonlyArray<{ role: string; result?: unknown; failed?: boolean }> }, unknown>)
  assert.ok(Exit.isSuccess(exit), `the prompt ended ${String(Exit.isFailure(exit) ? exit.cause : "")}`)
  const entry = exit.value.transcript.find((e) => e.role === "tool")
  assert.deepEqual(entry?.result, { k: "a" }, `the model heard ${JSON.stringify(entry)}`)
})

// ---------------------------------------------------------------- ADV99-3
// An encoded AST that is a declaration has its type parameters rewritten (internal/json.ts:570, `recur(rewrite)`),
// meant for a `Schema.Class`, whose JSON codec is built from them. But a transformation decoding to any other
// declaration (Effect's `OptionFromNullOr`, `OptionFromOptionalKey`, or a `decodeTo(Schema.Option(...))`) has its
// type side rewritten too: an ambiguous union there (null and undefined) is tagged, so the type side itself encodes
// undefined as `{"$undefined":true}` before the transformation, and the encoded side refuses that object: a valid
// value dies with "Expected undefined | string | null". Found by the grammar property.
const adv3 = Effect.sync(() => {
  const S1 = Schema.OptionFromNullOr(Schema.Array(Schema.NullishOr(Schema.String)))
  const a = tripOrFail("OptionFromNullOr(Array(NullishOr(String)))", S1, Option.some([undefined, null, "x"]))
  assert.deepEqual(a, Option.some([undefined, null, "x"]))
  const S2 = Schema.Struct({ a: Schema.OptionFromOptionalKey(Schema.NullishOr(Schema.String)) })
  const b = tripOrFail("Struct({ a: OptionFromOptionalKey(NullishOr(String)) })", S2, { a: Option.some(undefined) }) as { a: Option.Option<unknown> }
  assert.ok(Option.isSome(b.a) && b.a.value === undefined, `read back as ${JSON.stringify(b)}`)
  assert.deepEqual(trip(S2, { a: Option.some(null) }), { a: Option.some(null) }, "the control: Some(null)")
})

// ---------------------------------------------------------------- ADV99-4
// A recursive union of structs no literal key tells apart (`Union([Struct({ a? }), Struct({ kids: Array(R) })])`)
// is rewritten with exact forms (decision 278, internal/json.ts:351 `exactForms`, :319 `exactDeep`). `exactDeep`
// memoizes by its input, and the exact forms it builds sit in the rewritten union its own suspensions return to; so
// each lap applies `exactDeep` to its previous output, building new AST nodes without end (distinct suspensions grow
// with depth: 5, 14, 42). Encoding still works lazily, but Effect's JSON Schema of the codec overflows the stack:
// `wrapsValue` (internal/tools.ts:178) needs it, so such an argument made `Fn.toolkit`, a harness's tools and
// `Mcp.serve` die with "Maximum call stack size exceeded". So with a declaration beside (`plainFirst`). Found by the
// grammar property's provider paths.
const adv4 = Effect.gen(function* () {
  let Tree: Schema.Top
  Tree = Schema.Union([Schema.Struct({ a: Schema.optional(Schema.String) }), Schema.Struct({ kids: Schema.Array(Schema.suspend((): Schema.Codec<unknown> => Tree as never)) })])
  let Mixed: Schema.Top
  Mixed = Schema.Union([Schema.String, Schema.Date, Schema.Struct({ kids: Schema.Array(Schema.suspend((): Schema.Codec<unknown> => Mixed as never)) })])
  for (const [name, s] of [["an untagged struct tree", Tree], ["a struct tree beside a Date", Mixed]] as const) {
    try { Schema.toJsonSchemaDocument(jsonCodec(s) as never) } catch (e) { assert.fail(`${name}: the JSON Schema of its codec: ${String(e).split("\n")[0]}`) }
  }
  const F = Fn.define("adv99tree", { argument: Tree as never, result: Schema.String })
  const f = Fn.implement(F)((() => Effect.succeed("ok")) as never)
  const ctx = yield* Layer.build(Layer.provideMerge(f, ShemProvider.memory) as Layer.Layer<never>)
  const got = yield* Effect.exit(Effect.gen(function* () {
    const tk = Fn.toolkit(F as never)
    const hctx = yield* Layer.build(Layer.provide(tk.handlers as Layer.Layer<never, never, never>, Layer.succeedContext(ctx)) as Layer.Layer<never>)
    const kit = (yield* Effect.provide(tk.toolkit as never as Effect.Effect<{ handle: (n: string, p: unknown) => Effect.Effect<Stream.Stream<{ encodedResult: unknown }>> }>, hctx))
    const st = yield* Effect.provide(kit.handle(F.name, { value: { kids: [{ a: "x" }, { kids: [] }] } }), Layer.mergeAll(Layer.succeedContext(hctx), Layer.succeedContext(ctx)))
    return Array.from(yield* Stream.runCollect(st)).at(-1)?.encodedResult
  }))
  assert.ok(Exit.isSuccess(got), `Fn.toolkit over the tree: ${Exit.isFailure(got) ? String(got.cause).split("\n")[0] : ""}`)
  assert.equal(got.value, "ok")
}).pipe(Effect.scoped) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV99-5
// A `Schema.Class` with no fields encodes (Effect's struct encoding, with nothing to change) to the instance itself,
// so `toJson` and `jsonCodec` (internal/json.ts:720, :739) answer a class instance, not a JSON value. Text paths
// (`JSON.stringify`) hide it, but Effect AI's MCP server checks that a tool's encoded result is JSON, so a function
// returning such an instance (a marker, `Ack`) failed through `Mcp.serve` ("Tool execution failed due to an internal
// server error"; the server logs "Expected JSON value"), so also one nested in a struct or array; and a native
// harness, whose tool-result event declares the result `Schema.Json` (Harness.ts:387), crashed on it, its caller
// hearing an interruption. Found by the grammar property's provider paths.
class Ack99 extends Schema.Class<Ack99>("Ack99")({}) {}
const adv5 = Effect.gen(function* () {
  const F = Fn.define("adv99ack", { argument: { x: Schema.String }, result: Schema.Struct({ acks: Schema.Array(Ack99) }) })
  const f = Fn.implement(F)(() => Effect.succeed({ acks: [new Ack99({})] }))
  const ctx = yield* Layer.build(Layer.provideMerge(f, ShemProvider.memory) as Layer.Layer<never>)
  const mcp = yield* Effect.provide(McpTest.makeClient(Mcp.serve(F as never).pipe(Layer.provide(f)) as never, { protocols: [McpProtocol.v2025_11_25] }), ctx)
  const tools = yield* Mcp.tools(mcp)
  const def = tools.definitions.find((d) => d.name === F.name)!
  const call = (p: unknown) => Effect.provide((Fn.client(def as never) as any)(p) as Effect.Effect<unknown, unknown, any>, tools.layer)
  const exit = yield* Effect.exit(call({ x: "a" }))
  assert.ok(Exit.isSuccess(exit), `the MCP tool failed: ${Exit.isFailure(exit) ? String(exit.cause).split("\n")[0] : ""}`)
  assert.deepEqual(exit.value, { acks: [{}] })
  // (and a native harness, whose tool answer event holds the result as `Schema.Json`: it crashed, "Expected JSON value")
  const scripted = Model.scripted((t) => t.messages.some((m) => m.role === "tool") ? { text: "done" } : { text: "", calls: [{ id: "f", name: F.name, params: { x: "a" } as never }] })
  const env = ShemProvider.host(Harness.native({ tools: [F], workspaceTools: false }) as never).pipe(Layer.provide(Layer.merge(scripted, f)), Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<never>
  const h = yield* Effect.exit(Effect.gen(function* () {
    const harness = (yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })) as unknown as { prompt: (a: unknown) => Ch.Channel<unknown, unknown, { transcript: ReadonlyArray<{ role: string; result?: unknown }> }> }
    return yield* Ch.runDrain(harness.prompt({ text: "go" }))
  }).pipe(Effect.provide(env)) as Effect.Effect<{ transcript: ReadonlyArray<{ role: string; result?: unknown }> }, unknown>)
  assert.ok(Exit.isSuccess(h), `the harness's prompt ended ${String(Exit.isFailure(h) ? h.cause : "")}`)
  assert.deepEqual(h.value.transcript.find((e) => e.role === "tool")?.result, { acks: [{}] })
}).pipe(Effect.scoped) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV99-6
// `Http.provider`'s actor client encodes the argument when the call is made, outside the Effect it returns
// (Http.ts:307, `toJson(m.schemas.argument, argument)` while building the call): a value that does not encode (one
// decision 281 refuses, a Date beside `Schema.String`) throws out of `client.m(v)` itself, so `Effect.exit` or a
// defect handler around the call never sees it. Memory's client, and `Http.provider`'s own function client, return
// an Effect that dies. Found by the grammar property's provider paths.
const adv6 = Effect.gen(function* () {
  const V = Schema.Union([Schema.String, Schema.Date])
  const D = Actor.define("adv99put", { methods: { put: { argument: V, result: Schema.String } } })
  const impl = Actor.implement(D)({ methods: { put: ({ succeed }) => [succeed("ok")] } })
  const ctx = yield* Layer.build(ShemProvider.host(impl).pipe(Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<never>)
  const handle = yield* Effect.provide(Http.handler(D) as Effect.Effect<(r: Request) => Promise<Response>>, ctx)
  const remote = ShemProvider.remote({ actors: [D] } as never).pipe(Layer.provideMerge(Http.provider("http://shem.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never })))
  const rctx = yield* Layer.build(remote as unknown as Layer.Layer<never>)
  const client = (yield* Effect.provide(Actor.client(D)(), rctx)) as unknown as { put: (v: unknown) => Effect.Effect<unknown> }
  let call: Effect.Effect<unknown> | undefined
  try { call = client.put(new Date(0)) } catch (e) { assert.fail(`the call threw when made, not as a defect of its Effect: ${String(e).split("\n")[0]}`) }
  const exit = yield* Effect.exit(Effect.provide(call, rctx))
  assert.ok(Exit.isFailure(exit), "the control: the call fails")
  assert.equal(yield* Effect.provide(client.put("x"), rctx), "ok", "the control: a string")
}).pipe(Effect.scoped) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV99-7
// TestRuntime writes a client's answer to its inbox as `JSON.stringify` of the decoded value
// (internal/runtime.ts:554, and :527 for an element), not as its Schema's JSON: a result holding a bigint
// (`Schema.BigInt`, a record of them) throws "Do not know how to serialize a BigInt" out of `run()`, mid-run, after
// the actor's turn; a `Date` or `Map` is written as Effect's JSON would not (a `Map` as `{}`). Found by the grammar
// property's provider paths.
const adv7 = Effect.sync(() => {
  const D = Actor.define("adv99big", { methods: { big: { result: Schema.BigInt }, when: { result: Schema.ReadonlyMap(Schema.String, Schema.Number) } } })
  const impl = Actor.implement(D)({ methods: { big: ({ succeed }) => [succeed(5n)], when: ({ succeed }) => [succeed(new Map([["a", 1]]))] } })
  const rt = new TestRuntime().register(impl)
  const id = Actor.upsert(D)()
  const h = rt.invoke(id, D.methods.big, undefined)
  try { rt.run() } catch (e) { assert.fail(`run() threw: ${String(e).split("\n")[0]}`) }
  assert.equal(rt.inbox.find((l) => l.startsWith(`${h.id} `)), `${h.id} = ${JSON.stringify(toJson(Schema.BigInt, 5n))}`)
  const m = rt.invoke(id, D.methods.when, undefined)
  rt.run()
  assert.equal(rt.inbox.find((l) => l.startsWith(`${m.id} `)), `${m.id} = ${JSON.stringify(toJson(Schema.ReadonlyMap(Schema.String, Schema.Number), new Map([["a", 1]])))}`)
})

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV99-1 an optional key of null, undefined and an encoded member (a class, NumberFromString) carries its values (encode died with a SchemaError)", adv1)
  yield* check("ADV99-2 a native harness's tool whose result is NullishOr(a class) answers the model (the harness crashed on the Done message)", adv2)
  yield* check("ADV99-3 OptionFromNullOr and OptionFromOptionalKey over null and undefined carry their values (encode died with a SchemaError)", adv3)
  yield* check("ADV99-4 a recursive union of untagged structs has a finite codec: its JSON Schema builds and Fn.toolkit takes it (the stack overflowed)", adv4)
  yield* check("ADV99-5 a Schema.Class with no fields, nested in a tool's result, crosses Mcp.serve and a native harness (it failed, and crashed the harness, as not JSON)", adv5)
  yield* check("ADV99-6 Http.provider's actor client returns a failing Effect for an argument that does not encode (it threw when the call was made)", adv6)
  yield* check("ADV99-7 TestRuntime's inbox writes a result through its Schema's JSON (a bigint result threw out of run())", adv7)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
