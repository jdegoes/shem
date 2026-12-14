/**
 * Ticket 21, Cluster's part: a runner's HTTP port (`host({ http })`) serves the functions it hosts (`POST /fn/<name>`)
 * and a function's `triggerAt` there (`Trigger-At`), handing it to the cluster provider's `triggerFunction`, so
 * `Fn.client(F).triggerAt` through `Http.provider` is kept by the cluster until the call has ended, as on the runner's
 * own provider: the caller gone at once, and the runner restarted before its time, it runs once, with its key. Before
 * the fix the port served actors only (404 for every function) and `Http.provider` ran a `triggerAt` in the caller's
 * process. A real socket runner, in this process, on a SQLite file in a temporary directory. Prints `ok - <name>` or
 * `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Fn, Http, Idempotency, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "90 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket21-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(20)

const runs: Array<{ n: number; key: string | undefined; at: number }> = []
const Note = Fn.define("t21cnote", { argument: { n: Schema.Number }, result: Schema.Number })
const note = Fn.implement(Note)(({ n }) => Effect.gen(function* () {
  runs.push({ n, key: yield* Effect.service(Idempotency.IdempotencyKey), at: Date.now() })
  return n * 10
}))
const Clerk = Actor.define("t21cclerk", { methods: { ping: { result: Schema.String } } })
const clerk = Actor.implement(Clerk)({ methods: { ping: ({ succeed }) => [succeed("pong")] } })

const sqlite = join(dir, "t21.db")
const http = base + 1
/** One runner process with its HTTP port, for as long as `body` runs. */
const runner = <A>(body: Effect.Effect<A, unknown>) => Effect.gen(function* () {
  const scope = yield* Scope.make()
  yield* Layer.buildWithScope(ShemCluster.host({ actors: [clerk], functions: note, sqlite, runner: { port: base }, http: { port: http } }) as never, scope)
  const out = yield* Effect.exit(body)
  yield* Scope.close(scope, Exit.void)
  return yield* out
})
/** A caller process: `gone()` makes its fetch refuse, as a process that has ended does. */
const caller = () => {
  let alive = true
  const layer = ShemProvider.remote({ functions: [Note] }).pipe(Layer.provideMerge(Http.provider(`http://127.0.0.1:${http}`, {
    fetch: (async (i: string, init?: RequestInit) => { if (!alive) throw new Error("this process has ended"); return fetch(i, init) }) as typeof fetch
  })))
  return { layer, gone: () => { alive = false } }
}

const body = Effect.gen(function* () {
  // a function is served, and its triggerAt is kept: the caller gone at once, it runs once with its key, at its time
  const c = caller()
  const due = Date.now() + 1500
  yield* runner(Effect.gen(function* () {
    assert.equal(yield* Effect.provide(Fn.client(Note)({ n: 1 }), c.layer), 10, "a function called through the runner's port")
    runs.length = 0
    yield* Effect.provide(Idempotency.withIdempotencyKey(Fn.client(Note).triggerAt(new Date(due), { n: 2 }), "t21c-key"), c.layer)
    c.gone()
    yield* Effect.sleep(500)
    // (the control, judged only while it is not yet due: on a loaded machine the steps before can take past its time)
    if (Date.now() < due) assert.equal(runs.length, 0, "the control: it is not due yet")
    for (let i = 0; i < 100 && runs.length === 0; i++) yield* Effect.sleep(100)
    yield* Effect.sleep(500)
  }))
  assert.deepEqual(runs.map(({ n, key }) => ({ n, key })), [{ n: 2, key: "t21c-key" }], `the runner did not run it once with its key: ${JSON.stringify(runs)}`)
  assert.ok(runs[0]!.at >= due - 5, `it ran before its time: ${runs[0]!.at - due} ms`)
  // kept by the cluster: a runner stopped before its time, and another started after it, runs it once
  runs.length = 0
  const d = caller()
  yield* runner(Effect.provide(Idempotency.withIdempotencyKey(Fn.client(Note).triggerAt(new Date(Date.now() + 1000), { n: 3 }), "t21c-restart"), d.layer))
  d.gone()
  yield* Effect.sleep(1500)
  assert.equal(runs.length, 0, "it ran with no runner")
  yield* runner(Effect.gen(function* () {
    for (let i = 0; i < 150 && runs.length === 0; i++) yield* Effect.sleep(100)
    yield* Effect.sleep(500)
  }))
  assert.deepEqual(runs.map(({ n, key }) => ({ n, key })), [{ n: 3, key: "t21c-restart" }], `after the runner's restart it did not run once with its key: ${JSON.stringify(runs)}`)
}) as unknown as Effect.Effect<void, unknown, never>

await Effect.runPromise(check("ticket 21 (Cluster): a runner's port serves its functions, and a function's triggerAt through Http.provider is kept by the cluster (its caller gone; the runner restarted before its time)", body))
process.exit(failed ? 1 : 0)
