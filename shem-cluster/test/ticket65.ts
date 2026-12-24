/**
 * Ticket 65, Cluster's part: a runner's HTTP port (`host({ http: { port, inspection } })`) answers `GET /<actor>`,
 * the type's live actors from the SQLite store every runner shares (so any runner answers for all of them), behind the
 * inspection gate (decision 496): 403 without a verifier, 401 for what it refuses (every route class sent a request
 * with no credentials), POST routes untouched. Two real
 * socket runners in this process on one SQLite file; the actors are made through the first and listed through the
 * second. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Http } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
/** `fetch`, its failure naming the request (method, port, path) and its cause's code: a reset connection says which. */
const namedFetch = (input: string | Request, init: RequestInit = {}) => {
  const url = new URL(typeof input === "string" ? input : input.url)
  const method = init.method ?? (typeof input === "string" ? "GET" : input.method)
  return fetch(input, init).catch((e: Error & { cause?: { code?: string; message?: string } }) => {
    throw new Error(`${method} :${url.port}${url.pathname}${url.search}: ${e.message} (${e.cause?.code ?? "no code"}: ${e.cause?.message ?? ""})`, { cause: e })
  })
}
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "90 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket65-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(20)

const Counter = Actor.define("t65counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }) }
})
const Other = Actor.define("t65other", { methods: { ping: { result: Schema.Number } } })
const other = Actor.implement(Other)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: { ping: ({ state, succeed }) => [succeed(state)] } })

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosting = { actors: [counter, other], sqlite: join(dir, "t65.db") }
  const [httpA, httpB] = [base + 1, base + 2]
  yield* Layer.buildWithScope(ShemCluster.host({ ...hosting, runner: { port: base }, http: { port: httpA } }) as never, scope)
  yield* Layer.buildWithScope(ShemCluster.host({ ...hosting, runner: { port: base + 10 }, http: { port: httpB, inspection: Http.bearer({ token: "t65" }) } }) as never, scope)
  const req = (port: number, path: string, init: RequestInit = {}) => Effect.promise(() => namedFetch(`http://127.0.0.1:${port}${path}`, init).then(async (r) => ({ status: r.status, text: await r.text(), cache: r.headers.get("cache-control") })))
  // (a request with no credentials, by construction: built with no headers, checked to carry no Authorization)
  const reqAnon = (port: number, path: string) => {
    const request = new Request(`http://127.0.0.1:${port}${path}`)
    assert.equal(request.headers.has("authorization"), false, `reqAnon(${path}) carries an Authorization header`)
    return Effect.promise(() => namedFetch(request).then(async (r) => ({ status: r.status, text: await r.text(), cache: r.headers.get("cache-control") })))
  }
  const arg = (o: unknown) => `arg:${JSON.stringify(o)}`
  const keys: Array<string> = []
  for (const start of [4, 1, 9, 2]) {
    const r = yield* req(httpA, `/t65counter/${encodeURIComponent(arg({ start }))}/next`, { method: "POST" })
    assert.equal(r.status, 200, r.text)
    keys.push(arg({ start }))
  }
  const made = yield* req(httpA, "/t65counter", { method: "POST", body: JSON.stringify({ start: 7 }) })
  keys.push((JSON.parse(made.text) as { key: string }).key)
  assert.equal((yield* req(httpA, `/t65other/${encodeURIComponent("arg:")}/ping`, { method: "POST" })).status, 200)
  const auth = { headers: { authorization: "Bearer t65" } }
  // (the first runner, without a verifier: 403; the second, through its verifier, every counter, whichever runner holds it)
  const off = yield* reqAnon(httpA, "/t65counter")
  assert.deepEqual([off.status, JSON.parse(off.text)], [403, { error: "inspection is not enabled on this server" }])
  assert.equal((yield* reqAnon(httpB, "/t65counter")).status, 401)
  // (every route class, through the port's own front (shem-cluster.ts's `listen`, which hands every request it can parse
  // to Http.handler): no credentials, 403 without a verifier and 401 with one, before the route answers)
  for (const path of ["/t65counter", "/nosuch", `/t65counter/${encodeURIComponent(arg({ start: 4 }))}`, "/?calls", "/?events", `/t65counter/${encodeURIComponent(arg({ start: 4 }))}/history`]) {
    assert.equal((yield* reqAnon(httpA, path)).status, 403, `${path} without a verifier`)
    assert.equal((yield* reqAnon(httpB, path)).status, 401, `${path} without credentials`)
  }
  assert.equal((yield* req(httpB, "/t65counter", { headers: { authorization: "Bearer nope" } })).status, 401)
  const all = yield* req(httpB, "/t65counter", auth)
  assert.equal(all.status, 200, all.text)
  assert.equal(all.cache, "no-store")
  const doc = JSON.parse(all.text) as { actor: string; actors: Array<{ key: string; created: string; active: string }>; next: string | null }
  const sorted = [...keys].sort((a, b) => a < b ? -1 : a > b ? 1 : 0)
  assert.deepEqual(doc.actors.map((a) => a.key), sorted, "every counter once, in key order, and no other type")
  assert.equal(doc.next, null)
  for (const a of doc.actors) assert.ok(a.created <= a.active, `${a.key}: created ${a.created}, active ${a.active}`)
  const paged: Array<string> = []
  for (let after: string | null = null, i = 0; i < 10; i++) {
    const page = yield* req(httpB, `/t65counter?limit=2${after === null ? "" : `&after=${encodeURIComponent(after)}`}`, auth)
    const d = JSON.parse(page.text) as { actors: Array<{ key: string }>; next: string | null }
    paged.push(...d.actors.map((a) => a.key))
    after = d.next
    if (after === null) break
  }
  assert.deepEqual(paged, sorted, "two a page: every counter once")
  assert.deepEqual((JSON.parse((yield* req(httpB, "/t65other", auth)).text) as { actors: Array<{ key: string }> }).actors.map((a) => a.key), ["arg:"])
  assert.equal((yield* req(httpB, "/nosuch", auth)).status, 404)
  assert.equal((yield* req(httpB, "/t65counter?limit=0", auth)).status, 400)
  // (POST routes answer without the token on the runner with a verifier)
  assert.equal((yield* req(httpB, `/t65counter/${encodeURIComponent(arg({ start: 1 }))}/next`, { method: "POST" })).text, "3")
  yield* Scope.close(scope, Exit.void)
})
await Effect.runPromise(check("T65-CL1 a runner's http with an inspection verifier lists every counter (made through another runner) once, in key order, paged, created no later than active; 403 without a verifier, 401 for a refused token; POST routes untouched", body as Effect.Effect<void, unknown, never>))
if (failed) process.exit(1)
process.exit(0)
