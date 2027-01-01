// Ticket 512 on Golem: the ShemHttp router's `GET /<actor>?permissions` answers the static graph of the implementation
// it hosts (`Actor.permissions`) as Http.handler answers it on memory for the same implementations (src/app.ts's graphy
// and counter, as they are there; decision 391: the same status, headers and bytes), and as `permissionsBody` gives
// it; empty lists for a type calling nothing, 404 for an unknown type; 401 without the token or with another
// (src/main.ts: a bearer token); reading it asks no agent, so an actor made by a call keeps its turn and state and a
// key never called stays unmade. Run by test.sh: node scripts/permissions.mjs <run>. Prints `ok - <name>` or `not ok -
// <name>: ...`; exits non-zero on a failure. Every request and process bounded (scripts/inspection-checks.mjs).
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Call, Fn, Http, Mode, ShemProvider, Timer } from "shem"
import { permissionsBody } from "shem/provider"
import { check, checks, get, getAnon, request, token, withToken } from "./inspection-checks.mjs"

const run = Number(process.argv[2] ?? Date.now())
// (src/app.ts's definitions and implementations, as they are there; price's retry policy is Golem's and left out)
const Price = Fn.define("price", { description: "Price an item", argument: { item: Schema.String }, result: Schema.Number })
const price = Fn.implement(Price)(({ item }) => Effect.succeed(item.length))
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
const Graphy = Actor.define("graphy", { make: { run: Schema.Number }, methods: { go: {} } })
const graphy = Actor.implement(Graphy)({
  calls: { make: Call.one(Actor.create(Counter)), nap: Call.one(Timer.Sleep) },
  modes: {
    idle: Schema.Number,
    asking: Counter.methods.next,
    pricing: Mode.make({ modes: { quiet: Schema.Number, quoting: Price }, on: { start: ({ enter }) => [enter("quiet", 0)] } })
  },
  methods: { go: ({ enter, succeed }) => [enter("pricing"), succeed()] },
  on: { start: ({ enter }) => [enter("idle", 0)] }
})

const scope = Effect.runSync(Scope.make())
const env = Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(graphy)).pipe(Layer.provide(price), Layer.provideMerge(ShemProvider.memory))
const context = await Effect.runPromise(Layer.buildWithScope(env, scope))
const handle = await Effect.runPromise(Effect.provideContext(Http.handler(Counter, Graphy, { inspection: Http.bearer({ token }) }), context))
const local = (path) => handle(new Request(`http://shem${path}`, { headers: { authorization: `Bearer ${token}` } }))
const answer = async (r) => ({ status: r.status, cache: r.headers.get("cache-control"), type: (r.headers.get("content-type") ?? "").split(";")[0], text: await r.text() })

checks(async () => {
await check("golem-permissions-route", async () => {
  for (const path of ["/graphy?permissions", "/counter?permissions", "/nosuch?permissions"])
    assert.deepEqual(await answer(await get(path)), await answer(await local(path)), `${path}: as Http.handler on memory answers it`)
  const body = JSON.parse((await answer(await get("/graphy?permissions"))).text)
  assert.deepEqual(body, permissionsBody(graphy))
  assert.deepEqual(body, { actor: "graphy", functions: ["price"], calls: ["counter"], creates: ["counter"], core: ["shem.sleep"] })
  assert.deepEqual(JSON.parse((await answer(await get("/counter?permissions"))).text), { actor: "counter", functions: [], calls: [], creates: [], core: [] })
  assert.equal((await get("/nosuch?permissions")).status, 404)
})
await check("golem-permissions-gate", async () => {
  for (const path of ["/graphy?permissions", "/nosuch?permissions"]) {
    assert.equal((await getAnon(path)).status, 401, `${path} without credentials`)
    assert.equal((await withToken(path, "wrong")).status, 401, `${path} with another token`)
  }
})
await check("golem-permissions-reads-only", async () => {
  // (this run's own graphy, made by a call; and a key never called, which reading makes no agent for)
  const made = encodeURIComponent(`arg:${JSON.stringify({ run: run * 10 + 512 })}`)
  const never = encodeURIComponent(`arg:${JSON.stringify({ run: -(run * 10 + 512) })}`)
  assert.equal((await request(`/graphy/${made}/go`, { method: "POST" })).status, 200)
  const seen = await answer(await get(`/graphy/${made}`))
  assert.equal(seen.status, 200, seen.text)
  assert.equal((await get(`/graphy/${never}`)).status, 404)
  for (let i = 0; i < 3; i++) await (await get("/graphy?permissions")).text()
  assert.deepEqual(await answer(await get(`/graphy/${made}`)), seen, "its turn and state unchanged")
  assert.equal((await get(`/graphy/${never}`)).status, 404, "a key never called is still unmade")
})
await Effect.runPromise(Scope.close(scope, Exit.void))
})
