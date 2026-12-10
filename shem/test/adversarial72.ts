/**
 * Adversarial regressions, pass 72: each check is a bug an adversarial read
 * found (it failed before its fix; decision 255). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, Http, ShemProvider, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV72-1
// A `Call.many` request named by its caller (`call(child, argument, { key })`, "so its outcome can be matched",
// node.ts `CallOptions`) keeps that key: `children.c[key]` holds it and `done.c` hears `input.key`. Every string is
// a key (a model's tool-call id, a user's name), but the empty one is dropped as if none were given: node.ts `ops.call`
// keeps `options.key` only when truthy, and engine.ts `outputs` keeps a `Call`'s key only when truthy, so the host
// keys the request by its handle (`keyIn = o.key ?? handle`). Its outcome then arrives under a generated key, and a
// second call with key "" does not replace the first (two run). A mode's "" key (`enter(c, "")`) is kept.
const Echo72 = Fn.define("echo72r", { argument: { n: Schema.Number }, result: Schema.Number })
const echo72 = Fn.implement(Echo72)(({ n }) => Effect.succeed(n))
const Keyed = Actor.define("keyed72r", { methods: { go: { argument: { key: Schema.String }, result: Schema.String } } })
const keyed = Actor.implement(Keyed)({
  methods: {
    go: Method.implement(Keyed.methods.go)({
      calls: { c: Call.many(Echo72) },
      on: {
        start: ({ argument: state, request }) => [request.c({ n: 1 }, { key: state.key })],
        response: { c: ({ response, key, succeed }) => [succeed(key)] }
      }
    })
  }
})
const adv1 = check("ADV72-1 a Call.many request keeps the key its caller named, the empty one included", Effect.gen(function* () {
  const got = yield* Effect.gen(function* () {
    const c = Actor.client(Keyed)()
    return { x: yield* c.go({ key: "x" }), empty: yield* c.go({ key: "" }) }
  }).pipe(Effect.provide(ShemProvider.host(keyed).pipe(Layer.provide(echo72), Layer.provideMerge(ShemProvider.memory))))
  assert.deepEqual(got, { x: "x", empty: "" })
}) as never)

// ---------------------------------------------------------------- ADV72-2
// (Found by the type pass.) A one-turn method whose result has a void member (`number | void`, `null | void`) may
// be ended with `succeed()`, no argument, as the types read it (a parameter whose type has a void member may be left
// out), but it did not end by itself as `void | undefined` does (decision 254): it ended as a defect.
const M72 = Actor.define("m72r", { methods: {
  vnum: { argument: { n: Schema.Number }, result: Schema.Union([Schema.Number, Schema.Void]) },
  vnull: { argument: { n: Schema.Number }, result: Schema.Union([Schema.Null, Schema.Void]) },
  total: { result: Schema.Number } } })
const m72 = Actor.implement(M72)({ state: Schema.Number, methods: {
  vnum: ({ state, argument }) => ({ state: state + argument.n }),
  vnull: ({ state, argument }) => ({ state: state + argument.n }),
  total: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) } })
const adv2 = check("ADV72-2 a method whose result has a void member ends by itself, as succeed() may be called with none", Effect.gen(function* () {
  const total = yield* Effect.gen(function* () {
    const c = Actor.client(M72)()
    yield* c.vnum({ n: 1 })
    yield* c.vnull({ n: 2 })
    return yield* c.total()
  }).pipe(Effect.provide(ShemProvider.host(m72).pipe(Layer.provideMerge(ShemProvider.memory))))
  assert.equal(total, 3)
}) as never)

// ---------------------------------------------------------------- ADV72-3
// (Found by the type pass.) An argument with a void member (`number | void`) may be left out by a call
// (`c.vnum()`), but over HTTP a call with no body was refused (400), where the guide says no body is no argument.
const A72 = Actor.define("a72r", { methods: { vnum: { argument: Schema.Union([Schema.Number, Schema.Void]), result: Schema.String } } })
const a72 = Actor.implement(A72)({ methods: { vnum: ({ argument, succeed }) => [succeed(String(argument))] } })
const F72 = Fn.define("f72r", { argument: Schema.Union([Schema.Number, Schema.Void]), result: Schema.String })
const f72 = Fn.implement(F72)((a) => Effect.succeed(String(a)))
const adv3 = check("ADV72-3 an argument with a void member may be sent as no body, as a call may leave it out", Effect.gen(function* () {
  const statuses = yield* Effect.gen(function* () {
    const handle = yield* Http.handler(A72, F72)
    const status = (path: string) => Effect.promise(() => handle(new Request(`http://shem${path}`, { method: "POST" })).then((r) => r.status))
    return { actor: yield* status("/a72r/arg%3A/vnum"), fn: yield* status("/fn/f72r") }
  }).pipe(Effect.provide(ShemProvider.host(a72).pipe(Layer.provideMerge(f72), Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<{ actor: number; fn: number }>
  assert.deepEqual(statuses, { actor: 200, fn: 200 })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
  yield* adv3
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
