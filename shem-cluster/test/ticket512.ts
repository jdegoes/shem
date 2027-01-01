/**
 * Ticket 512, Cluster's part: a runner's HTTP port (`host({ http: { port, inspection } })`) answers `GET
 * /<actor>?permissions`, the static graph of the implementation it hosts (`Actor.permissions`: the functions, the
 * actor types it calls and creates, the core capabilities), as Http.handler on memory answers it for the same
 * implementations (decision 391: the same status, headers and body, byte for byte), behind the inspection gate
 * (decision 496): 403 without a verifier, 401 for a refused token; 404 for an unknown type. Reading it makes and
 * changes no actor: the listing stays empty, and an actor made by a call keeps its turn and state. Two real socket
 * runners in this process on one SQLite file. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Call, Fn, Http, Mode, ShemProvider, Timer } from "shem"
import { permissionsBody } from "shem/provider"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "90 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket512-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(20)

// (an order that calls a function from a mode's mode, a payment's method from a mode, creates a shipment and sleeps)
const Card = Fn.define("t512card", { argument: { amount: Schema.Number }, result: Schema.Boolean })
const card = Fn.implement(Card)(({ amount }) => Effect.succeed(amount < 100))
const Payment = Actor.define("t512payment", { methods: { charge: { argument: { amount: Schema.Number }, result: Schema.Boolean } } })
const payment = Actor.implement(Payment)({ methods: { charge: ({ succeed }) => [succeed(true)] } })
const Shipment = Actor.define("t512shipment", { make: { order: Schema.String }, methods: { status: { result: Schema.String } } })
const shipment = Actor.implement(Shipment)({ methods: { status: ({ succeed }) => [succeed("waiting")] } })
const Order = Actor.define("t512order", { make: { id: Schema.String }, methods: { checkout: {} } })
const order = Actor.implement(Order)({
  calls: { ship: Call.one(Actor.create(Shipment)), nap: Call.one(Timer.Sleep) },
  modes: {
    cart: Schema.Number,
    paying: Payment.methods.charge,
    review: Mode.make({ modes: { waiting: Schema.Boolean, checking: Card }, on: { start: ({ enter }) => [enter("waiting", false)] } })
  },
  methods: { checkout: ({ enter, succeed }) => [enter("review"), succeed()] },
  on: { start: ({ enter }) => [enter("cart", 0)] }
})

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosting = { actors: [order, payment, shipment], functions: card, sqlite: join(dir, "t512.db") }
  const [httpA, httpB] = [base + 1, base + 2]
  // (untyped, as in ticket511.ts: its check wants the mode calling t512payment.charge hosted by that name)
  const host = ShemCluster.host as unknown as (o: unknown) => Layer.Layer<never>
  yield* Layer.buildWithScope(host({ ...hosting, runner: { port: base }, http: { port: httpA } }) as never, scope)
  yield* Layer.buildWithScope(host({ ...hosting, runner: { port: base + 10 }, http: { port: httpB, inspection: Http.bearer({ token: "t512" }) } }) as never, scope)
  const req = (port: number, path: string, init: RequestInit = {}) => Effect.promise(() => fetch(`http://127.0.0.1:${port}${path}`, init).then(async (r) => ({ status: r.status, text: await r.text(), cache: r.headers.get("cache-control"), type: r.headers.get("content-type") })))
  const auth = { headers: { authorization: "Bearer t512" } }
  // (Http.handler over the same implementations on memory, in this process: what every provider answers)
  const ctx = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.host(order), ShemProvider.host(payment)).pipe(Layer.provideMerge(Layer.mergeAll(ShemProvider.host(shipment), card)), Layer.provideMerge(ShemProvider.memory)), scope)
  const local = yield* Effect.provide(Http.handler(Order, Payment, Shipment, { inspection: Http.bearer({ token: "t512" }) }) as Effect.Effect<Http.Handler, never, any>, ctx)
  const here = (path: string) => Effect.promise(() => local(new Request(`http://x${path}`, auth)).then(async (r) => ({ status: r.status, text: await r.text(), cache: r.headers.get("cache-control"), type: r.headers.get("content-type") })))

  // (the gate: 403 on the runner without a verifier, 401 without the token or with another)
  const off = yield* req(httpA, "/t512order?permissions")
  assert.deepEqual([off.status, JSON.parse(off.text)], [403, { error: "inspection is not enabled on this server" }])
  assert.equal((yield* req(httpB, "/t512order?permissions")).status, 401)
  assert.equal((yield* req(httpB, "/t512order?permissions", { headers: { authorization: "Bearer nope" } })).status, 401)
  const listedBefore = yield* req(httpB, "/t512order", auth)
  for (const path of ["/t512order?permissions", "/t512payment?permissions", "/t512shipment?permissions", "/nosuch?permissions"]) {
    const there = yield* req(httpB, path, auth)
    assert.deepEqual(there, yield* here(path), `${path}: as Http.handler on memory answers it`)
  }
  const served = yield* req(httpB, "/t512order?permissions", auth)
  assert.deepEqual([served.status, served.cache], [200, "no-store"])
  assert.deepEqual(JSON.parse(served.text), permissionsBody(order as never))
  assert.deepEqual(JSON.parse(served.text), { actor: "t512order", functions: ["t512card"], calls: ["t512payment"], creates: ["t512shipment"], core: ["shem.sleep"] })
  assert.equal((yield* req(httpB, "/nosuch?permissions", auth)).status, 404)
  // (reading made no actor; one made by a call keeps its turn and state through more reads)
  assert.deepEqual(yield* req(httpB, "/t512order", auth), listedBefore, "the listing unchanged")
  assert.deepEqual(JSON.parse(listedBefore.text).actors, [])
  const key = encodeURIComponent('arg:{"id":"o-1"}')
  assert.equal((yield* req(httpA, `/t512order/${key}/checkout`, { method: "POST" })).status, 200)
  const seen = yield* req(httpB, `/t512order/${key}`, auth)
  for (let i = 0; i < 3; i++) yield* req(httpB, "/t512order?permissions", auth)
  assert.deepEqual(yield* req(httpB, `/t512order/${key}`, auth), seen, "its turn and state unchanged")
  yield* Scope.close(scope, Exit.void)
})
await Effect.runPromise(check("T512-CL1 a runner's http with an inspection verifier answers GET /<actor>?permissions as Http.handler on memory does, byte for byte (Actor.permissions of the hosted implementation: its functions, called and created types and core capabilities; 404 for an unknown type); 403 without a verifier, 401 for a refused token; reading makes and changes no actor", body as Effect.Effect<void, unknown, never>))
if (failed) process.exit(1)
process.exit(0)
