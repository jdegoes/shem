// Ticket 61: the ShemHttp router answers the OpenAPI document `Http.openApi` writes (the same document for every
// provider) as Http.handler does. Each request is built from the document's examples (code/shem's
// test/properties/openapi-check.ts, `shem/test-properties/openapi`), sent to the router and to Http.handler over the
// same definitions and implementations (src/app.ts's counter, ticker and fntick) on memory in this process; each
// answer must have a status the operation lists and a body its schema accepts, and the two answers must be the same:
// a method's call, submit and attach, a creation, a stream, a function that streams, a triggered call, a 400 and a 404.
// Run by test.sh: node scripts/openapi.mjs <run>. Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure.
import { need } from "./env.mjs"
import assert from "node:assert/strict"
import { Cause, Effect, Exit, Layer, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Http, Method, ShemProvider } from "shem"
import { normalized, openApiChecks } from "shem/test-properties/openapi"
import { followLog, ownSignal } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"
// (router requests bounded net of Golem's creation of their own agents: ticket 494, scripts/route-own.mjs)
followLog()

const run = Number(process.argv[2])
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
// (src/app.ts's definitions and implementations, as they are there)
const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: { next: { result: Schema.Number }, add: { argument: { by: Schema.Number }, result: Schema.Number } }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] })
  },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
const Ticker = Actor.define("ticker", { methods: { count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String } } })
const ticker = Actor.implement(Ticker)({
  methods: { count: Method.implement(Ticker.methods.count)({ on: { start: ({ argument: state, emit, succeed }) => [...Array.from({ length: state.to }, (_, i) => emit(i + 1)), succeed("done")] } }) }
})
const FnTick = Fn.define("fntick", { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String })
const fnTick = Fn.implement(FnTick)(({ to }) => Ch.fromTransform(() => Effect.sync(() => {
  let i = 0
  return Effect.suspend(() => i >= to ? Cause.done("done") : Effect.succeed(++i))
})))
const definitions = [Counter, Ticker, FnTick]

const scope = Effect.runSync(Scope.make())
const env = Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(ticker), fnTick).pipe(Layer.provideMerge(ShemProvider.memory))
const context = await Effect.runPromise(Layer.buildWithScope(env, scope))
const handle = await Effect.runPromise(Effect.provideContext(Http.handler(...definitions), context))
const router = (s) => fetch(`${base}${s.path}`, { method: "POST", headers: s.headers, signal: ownSignal(30000, routeOwn(`${base}${s.path}`)), ...(s.body !== undefined ? { body: s.body } : {}) })
const local = (s) => handle(new Request(`http://shem${s.path}`, { method: "POST", headers: s.headers, ...(s.body !== undefined ? { body: s.body } : {}) }))

let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
await check("router-openapi", async () => {
  const checks = openApiChecks(Http.openApi(definitions))
  // (this run's own counter, so other checks' calls do not change its answers)
  const keys = { counter: `arg:{"start":${run * 100 + 61}}` }
  const ids = ["counter.create", "counter.next", "counter.add", "counter.next.submit", "counter.next.attach", "ticker.count", "fn.fntick"]
  const there = await checks.exercise(router, ids, keys)
  const here = await checks.exercise(local, ids, keys)
  assert.deepEqual(normalized(there), normalized(here))
  assert.deepEqual(there.map((o) => o.status), [200, 200, 200, 202, 200, 200, 200])
  const cases = [
    ["ticker.count", checks.request("ticker.count", { body: '{"to":2}' })],
    ["fn.fntick", checks.request("fn.fntick", { body: '{"to":2}' })],
    ["counter.add", checks.request("counter.add", { key: keys.counter, headers: { prefer: "respond-async" } })],
    ["counter.add", checks.request("counter.add", { key: keys.counter, body: '{"by":"x"}' })],
    ["counter.add", checks.request("counter.add", { key: "create:never" })],
    ["fn.fntick", checks.request("fn.fntick", { body: '{"to":"x"}' })]
  ]
  for (const [id, sent] of cases) {
    const a = await checks.answer(id, await router(sent)), b = await checks.answer(id, await local(sent))
    assert.deepEqual(a, b, `${id} ${JSON.stringify(sent)}`)
  }
})
await Effect.runPromise(Scope.close(scope, Exit.void))
process.exit(failed ? 1 : 0)
