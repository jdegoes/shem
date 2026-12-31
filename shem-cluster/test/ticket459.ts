/**
 * Ticket 459, Cluster's part: a runner's HTTP port (`host({ http: { port, inspection } })`) answers `GET
 * /<actor>?methods`, the actor type's methods and their JSON Schemas, as Http.handler on memory answers it for the
 * same definitions (decision 391: the same body, byte for byte), behind the inspection gate (decision 496): 403 without
 * a verifier, 401 for a refused token; 404 for an unknown type. Reading it makes and changes no actor: the listing
 * stays empty, and an actor made by a call keeps its turn and state. `shem methods --url` prints the methods. Two real
 * socket runners in this process on one SQLite file. Prints `ok - <name>` or `not ok - <name>`; any failure exits
 * non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Http, Method, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "90 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket459-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(20)

const Counter = Actor.define("t459counter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    add: { argument: { by: Schema.Number }, result: Schema.Number, error: Schema.Literal("negative") },
    count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String }
  }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument, succeed, fail }) => argument.by < 0 ? [fail("negative")] : { state: state + argument.by, do: [succeed(state + argument.by)] },
    count: Method.implement(Counter.methods.count)({ on: { start: ({ argument, emit, succeed }) => [...Array.from({ length: argument.to }, (_, i) => emit(i + 1)), succeed("done")] } })
  }
})
const Other = Actor.define("t459other", { methods: { ping: { result: Schema.Number } } })
const other = Actor.implement(Other)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: { ping: ({ state, succeed }) => [succeed(state)] } })

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosting = { actors: [counter, other], sqlite: join(dir, "t459.db") }
  const [httpA, httpB] = [base + 1, base + 2]
  yield* Layer.buildWithScope(ShemCluster.host({ ...hosting, runner: { port: base }, http: { port: httpA } }) as never, scope)
  yield* Layer.buildWithScope(ShemCluster.host({ ...hosting, runner: { port: base + 10 }, http: { port: httpB, inspection: Http.bearer({ token: "t459" }) } }) as never, scope)
  const req = (port: number, path: string, init: RequestInit = {}) => Effect.promise(() => fetch(`http://127.0.0.1:${port}${path}`, init).then(async (r) => ({ status: r.status, text: await r.text(), cache: r.headers.get("cache-control") })))
  const auth = { headers: { authorization: "Bearer t459" } }
  // (Http.handler over the same definitions on memory, in this process: what every provider answers)
  const ctx = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(other)).pipe(Layer.provideMerge(ShemProvider.memory)), scope)
  const local = yield* Effect.provide(Http.handler(Counter, Other, { inspection: Http.bearer({ token: "t459" }) }) as Effect.Effect<Http.Handler, never, any>, ctx)
  const here = (path: string) => Effect.promise(() => local(new Request(`http://x${path}`, auth)).then(async (r) => ({ status: r.status, text: await r.text(), cache: r.headers.get("cache-control") })))

  // (the gate: 403 on the runner without a verifier, 401 without the token or with another)
  const off = yield* req(httpA, "/t459counter?methods")
  assert.deepEqual([off.status, JSON.parse(off.text)], [403, { error: "inspection is not enabled on this server" }])
  assert.equal((yield* req(httpB, "/t459counter?methods")).status, 401)
  assert.equal((yield* req(httpB, "/t459counter?methods", { headers: { authorization: "Bearer nope" } })).status, 401)
  const listedBefore = yield* req(httpB, "/t459counter", auth)
  for (const path of ["/t459counter?methods", "/t459other?methods", "/nosuch?methods"]) {
    const there = yield* req(httpB, path, auth)
    assert.deepEqual(there, yield* here(path), `${path}: as Http.handler on memory answers it`)
  }
  const served = JSON.parse((yield* req(httpB, "/t459counter?methods", auth)).text) as { actor: string; methods: Array<{ name: string; argument?: unknown; emits?: unknown; error?: unknown }> }
  assert.deepEqual(served.methods.map((m) => m.name), ["next", "add", "count"])
  assert.deepEqual([served.methods[1]!.argument !== undefined, served.methods[1]!.error !== undefined, served.methods[2]!.emits !== undefined], [true, true, true])
  assert.equal((yield* req(httpB, "/nosuch?methods", auth)).status, 404)
  // (reading made no actor; one made by a call keeps its turn and state through more reads)
  assert.deepEqual(yield* req(httpB, "/t459counter", auth), listedBefore, "the listing unchanged")
  assert.deepEqual(JSON.parse(listedBefore.text).actors, [])
  const key = encodeURIComponent('arg:{"start":4}')
  assert.equal((yield* req(httpA, `/t459counter/${key}/next`, { method: "POST" })).text, "5")
  const seen = yield* req(httpB, `/t459counter/${key}`, auth)
  for (let i = 0; i < 3; i++) yield* req(httpB, "/t459counter?methods", auth)
  assert.deepEqual(yield* req(httpB, `/t459counter/${key}`, auth), seen, "its turn and state unchanged")
  // (the command, as a user runs it)
  const cli = yield* Effect.promise(() => new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
    const child = spawn(process.execPath, [join(import.meta.dirname, "..", "..", "node_modules", "shem", "bin", "shem.mjs"), "methods", "t459counter", "--url", `http://127.0.0.1:${httpB}`, "-H", "Authorization: Bearer t459"], { env: { PATH: process.env.PATH ?? "" } })
    let stdout = "", stderr = ""
    child.stdout.on("data", (b) => { stdout += b })
    child.stderr.on("data", (b) => { stderr += b })
    child.on("close", (status) => done({ status, stdout, stderr }))
  }))
  assert.equal(cli.status, 0, cli.stderr)
  assert.deepEqual(cli.stdout.split("\n").filter((l) => l !== "").map((l) => l.split(" ")[0]), ["next", "add", "count"], cli.stdout)
  yield* Scope.close(scope, Exit.void)
})
await Effect.runPromise(check("T459-CL1 a runner's http with an inspection verifier answers GET /<actor>?methods as Http.handler on memory does, byte for byte (each method and its JSON Schemas, 404 for an unknown type); 403 without a verifier, 401 for a refused token; reading makes and changes no actor; shem methods --url prints each method", body as Effect.Effect<void, unknown, never>))
if (failed) process.exit(1)
process.exit(0)
