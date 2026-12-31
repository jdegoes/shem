// Ticket 459 on Golem: the ShemHttp router's `GET /<actor>?methods` answers an actor type's methods and their JSON
// Schemas from the definitions it serves, as Http.handler answers it on memory for the same definitions (src/app.ts's
// counter and ticker, as they are there; decision 391: the same status, headers and bytes), and as `methodsBody` gives
// it for src/app.ts's voidarg (an argument of null or nothing); 404 for an unknown type, as Http.handler says it; 401
// without the token or with another (src/main.ts: a bearer token); reading it asks no agent, so an actor made by a
// call keeps its turn and state and a key never called stays unmade; and `shem methods --url` prints the methods.
// Run by test.sh: node scripts/methods.mjs <run>. Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a
// failure. Every request and process bounded (scripts/inspection-checks.mjs).
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Http, Method, ShemProvider } from "shem"
import { methodsBody } from "shem/provider"
import { base, check, checks, get, getAnon, request, runShem, token, withToken } from "./inspection-checks.mjs"

const run = Number(process.argv[2] ?? Date.now())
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
const Voidarg = Actor.define("voidarg", { make: { run: Schema.Number }, methods: { nv: { argument: Schema.Union([Schema.Null, Schema.Void]), result: Schema.String } } })

const scope = Effect.runSync(Scope.make())
const env = Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(ticker)).pipe(Layer.provideMerge(ShemProvider.memory))
const context = await Effect.runPromise(Layer.buildWithScope(env, scope))
const handle = await Effect.runPromise(Effect.provideContext(Http.handler(Counter, Ticker, { inspection: Http.bearer({ token }) }), context))
const local = (path) => handle(new Request(`http://shem${path}`, { headers: { authorization: `Bearer ${token}` } }))
const answer = async (r) => ({ status: r.status, cache: r.headers.get("cache-control"), type: (r.headers.get("content-type") ?? "").split(";")[0], text: await r.text() })

checks(async () => {
await check("golem-methods-route", async () => {
  for (const path of ["/counter?methods", "/ticker?methods", "/nosuch?methods"])
    assert.deepEqual(await answer(await get(path)), await answer(await local(path)), `${path}: as Http.handler on memory answers it`)
  assert.deepEqual(JSON.parse((await answer(await get("/counter?methods"))).text), methodsBody(Counter))
  const voidarg = await answer(await get("/voidarg?methods"))
  assert.deepEqual([voidarg.status, voidarg.cache, JSON.parse(voidarg.text)], [200, "no-store", methodsBody(Voidarg)])
  assert.equal((await get("/nosuch?methods")).status, 404)
})
await check("golem-methods-gate", async () => {
  for (const path of ["/counter?methods", "/nosuch?methods"]) {
    assert.equal((await getAnon(path)).status, 401, `${path} without credentials`)
    assert.equal((await withToken(path, "wrong")).status, 401, `${path} with another token`)
  }
})
await check("golem-methods-reads-only", async () => {
  // (this run's own counter, made by a call; and a key never called, which inspecting makes no agent for)
  const made = encodeURIComponent(`arg:${JSON.stringify({ start: run * 10 + 459 })}`)
  const never = encodeURIComponent(`arg:${JSON.stringify({ start: -(run * 10 + 459) })}`)
  assert.equal((await request(`/counter/${made}/next`, { method: "POST" })).status, 200)
  const seen = await answer(await get(`/counter/${made}`))
  assert.equal(seen.status, 200, seen.text)
  assert.equal((await get(`/counter/${never}`)).status, 404)
  for (let i = 0; i < 3; i++) await (await get("/counter?methods")).text()
  assert.deepEqual(await answer(await get(`/counter/${made}`)), seen, "its turn and state unchanged")
  assert.equal((await get(`/counter/${never}`)).status, 404, "a key never called is still unmade")
})
await check("golem-methods-cli", async () => {
  const r = await runShem(["methods", "counter", "--url", base, "--header", `Authorization: Bearer ${token}`])
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(r.stdout.split("\n").filter((l) => l !== ""), ["next -> number", "add { by: number } -> number"])
})
await Effect.runPromise(Scope.close(scope, Exit.void))
})
