/**
 * Adversarial regressions, pass 33: each check is a bug an adversarial read
 * found (it failed before its fix; decision 215). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Option, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Fn, Http, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV33-1
// A function served at `POST /fn/<name>` whose implementation answers a value its Schema refuses (a string
// for a `Schema.Number` result, an error outside its error Schema). Every provider's executor treats that as
// the implementation's defect (execute.ts `executeCall`: the encode throws inside the call's Effect, the
// defect is reported and the call ends interrupted), and the guide says a defect is a 500. `Http.handler`
// encodes the outcome outside any Effect (Http.ts: `json(200, encode(m.schemas.result, exit.value) ?? null)`
// and `endOf`'s `encode(m.schemas.error, error.value)`), so the encode throws out of the async handler: the
// handler's promise rejects instead of answering a Response. For a streaming function the last line's
// encode (`line({ result: encode(...) })`) throws inside the ReadableStream's `start`: the body errors with
// no end line. Since ticket 118's F1 (decisions 636 and 391) such an outcome is a crash of the call on every path,
// the handler's own encoding included: reported, and the call ends interrupted (409, or an interrupted last line),
// where the handler answered 500 before.
const Bad1 = Fn.define("bad331", { argument: { n: Schema.Number }, result: Schema.Number, error: Schema.Literal("bad") })
const bad1 = Fn.implement(Bad1)(((a: { n: number }) => a.n === 0 ? Effect.succeed("not a number") : Effect.fail("worse")) as never)
const Stream1 = Fn.define("stream331", { emits: Schema.String, result: Schema.Number })
const stream1 = Fn.implement(Stream1)((() => Ch.fromIterable((function* () { yield "a"; return "not a number" })())) as never)
const adv331 = check("ADV33-1 Http.handler POST /fn/<name>: an outcome its Schema refuses is a crash (409, or an interrupted last line), not a rejected handler or a broken stream", Effect.gen(function* () {
  const handle = yield* (Http.handler(Bad1, Stream1) as unknown as Effect.Effect<Http.Handler>)
  const answer = (path: string, body?: unknown) => Effect.promise(async () => {
    try {
      const r = await handle(new Request(`http://shem/fn/${path}`, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))
      try { const text = await r.text(); return { status: r.status, last: text.trim().split("\n").pop() ?? "" } }
      catch (e) { return { status: r.status, last: `the body errored: ${String(e).slice(0, 60)}` } }
    } catch (e) { return `the handler rejected: ${String(e).slice(0, 60)}` }
  })
  const result = yield* answer("bad331", { n: 0 })
  const error = yield* answer("bad331", { n: 1 })
  const streamed = yield* answer("stream331")
  assert.deepEqual({ result, error, streamed: typeof streamed === "string" ? streamed : streamed.last }, {
    result: { status: 409, last: JSON.stringify({ interrupted: true }) },
    error: { status: 409, last: JSON.stringify({ interrupted: true }) },
    streamed: JSON.stringify({ interrupted: true })
  })
}).pipe(Effect.provide(Layer.mergeAll(bad1, stream1).pipe(Layer.provideMerge(ShemProvider.memory)))) as never)

// ---------------------------------------------------------------- ADV33-2
// The registry's dynamic call (`ShemProvider.registry`, then `call(name, json)`) of a registered
// function answering a value its Schema refuses. Its type is `Effect<Json, DynamicError>`, and `settle`
// (registry.ts) says a defect ends the call as `Interrupted` (logged). But `settle` encodes the outcome with
// `encode(d.schemas.result, exit.value)` / `encode(d.schemas.error, error)` (`Schema.encodeSync`) inside
// `Effect.succeed(...)` / `Effect.fail(...)` arguments, so the encode throws out of the `flatMap`: the call
// dies, outside its declared error channel, where every executor reports a defect and interrupts.
const Bad2 = Fn.define("bad332", { argument: { n: Schema.Number }, result: Schema.Number, error: Schema.Literal("bad") })
const bad2 = Fn.implement(Bad2)(((a: { n: number }) => a.n === 0 ? Effect.succeed("not a number") : Effect.fail("worse")) as never)
const adv332 = check("ADV33-2 registry call: an outcome its Schema refuses ends the call Interrupted (a DynamicError), not a die", Effect.gen(function* () {
  const registry = yield* ShemProvider.registry
  const outcome = (n: number) => Effect.map(Effect.exit(registry.call("bad332", { n })), (e) =>
    Exit.isSuccess(e) ? e.value : Option.match(Exit.findErrorOption(e), { onNone: () => (Exit.hasDies(e) ? "died" : "interrupted"), onSome: (x) => x }))
  assert.deepEqual({ result: yield* outcome(0), error: yield* outcome(1) }, { result: { _tag: "Interrupted" }, error: { _tag: "Interrupted" } })
}).pipe(Effect.provide(ShemProvider.register(Bad2).pipe(Layer.provide(bad2), Layer.provideMerge(ShemProvider.memory)))) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv331
  yield* adv332
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
