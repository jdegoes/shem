/**
 * Ticket 511, Cluster's part: a runner's HTTP port (`host({ http: { port, inspection } })`) answers `GET
 * /<actor>?modes`, the modes of the implementation it hosts, as Http.handler on memory answers it for the same
 * implementations (decision 391: the same status, headers and body, byte for byte), behind the inspection gate
 * (decision 496): 403 without a verifier, 401 for a refused token; 404 for an unknown type; a type without modes
 * answers none. Reading it makes and changes no actor: the listing stays empty, and an actor made by a call keeps its
 * turn and state. `shem modes --url` prints the modes. Two real socket runners in this process on one SQLite file.
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Fn, Http, Mode, ShemProvider } from "shem"
import { modesBody } from "shem/provider"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "90 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket511-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(20)

// (an order with modes of every kind: data, a method's call with a tagged next, a machine with modes and a next of
// its own, a function's call)
const Card = Fn.define("t511card", { argument: { amount: Schema.Number }, result: Schema.Boolean })
const card = Fn.implement(Card)(({ amount }) => Effect.succeed(amount < 100))
const Charged = Schema.Union([Schema.TaggedStruct("Paid", {}), Schema.TaggedStruct("Declined", { reason: Schema.String })])
const Payment = Actor.define("t511payment", { methods: { charge: { argument: { amount: Schema.Number }, result: Charged } } })
const payment = Actor.implement(Payment)({ methods: { charge: ({ succeed }) => [succeed({ _tag: "Paid" })] } })
const Order = Actor.define("t511order", { make: { id: Schema.String }, methods: { checkout: {} } })
const order = Actor.implement(Order)({
  state: Schema.Struct({ total: Schema.Number }),
  modes: {
    cart: Schema.Struct({ items: Schema.optionalKey(Schema.Number), reason: Schema.optionalKey(Schema.String) }),
    paying: Payment.methods.charge,
    review: Mode.make({ modes: { waiting: Schema.Boolean, checking: Card }, next: { checking: "waiting" }, on: { start: ({ enter }) => [enter("waiting", false)] } }),
    paid: Schema.Void
  },
  next: { paying: { Paid: "paid", Declined: "cart" }, review: "paid" },
  methods: { checkout: ({ enter }) => [enter("review")] },
  on: { start: ({ enter }) => ({ state: { total: 0 }, do: [enter("cart", { items: 0 })] }) }
})

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosting = { actors: [order, payment], functions: card, sqlite: join(dir, "t511.db") }
  const [httpA, httpB] = [base + 1, base + 2]
  // (untyped: its check wants the mode that calls t511payment.charge hosted as "t511payment.charge", though its actor type
  // is hosted here; ticket 514)
  const host = ShemCluster.host as unknown as (o: unknown) => Layer.Layer<never>
  yield* Layer.buildWithScope(host({ ...hosting, runner: { port: base }, http: { port: httpA } }) as never, scope)
  yield* Layer.buildWithScope(host({ ...hosting, runner: { port: base + 10 }, http: { port: httpB, inspection: Http.bearer({ token: "t511" }) } }) as never, scope)
  const req = (port: number, path: string, init: RequestInit = {}) => Effect.promise(() => fetch(`http://127.0.0.1:${port}${path}`, init).then(async (r) => ({ status: r.status, text: await r.text(), cache: r.headers.get("cache-control"), type: r.headers.get("content-type") })))
  const auth = { headers: { authorization: "Bearer t511" } }
  // (Http.handler over the same implementations on memory, in this process: what every provider answers)
  const ctx = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.host(order), ShemProvider.host(payment)).pipe(Layer.provideMerge(card), Layer.provideMerge(ShemProvider.memory)), scope)
  const local = yield* Effect.provide(Http.handler(Order, Payment, { inspection: Http.bearer({ token: "t511" }) }) as Effect.Effect<Http.Handler, never, any>, ctx)
  const here = (path: string) => Effect.promise(() => local(new Request(`http://x${path}`, auth)).then(async (r) => ({ status: r.status, text: await r.text(), cache: r.headers.get("cache-control"), type: r.headers.get("content-type") })))

  // (the gate: 403 on the runner without a verifier, 401 without the token or with another)
  const off = yield* req(httpA, "/t511order?modes")
  assert.deepEqual([off.status, JSON.parse(off.text)], [403, { error: "inspection is not enabled on this server" }])
  assert.equal((yield* req(httpB, "/t511order?modes")).status, 401)
  assert.equal((yield* req(httpB, "/t511order?modes", { headers: { authorization: "Bearer nope" } })).status, 401)
  const listedBefore = yield* req(httpB, "/t511order", auth)
  for (const path of ["/t511order?modes", "/t511payment?modes", "/nosuch?modes"]) {
    const there = yield* req(httpB, path, auth)
    assert.deepEqual(there, yield* here(path), `${path}: as Http.handler on memory answers it`)
  }
  const served = yield* req(httpB, "/t511order?modes", auth)
  assert.deepEqual([served.status, served.cache], [200, "no-store"])
  assert.deepEqual(JSON.parse(served.text), modesBody(order as never))
  assert.deepEqual(JSON.parse(served.text).modes.map((m: { name: string }) => m.name), ["cart", "paying", "review", "paid"])
  assert.deepEqual(JSON.parse((yield* req(httpB, "/t511payment?modes", auth)).text), { actor: "t511payment", modes: [] })
  assert.equal((yield* req(httpB, "/nosuch?modes", auth)).status, 404)
  // (reading made no actor; one made by a call keeps its turn and state through more reads)
  assert.deepEqual(yield* req(httpB, "/t511order", auth), listedBefore, "the listing unchanged")
  assert.deepEqual(JSON.parse(listedBefore.text).actors, [])
  const key = encodeURIComponent('arg:{"id":"o-1"}')
  assert.equal((yield* req(httpA, `/t511order/${key}/checkout`, { method: "POST" })).status, 200)
  const seen = yield* req(httpB, `/t511order/${key}`, auth)
  assert.deepEqual([JSON.parse(seen.text).mode.name, JSON.parse(seen.text).mode.mode.name], ["review", "waiting"], "the modes inspect names are served ones")
  for (let i = 0; i < 3; i++) yield* req(httpB, "/t511order?modes", auth)
  assert.deepEqual(yield* req(httpB, `/t511order/${key}`, auth), seen, "its turn and state unchanged")
  // (the command, as a user runs it)
  const cli = yield* Effect.promise(() => new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
    const child = spawn(process.execPath, [join(import.meta.dirname, "..", "..", "node_modules", "shem", "bin", "shem.mjs"), "modes", "t511order", "--url", `http://127.0.0.1:${httpB}`, "-H", "Authorization: Bearer t511"], { env: { PATH: process.env.PATH ?? "" } })
    let stdout = "", stderr = ""
    child.stdout.on("data", (b) => { stdout += b })
    child.stderr.on("data", (b) => { stderr += b })
    child.on("close", (status) => done({ status, stdout, stderr }))
  }))
  assert.equal(cli.status, 0, cli.stderr)
  assert.deepEqual(cli.stdout.split("\n").filter((l) => l !== ""), ["cart data", "paying call t511payment.charge -> {Paid: paid, Declined: cart}", "review machine -> paid", "  waiting data", "  checking call fn/t511card -> waiting", "paid data"], cli.stdout)
  yield* Scope.close(scope, Exit.void)
})
await Effect.runPromise(check("T511-CL1 a runner's http with an inspection verifier answers GET /<actor>?modes as Http.handler on memory does, byte for byte (the hosted implementation's modes, none for a type without, 404 for an unknown type); 403 without a verifier, 401 for a refused token; reading makes and changes no actor; shem modes --url prints each mode", body as Effect.Effect<void, unknown, never>))
if (failed) process.exit(1)
process.exit(0)
