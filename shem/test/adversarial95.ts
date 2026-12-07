/**
 * Adversarial regressions, pass 95: each check is a bug an adversarial read
 * found (each failed before its fix). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, Http, ShemProvider } from "../src/shem/index.js"
import { fromJson, toJson } from "../src/shem/internal/json.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "30 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV95-1
// Found by the arrivals property suite (seed pass95-26204, SHEM_PROPERTY_RUNS=300): "Http.provider in front of
// Http.handler", "a native harness's tools", "Fn.toolkit's handlers" and "Mcp.serve, then Mcp.tools" each failed with
// argument Schema.Union([Struct({ f0: optional(String) }), Struct({ f0: optional(Undefined), f1: String })]) = { f1: "" }:
// the implementation received {}, memory's direct call { f1: "" }.
// The guide says values cross the wire "as their Schema's JSON, exactly", listing -0 and inner brands as the only
// limits, and `checkJson` refuses the Schemas it knows cannot. But a union of structs whose earlier member accepts a
// later member's values (no literal discriminant; Effect's structs ignore excess keys) is neither refused nor carried:
// `toJson`/`fromJson` (internal/json.ts) use Effect's default parse options, so encoding and decoding both take the
// first member that fits and strip the keys it does not declare. Here `{ b: "x" }` arrives as `{}` over HTTP, while
// memory's direct call (and an actor method's client call) receive `{ b: "x" }`.
const U = Schema.Union([Schema.Struct({ a: Schema.optional(Schema.String) }), Schema.Struct({ b: Schema.String })])
const adv1 = Effect.gen(function* () {
  let F: Fn.Fn<any>, M: any
  try {
    F = Fn.define("adv95u", { argument: U, result: Schema.String }) as never
    M = Actor.define("adv95um", { methods: { m: { argument: U, result: Schema.String } } })
  } catch { return }   // refused when defined: fixed
  const f = (Fn.implement as any)(F)((v: unknown) => Effect.succeed(JSON.stringify(v)))
  const m = Actor.implement(M)({ methods: { m: ({ argument, succeed }: any) => [succeed(JSON.stringify(argument))] } } as never)
  const env = Layer.mergeAll(f as never, ShemProvider.host(m as never)).pipe(Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<any>
  const direct = yield* Effect.gen(function* () { return yield* (yield* Fn.client(F as never) as any)({ b: "x" }) as Effect.Effect<string> }).pipe(Effect.provide(env))
  const handle = yield* Effect.provide(Http.handler(F as never, M as never) as Effect.Effect<(r: Request) => Promise<Response>>, yield* Layer.build(env))
  const client = ShemProvider.remote({ functions: [F], actors: [M] } as never).pipe(Layer.provideMerge(
    Http.provider("http://shem.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never })))
  const [viaFn, viaMethod] = yield* Effect.gen(function* () {
    const e = yield* Fn.client(F as never) as any
    const c = yield* (Actor.client(M) as any)()
    return [yield* e({ b: "x" }) as Effect.Effect<string>, yield* c.m({ b: "x" }) as Effect.Effect<string>] as const
  }).pipe(Effect.provide(client as never)) as Effect.Effect<readonly [string, string]>
  assert.equal(direct, JSON.stringify({ b: "x" }), "the control: memory's direct call receives the value")
  assert.deepEqual([viaFn, viaMethod], [direct, direct], `over HTTP the function received ${viaFn} and the method ${viaMethod}, memory's direct call ${direct}`)
}).pipe(Effect.scoped) as Effect.Effect<void, unknown, never>

// ADV95-2 (ADV95-1's fix keeps what the defaults did elsewhere): a struct's unknown keys are still dropped, and a value
// no member of such a union takes whole is read as before (by the first member that fits, its unknown keys dropped).
const adv2 = Effect.sync(() => {
  const S = Schema.Struct({ a: Schema.String })
  assert.deepEqual(fromJson(S, { a: "x", extra: 1 }), { a: "x" }, "a struct's unknown key was not dropped")
  assert.deepEqual(toJson(S, { a: "x", extra: 1 }), { a: "x" })
  assert.deepEqual(fromJson(U, { b: "x", extra: 1 }), {}, "a value no member takes whole was read otherwise than before")
  assert.deepEqual(fromJson(U, { a: "y", b: "x" }), { a: "y" })
  assert.deepEqual(fromJson(U, { a: "y" }), { a: "y" })
  assert.deepEqual([fromJson(U, { b: "x" }), toJson(U, { b: "x" })], [{ b: "x" }, { b: "x" }])
})

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV95-1 a union whose earlier struct member accepts a later member's value crosses HTTP exactly, or is refused when defined ({ b } arrived as {})", adv1)
  yield* check("ADV95-2 a struct's unknown keys, and a union value no member takes whole, are read as before", adv2)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
