/**
 * Ticket 25, Cluster's part: a runner's HTTP port (`host({ http })`) serves an actor method's `triggerAt`
 * (`POST /<actor>/<key>/<method>` with `Trigger-At`), handing it to the cluster provider's own `triggerAt`, so
 * `Actor.client(A).m.triggerAt` through `Http.provider` is kept by the cluster until the call has run, as on the
 * runner's own provider: the caller gone at once, and the runner restarted before its time, it runs once, with its key
 * (seen as the key its request to a function derives from it, which the same key derives on any actor). Before the fix
 * `Http.provider` slept in the caller's process until the time, and a caller gone before then lost the call. A real
 * socket runner, in this process, on a SQLite file in a temporary directory. Prints `ok - <name>` or
 * `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { Actor, Call, Fn, Http, Idempotency, Method, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "120 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const dir = tempDir(join(tmpdir(), "shem-cluster-ticket25-"))
process.on("exit", () => rmSync(dir, { recursive: true, force: true }))
const base = await portBlock(20)

const runs: Array<{ n: number; key: string | undefined; at: number }> = []
const Record = Fn.define("t25crecord", { argument: { n: Schema.Number }, result: Schema.Number })
const record = Fn.implement(Record)(({ n }) => Effect.gen(function* () {
  runs.push({ n, key: yield* Effect.service(Idempotency.IdempotencyKey), at: Date.now() })
  return n
}))
const Clerk = Actor.define("t25cclerk", { make: { id: Schema.String }, methods: { note: { argument: { n: Schema.Number }, result: Schema.Number } } })
const clerk = Actor.implement(Clerk)({
  methods: {
    note: Method.implement(Clerk.methods.note)({
      calls: { rec: Call.one(Record) },
      on: {
        start: ({ argument, request }) => [request.rec({ n: argument.n })],
        response: { rec: ({ response, succeed }) => (Exit.isSuccess(response) ? [succeed(response.value)] : undefined) }
      }
    })
  }
})

const sqlite = join(dir, "t25.db")
const http = base + 1
/** One runner process with its HTTP port, for as long as `body` runs (`body` may use the runner's own provider). */
const runner = <A>(body: Effect.Effect<A, unknown, any>) => Effect.gen(function* () {
  const scope = yield* Scope.make()
  const ctx = yield* Layer.buildWithScope(ShemCluster.host({ actors: [clerk], functions: record, sqlite, runner: { port: base }, http: { port: http } }) as never, scope)
  const out = yield* Effect.exit(Effect.provide(body, ctx as never) as Effect.Effect<A, unknown>)
  yield* Scope.close(scope, Exit.void)
  return yield* out
})
/** The key the method's request derives from `key`, as the runner's own provider derives it (on another actor). */
const derived = (key: string) => Effect.gen(function* () {
  const before = runs.length
  yield* Idempotency.withIdempotencyKey(Actor.client(Clerk)({ id: `control-${key}` }).note({ n: -1 }), key)
  const got = runs.splice(before)[0]!.key
  assert.ok(got !== undefined && got !== key)
  return got
})
/** A caller process: `gone()` makes its fetch refuse, as a process that has ended does. */
const caller = () => {
  let alive = true
  const layer = ShemProvider.remote({ actors: [Clerk] }).pipe(Layer.provideMerge(Http.provider(`http://127.0.0.1:${http}`, {
    fetch: (async (i: string, init?: RequestInit) => { if (!alive) throw new Error("this process has ended"); return fetch(i, init) }) as typeof fetch
  })))
  return { layer, gone: () => { alive = false } }
}

const body = Effect.gen(function* () {
  // kept by the cluster: the caller gone at once, it runs once with its key, at its time
  const c = caller()
  const due = Date.now() + 1500
  const want = yield* runner(Effect.gen(function* () {
    runs.length = 0
    const want = yield* derived("t25c-key")
    yield* Effect.provide(Idempotency.withIdempotencyKey(Actor.client(Clerk)({ id: "a" }).note.triggerAt(new Date(due), { n: 1 }), "t25c-key"), c.layer)
    c.gone()
    yield* Effect.sleep(500)
    // (the control, judged only while it is not yet due: on a loaded machine the steps before can take past its time)
    if (Date.now() < due) assert.equal(runs.length, 0, "the control: it is not due yet")
    for (let i = 0; i < 100 && runs.length === 0; i++) yield* Effect.sleep(100)
    yield* Effect.sleep(500)
    return want
  }))
  assert.deepEqual(runs.map(({ n, key }) => ({ n, key })), [{ n: 1, key: want }], `the runner did not run it once with its key: ${JSON.stringify(runs)}`)
  assert.ok(runs[0]!.at >= due - 5, `it ran before its time: ${runs[0]!.at - due} ms`)
  // a runner stopped before its time, and another started after it, runs it once
  runs.length = 0
  const d = caller()
  const want2 = yield* runner(Effect.gen(function* () {
    const want = yield* derived("t25c-restart")
    yield* Effect.provide(Idempotency.withIdempotencyKey(Actor.client(Clerk)({ id: "b" }).note.triggerAt(new Date(Date.now() + 1000), { n: 2 }), "t25c-restart"), d.layer)
    return want
  }))
  d.gone()
  yield* Effect.sleep(1500)
  assert.equal(runs.length, 0, "it ran with no runner")
  yield* runner(Effect.gen(function* () {
    for (let i = 0; i < 150 && runs.length === 0; i++) yield* Effect.sleep(100)
    yield* Effect.sleep(500)
  }))
  assert.deepEqual(runs.map(({ n, key }) => ({ n, key })), [{ n: 2, key: want2 }], `after the runner's restart it did not run once with its key: ${JSON.stringify(runs)}`)
}) as unknown as Effect.Effect<void, unknown, never>

await Effect.runPromise(check("ticket 25 (Cluster): an actor's triggerAt through Http.provider is kept by the cluster (its caller gone; the runner restarted before its time), run once with its key at its time", body))
process.exit(failed ? 1 : 0)
