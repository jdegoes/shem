/**
 * Ticket 66, Cluster's part: a runner's HTTP port (`host({ http: { port, inspection } })`) answers `GET /<actor>/<key>`,
 * one actor read from the SQLite store every runner shares (so any runner answers for every actor), behind the
 * inspection gate (decision 496): 403 without a verifier, 401 for what it refuses. The same calls give the same state,
 * mode and calls as memory's `inspect` (the documents compared but for `outbox`, which Cluster answers from its stored
 * outbox, and `timers`); an actor never created is 404 and inspecting it creates nothing; inspecting changes no row.
 * Two real socket runners in this process on one SQLite file; the calls through the first, the reads through the
 * second. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Http, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "90 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket66-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(20)

const Counter = Actor.define("t66counter", { make: { start: Schema.Number }, methods: { add: { argument: { by: Schema.Number }, result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Struct({ n: Schema.Number }),
  on: { start: ({ argument: { start } }) => ({ state: { n: start } }) },
  methods: { add: ({ state, argument, succeed }) => ({ state: { n: state.n + argument.by }, do: [succeed(state.n + argument.by)] }) }
})
const Desk = Actor.define("t66desk", { methods: { count: { argument: { n: Schema.Number }, result: Schema.Number } } })
const desk = Actor.implement(Desk)({
  state: Schema.Struct({ log: Schema.Array(Schema.String) }),
  modes: { idle: Schema.Void, counting: Schema.Number },
  on: { start: ({ enter }) => ({ state: { log: [] }, do: [enter("idle")] }) },
  methods: { count: ({ state, argument, enter, succeed }) => ({ state: { log: [...state.log, "counted"] }, do: [enter("counting", argument.n), succeed(argument.n)] }) }
})

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const file = join(dir, "t66.db")
  const hosting = { actors: [counter, desk], sqlite: file }
  const [httpA, httpB] = [base + 1, base + 2]
  yield* Layer.buildWithScope(ShemCluster.host({ ...hosting, runner: { port: base }, http: { port: httpA } }) as never, scope)
  yield* Layer.buildWithScope(ShemCluster.host({ ...hosting, runner: { port: base + 10 }, http: { port: httpB, inspection: Http.bearer({ token: "t66" }) } }) as never, scope)
  const req = (port: number, path: string, init: RequestInit = {}) => Effect.promise(() => fetch(`http://127.0.0.1:${port}${path}`, init).then(async (r) => ({ status: r.status, text: await r.text(), cache: r.headers.get("cache-control") })))
  // (a request with no credentials, by construction: built with no headers, checked to carry no Authorization)
  const reqAnon = (port: number, path: string) => {
    const request = new Request(`http://127.0.0.1:${port}${path}`)
    assert.equal(request.headers.has("authorization"), false, `reqAnon(${path}) carries an Authorization header`)
    return Effect.promise(() => fetch(request).then(async (r) => ({ status: r.status, text: await r.text(), cache: r.headers.get("cache-control") })))
  }
  const arg = (o: unknown) => encodeURIComponent(`arg:${JSON.stringify(o)}`)
  const auth = { headers: { authorization: "Bearer t66" } }
  // (the same calls on memory, whose provider's inspect is the reference)
  const memory = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(desk)).pipe(Layer.provideMerge(ShemProvider.memory)) as never, scope)
  const onMemory = <A>(e: Effect.Effect<A, unknown, any>) => Effect.provide(e, memory as never) as Effect.Effect<A, unknown>
  for (const by of [2, 2]) {
    assert.equal((yield* req(httpA, `/t66counter/${arg({ start: 0 })}/add`, { method: "POST", body: JSON.stringify({ by }) })).status, 200)
    yield* onMemory(Actor.client(Counter)({ start: 0 }).add({ by }))
  }
  assert.equal((yield* req(httpA, `/t66desk/${encodeURIComponent("arg:")}/count`, { method: "POST", body: JSON.stringify({ n: 21 }) })).status, 200)
  yield* onMemory(Actor.client(Desk)().count({ n: 21 }))
  // (the actors' rows, once the turns' sends have left them: what inspecting must leave as it is)
  const rows = () => { const d = new DatabaseSync(file, { readOnly: true }); const r = JSON.stringify(d.prepare("select id, snapshot, created, active from shem_actors where id like 't66%' order by id").all()); d.close(); return r }
  let before = rows()
  for (let i = 0; i < 100; i++) { yield* Effect.sleep("100 millis"); const now = rows(); if (now === before && !now.includes('\\"out\\":[{')) break; before = now }

  // (the gate: the first runner, without a verifier, 403; the second refuses no token and a wrong one)
  const off = yield* reqAnon(httpA, `/t66counter/${arg({ start: 0 })}`)
  assert.deepEqual([off.status, JSON.parse(off.text)], [403, { error: "inspection is not enabled on this server" }])
  assert.equal((yield* reqAnon(httpB, `/t66counter/${arg({ start: 0 })}`)).status, 401)
  assert.equal((yield* req(httpB, `/t66counter/${arg({ start: 0 })}`, { headers: { authorization: "Bearer nope" } })).status, 401)
  const got = yield* req(httpB, `/t66counter/${arg({ start: 0 })}`, auth)
  assert.equal(got.status, 200, got.text)
  assert.equal(got.cache, "no-store")
  const doc = JSON.parse(got.text) as Record<string, unknown>
  assert.deepEqual(doc.state, { n: 4 })
  const deskDoc = JSON.parse((yield* req(httpB, `/t66desk/${encodeURIComponent("arg:")}`, auth)).text) as Record<string, unknown>
  assert.deepEqual(deskDoc.mode, { name: "counting", state: 21, mode: null })
  // (the same as memory's, but outbox and timers)
  const memoryDoc = (actor: string, key: string) => onMemory(Effect.flatMap(Effect.service(ShemProvider.ShemProvider), (p) => p.inspect!(actor, key)))
  const parts = (d: unknown) => { const { state, mode, calls, serving, readable, turn, actor, key } = d as Record<string, unknown>; return { state, mode, calls, serving, readable, turn, actor, key } }
  assert.deepEqual(parts(doc), parts(yield* memoryDoc("t66counter", 'arg:{"start":0}')), "the counter, as memory shows it")
  assert.deepEqual(parts(deskDoc), parts(yield* memoryDoc("t66desk", "arg:")), "the desk, as memory shows it")
  // (inspecting twice shows the same; an actor never created is 404, and stays so)
  assert.equal((yield* req(httpB, `/t66counter/${arg({ start: 0 })}`, auth)).text, got.text)
  for (let i = 0; i < 2; i++) {
    const missing = yield* req(httpB, `/t66counter/${arg({ start: 9 })}`, auth)
    assert.deepEqual([missing.status, JSON.parse(missing.text)], [404, { error: `no actor "t66counter" with key ${JSON.stringify('arg:{"start":9}')}` }])
  }
  assert.equal((yield* req(httpB, `/t66counter/${encodeURIComponent("create:nope")}`, auth)).status, 404)
  assert.equal((yield* req(httpB, `/t66counter/${encodeURIComponent('arg:"x"')}`, auth)).status, 400)
  assert.equal((yield* req(httpB, `/nosuch/${encodeURIComponent("arg:")}`, auth)).status, 404)
  assert.equal(rows(), before, "inspecting changed no row")
  yield* Scope.close(scope, Exit.void)
})
await Effect.runPromise(check("T66-CL1 a runner's http with an inspection verifier shows an actor made through another runner as memory shows it (state, mode, calls, serving, turn); 403 without a verifier, 401 for a refused token; 404 for a key never created, which stays so; no row changed", body as Effect.Effect<void, unknown, never>))
if (failed) process.exit(1)
process.exit(0)
