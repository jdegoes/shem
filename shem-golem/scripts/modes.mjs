// Ticket 511 on Golem: the ShemHttp router's `GET /<actor>?modes` answers the modes of the implementation it hosts as
// Http.handler answers it on memory for the same implementations (src/app.ts's modey and counter, as they are there;
// decision 391: the same status, headers and bytes), and as `modesBody` gives it; none for a type without modes, 404
// for an unknown type, as Http.handler says it; 401 without the token or with another (src/main.ts: a bearer token);
// reading it asks no agent, so an actor made by a call keeps its turn and state (in a mode the route serves) and a key
// never called stays unmade; and `shem modes --url` prints the modes. Run by test.sh: node scripts/modes.mjs <run>.
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure. Every request and process bounded
// (scripts/inspection-checks.mjs).
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Http, Mode, ShemProvider } from "shem"
import { modesBody } from "shem/provider"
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
const Modey = Actor.define("modey", { make: { run: Schema.Number }, methods: { go: {}, where: { result: Schema.String } } })
const modey = Actor.implement(Modey)({
  modes: {
    idle: Schema.Struct({ items: Schema.optionalKey(Schema.Number) }),
    busy: Mode.make({ modes: { waiting: Schema.Boolean, ready: Schema.Boolean }, on: { start: ({ enter }) => [enter("waiting", false)] } }),
    done: Schema.Void
  },
  next: { busy: "done" },
  methods: { go: ({ enter, succeed }) => [enter("busy"), succeed()], where: ({ mode, succeed }) => [succeed(JSON.stringify(mode ?? null))] },
  on: { start: ({ enter }) => [enter("idle", {})] }
})

const scope = Effect.runSync(Scope.make())
const env = Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(modey)).pipe(Layer.provideMerge(ShemProvider.memory))
const context = await Effect.runPromise(Layer.buildWithScope(env, scope))
const handle = await Effect.runPromise(Effect.provideContext(Http.handler(Counter, Modey, { inspection: Http.bearer({ token }) }), context))
const local = (path) => handle(new Request(`http://shem${path}`, { headers: { authorization: `Bearer ${token}` } }))
const answer = async (r) => ({ status: r.status, cache: r.headers.get("cache-control"), type: (r.headers.get("content-type") ?? "").split(";")[0], text: await r.text() })

checks(async () => {
await check("golem-modes-route", async () => {
  for (const path of ["/modey?modes", "/counter?modes", "/nosuch?modes"])
    assert.deepEqual(await answer(await get(path)), await answer(await local(path)), `${path}: as Http.handler on memory answers it`)
  assert.deepEqual(JSON.parse((await answer(await get("/modey?modes"))).text), modesBody(modey))
  assert.deepEqual(JSON.parse((await answer(await get("/modey?modes"))).text).modes.map((m) => m.name), ["idle", "busy", "done"])
  assert.deepEqual(JSON.parse((await answer(await get("/counter?modes"))).text), { actor: "counter", modes: [] })
  assert.equal((await get("/nosuch?modes")).status, 404)
})
await check("golem-modes-gate", async () => {
  for (const path of ["/modey?modes", "/nosuch?modes"]) {
    assert.equal((await getAnon(path)).status, 401, `${path} without credentials`)
    assert.equal((await withToken(path, "wrong")).status, 401, `${path} with another token`)
  }
})
await check("golem-modes-reads-only", async () => {
  // (this run's own modey, made by a call; and a key never called, which reading makes no agent for)
  const made = encodeURIComponent(`arg:${JSON.stringify({ run: run * 10 + 511 })}`)
  const never = encodeURIComponent(`arg:${JSON.stringify({ run: -(run * 10 + 511) })}`)
  assert.equal((await request(`/modey/${made}/go`, { method: "POST" })).status, 200)
  const seen = await answer(await get(`/modey/${made}`))
  assert.equal(seen.status, 200, seen.text)
  const mode = JSON.parse(seen.text).mode
  assert.deepEqual([mode.name, mode.mode.name], ["busy", "waiting"], "in a mode the route serves")
  assert.equal((await get(`/modey/${never}`)).status, 404)
  for (let i = 0; i < 3; i++) await (await get("/modey?modes")).text()
  assert.deepEqual(await answer(await get(`/modey/${made}`)), seen, "its turn and state unchanged")
  assert.equal((await get(`/modey/${never}`)).status, 404, "a key never called is still unmade")
})
await check("golem-modes-cli", async () => {
  const r = await runShem(["modes", "modey", "--url", base, "--header", `Authorization: Bearer ${token}`])
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(r.stdout.split("\n").filter((l) => l !== ""), ["idle data", "busy machine -> done", "  waiting data", "  ready data", "done data"])
})
await Effect.runPromise(Scope.close(scope, Exit.void))
})
