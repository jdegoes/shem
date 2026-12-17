/**
 * Ticket 68, Cluster's part: the Effect Cluster provider has no stream of its events yet (its runners deliver wires in
 * Effect Cluster's entities, not through the local system that reports them on memory and SQLite), so a runner's HTTP
 * port answers `GET /?events` 501, `Cache-Control: no-store`, `unsupported` events and `instead`, behind the inspection
 * gate (403 without a verifier, 401 for what it refuses); and `shem events --url` exits 5. A documented limit (the
 * Providers overview). One real socket runner in this process. Prints `ok - <name>` or `not ok - <name>`; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Http } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "90 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket68-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(20)

const Counter = Actor.define("t68counter", { make: { start: Schema.Number }, methods: { add: { argument: { by: Schema.Number }, result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Struct({ n: Schema.Number }),
  on: { start: ({ argument: { start } }) => ({ state: { n: start } }) },
  methods: { add: ({ state, argument, succeed }) => ({ state: { n: state.n + argument.by }, do: [succeed(state.n + argument.by)] }) }
})

const body = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const hosting = { actors: [counter], sqlite: join(dir, "t68.db") }
  const [httpA, httpB] = [base + 1, base + 2]
  yield* Layer.buildWithScope(ShemCluster.host({ ...hosting, runner: { port: base }, http: { port: httpA } }) as never, scope)
  yield* Layer.buildWithScope(ShemCluster.host({ ...hosting, runner: { port: base + 10 }, http: { port: httpB, inspection: Http.bearer({ token: "t68" }) } }) as never, scope)
  const req = (port: number, path: string, init: RequestInit = {}) => Effect.promise(() => fetch(`http://127.0.0.1:${port}${path}`, init).then(async (r) => ({ status: r.status, text: await r.text(), cache: r.headers.get("cache-control") })))
  // (a request with no credentials, by construction: built with no headers, checked to carry no Authorization)
  const reqAnon = (port: number, path: string) => {
    const request = new Request(`http://127.0.0.1:${port}${path}`)
    assert.equal(request.headers.has("authorization"), false, `reqAnon(${path}) carries an Authorization header`)
    return Effect.promise(() => fetch(request).then(async (r) => ({ status: r.status, text: await r.text(), cache: r.headers.get("cache-control") })))
  }
  const off = yield* reqAnon(httpA, "/?events")
  assert.deepEqual([off.status, JSON.parse(off.text)], [403, { error: "inspection is not enabled on this server" }])
  assert.equal((yield* reqAnon(httpB, "/?events")).status, 401)
  const r = yield* req(httpB, "/?events", { headers: { authorization: "Bearer t68" } })
  assert.equal(r.status, 501, r.text)
  assert.equal(r.cache, "no-store")
  const doc = JSON.parse(r.text) as { error: string; unsupported: string; instead: string }
  assert.equal(doc.unsupported, "events")
  assert.match(doc.error, /Effect Cluster provider has no stream of its events yet/)
  // (the command, as a user runs it: exit 5, naming what to use)
  const cli = yield* Effect.promise(() => new Promise<{ status: number | null; stderr: string }>((done) => {
    const child = spawn(process.execPath, [join(import.meta.dirname, "..", "..", "node_modules", "shem", "bin", "shem.mjs"), "events", "--url", `http://127.0.0.1:${httpB}`, "-H", "Authorization: Bearer t68"], { env: { PATH: process.env.PATH ?? "" } })
    let stderr = ""
    child.stderr.on("data", (b) => { stderr += b })
    child.on("close", (status) => done({ status, stderr }))
  }))
  assert.equal(cli.status, 5, cli.stderr)
  assert.match(cli.stderr, /cannot stream its events here: use the application served on memory or SQLite \(shem serve\)/)
  yield* Scope.close(scope, Exit.void)
})
await Effect.runPromise(check("T68-CL1 a runner's GET /?events is 501 (no-store; unsupported events; instead) behind the inspection gate (403 without a verifier, 401 refused), and shem events --url exits 5: Cluster has no stream yet", body as Effect.Effect<void, unknown, never>))
if (failed) process.exit(1)
process.exit(0)
