/**
 * Ticket 25: through `Http.provider`, an actor method's `triggerAt` (`Actor.client(A).m.triggerAt`) is kept by the
 * server, as on the server's own provider: `Http.handler` takes it at `POST /<actor>/<key>/<method>` with a `Trigger-At`
 * header (and `Prefer: respond-async`), hands it to its provider's own `triggerAt` (its `trigger` with a time), and
 * answers 202 once it is kept. Before the fix `Http.provider` slept in the caller's process until the time: a caller
 * gone before then lost the call. Checked with the caller gone (its `fetch` refusing, as a process that ended), with the
 * server restarted over SQLite before its time, and the route by hand. The method's key is seen through the key its
 * request to a function derives from it (the same key derives the same one, on any actor: `idempotency.ts`). Prints
 * `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Logger, Schema } from "effect"
import { Actor, Call, Fn, Http, Idempotency, Method, ShemProvider } from "../src/shem/index.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, any>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body as Effect.Effect<void, unknown>), "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])

/** What the function the method requests saw, each call: its argument, key and time. */
const runs: Array<{ n: number; key: string | undefined; at: number }> = []
const Record = Fn.define("t25record", { argument: { n: Schema.Number }, result: Schema.Number })
const record = Fn.implement(Record)(({ n }) => Effect.gen(function* () {
  runs.push({ n, key: yield* Effect.service(Idempotency.IdempotencyKey), at: Date.now() })
  return n
}))
const Clerk = Actor.define("t25clerk", {
  make: { id: Schema.String },
  methods: { note: { argument: { n: Schema.Number }, result: Schema.Number }, ticks: { emits: Schema.Number } }
})
const clerk = Actor.implement(Clerk)({
  methods: {
    note: Method.implement(Clerk.methods.note)({
      calls: { rec: Call.one(Record) },
      on: {
        start: ({ argument, request }) => [request.rec({ n: argument.n })],
        response: { rec: ({ response, succeed }) => (Exit.isSuccess(response) ? [succeed(response.value)] : undefined) }
      }
    }),
    ticks: Method.implement(Clerk.methods.ticks)({ on: { start: ({ emit, succeed }) => [emit(1), succeed()] } })
  }
})

/** One server "process": a provider over `store` (memory without one), hosting the actor, and its handler. */
const serve = (store?: Layer.Layer<ShemProvider.Store>) => Effect.gen(function* () {
  const ctx = yield* Layer.build(ShemProvider.host(clerk).pipe(Layer.provideMerge(record), Layer.provideMerge(store ? ShemProvider.persistent : ShemProvider.memory),
    Layer.provide(store ?? Layer.empty), Layer.provide(quiet)) as Layer.Layer<any>)
  return { handle: yield* Effect.provide(Http.handler(Clerk), ctx), ctx }
})
/** The key the method's request derives from `key`, as the server's own provider derives it (on another actor). */
const derived = (ctx: any, key: string) => Effect.gen(function* () {
  const before = runs.length
  yield* Effect.provide(Idempotency.withIdempotencyKey(Actor.client(Clerk)({ id: `control-${key}` }).note({ n: -1 }), key), ctx as never)
  const got = runs.splice(before)[0]!.key
  assert.ok(got !== undefined && got !== key)
  return got
})
/** A client process over `handle`: `gone()` makes its fetch refuse, as a process that has ended does. */
const caller = (handle: () => Http.Handler) => {
  let alive = true
  const layer = ShemProvider.remote({ actors: [Clerk] }).pipe(Layer.provideMerge(Http.provider("http://shem.test", {
    fetch: async (i, init) => { if (!alive) throw new Error("this process has ended"); return handle()(new Request(i as string, init)) }
  })))
  return { layer, gone: () => { alive = false } }
}

// The ticket's check: triggered through Http.provider, the caller gone at once: the server runs it once, with its key,
// at its time.
const t1 = Effect.scoped(Effect.gen(function* () {
  runs.length = 0
  const { handle, ctx } = yield* serve()
  const want = yield* derived(ctx, "t25-key")
  const c = caller(() => handle)
  const due = Date.now() + 300
  yield* Effect.provide(Idempotency.withIdempotencyKey(Actor.client(Clerk)({ id: "a" }).note.triggerAt(new Date(due), { n: 1 }), "t25-key"), c.layer)
  c.gone()
  yield* Effect.sleep(100)
  // (the control, judged only while it is not yet due: on a loaded machine the steps before can take past its time)
  if (Date.now() < due) assert.equal(runs.length, 0, "the control: it is not due yet")
  yield* Effect.sleep(700)
  assert.deepEqual(runs.map(({ n, key }) => ({ n, key })), [{ n: 1, key: want }], `the server did not run it once with its key: ${JSON.stringify(runs)}`)
  assert.ok(runs[0]!.at >= due - 5, `it ran before its time: ${runs[0]!.at - due} ms`)
}))

// Kept in the server's store: the server restarted over SQLite before its time runs it after (once).
const t2 = Effect.gen(function* () {
  runs.length = 0
  const store = ShemProvider.sqliteStore(join(tempDir(join(tmpdir(), "shem-t25-")), "shem.db"))
  let current: Http.Handler | undefined
  const c = caller(() => current!)
  const want = yield* Effect.scoped(Effect.gen(function* () {
    const s = yield* serve(store)
    current = s.handle
    yield* Effect.provide(Idempotency.withIdempotencyKey(Actor.client(Clerk)({ id: "b" }).note.triggerAt(new Date(Date.now() + 400), { n: 2 }), "t25-restart"), c.layer)
    return yield* derived(s.ctx, "t25-restart")
  }))
  c.gone()
  yield* Effect.sleep(500)   // (its time passes with no server)
  assert.equal(runs.length, 0, "it ran with no server")
  yield* Effect.scoped(Effect.andThen(serve(store), Effect.sleep(500)))
  assert.deepEqual(runs.map(({ n, key }) => ({ n, key })), [{ n: 2, key: want }], `after the server's restart it did not run once with its key: ${JSON.stringify(runs)}`)
  yield* Effect.scoped(Effect.andThen(serve(store), Effect.sleep(300)))
  assert.equal(runs.length, 1, "a third server ran it again")
})

// The route by hand: 202 once kept; a time that is none, a method that streams, an argument that does not decode
// refused (400), running nothing; without Trigger-At, `Prefer: respond-async` still sends it now.
const t3 = Effect.scoped(Effect.gen(function* () {
  runs.length = 0
  const { handle, ctx } = yield* serve()
  const want = yield* derived(ctx, "t25-hand")
  const post = (path: string, body: string, headers: Record<string, string>) => Effect.promise(async () => {
    const r = await handle(new Request(`http://x${path}`, { method: "POST", headers, body }))
    return { status: r.status, text: await r.text() }
  })
  const at = new Date(Date.now() + 200).toISOString()
  const path = `/t25clerk/${encodeURIComponent(`arg:${JSON.stringify({ id: "c" })}`)}`
  assert.equal((yield* post(`${path}/note`, '{"n":3}', { "trigger-at": at, prefer: "respond-async", "idempotency-key": "t25-hand" })).status, 202)
  assert.equal((yield* post(`${path}/note`, '{"n":4}', { "trigger-at": "soon" })).status, 400)
  assert.equal((yield* post(`${path}/ticks`, "", { "trigger-at": at })).status, 400)
  assert.equal((yield* post(`${path}/note`, '{"n":"x"}', { "trigger-at": at })).status, 400)
  assert.equal(runs.length, 0, "the control: nothing ran before its time")
  yield* Effect.sleep(500)
  assert.deepEqual(runs.map(({ n, key }) => ({ n, key })), [{ n: 3, key: want }])
  // (no Trigger-At: sent now, as before)
  assert.equal((yield* post(`${path}/note`, '{"n":5}', { prefer: "respond-async" })).status, 202)
  for (let i = 0; i < 50 && runs.length < 2; i++) yield* Effect.sleep(20)
  assert.deepEqual(runs.map(({ n }) => n), [3, 5])
}))

await Effect.runPromise(Effect.gen(function* () {
  yield* check("T25-1 through Http.provider, an actor's triggerAt is kept by the server: run once, with its key, at its time, its caller gone", t1)
  yield* check("T25-2 kept in the server's store: a server restarted over SQLite before its time runs it after, once", t2)
  yield* check("T25-3 POST /<actor>/<key>/<method> with Trigger-At answers 202 once kept; a time that is none, a method that streams, an argument that does not decode: 400", t3)
}))
process.exit(failed ? 1 : 0)
