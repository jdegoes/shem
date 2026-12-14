/**
 * Ticket 21: through `Http.provider`, a function's `triggerAt` (`Fn.client(F).triggerAt`) is kept by the server, as on
 * the server's own provider: `Http.handler` takes it at `POST /fn/<name>` with a `Trigger-At` header (and
 * `Prefer: respond-async`), hands it to its provider's `triggerFunction`, and answers 202 once it is kept. Before the
 * fix `Http.provider` had no `triggerFunction`, so the call slept in the caller's process: a caller gone before its
 * time lost it. Checked with the caller gone (its `fetch` refusing, as a process that ended), with the server
 * restarted over SQLite before its time, and the route by hand. Prints `ok - <name>` or `not ok - <name>` per check;
 * any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Logger, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Fn, Http, Idempotency, ShemProvider } from "../src/shem/index.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])

/** What the function saw, each call: its argument, key and time. */
const runs: Array<{ n: number; key: string | undefined; at: number }> = []
const Note = Fn.define("t21note", { argument: { n: Schema.Number }, result: Schema.Number })
const note = Fn.implement(Note)(({ n }) => Effect.gen(function* () {
  runs.push({ n, key: yield* Effect.service(Idempotency.IdempotencyKey), at: Date.now() })
  return n
}))
const Ticks = Fn.define("t21ticks", { emits: Schema.Number })
const ticks = Fn.implement(Ticks)(() => Ch.fromIterable([1, 2]) as never)

/** One server "process": a provider over `store` (memory without one), with the functions, and its handler. */
const serve = (store?: Layer.Layer<ShemProvider.Store>) => Effect.gen(function* () {
  const ctx = yield* Layer.build(Layer.mergeAll(note, ticks).pipe(Layer.provideMerge(store ? ShemProvider.persistent : ShemProvider.memory),
    Layer.provide(store ?? Layer.empty), Layer.provide(quiet)) as Layer.Layer<any>)
  return yield* Effect.provide(Http.handler(Note, Ticks), ctx)
})
/** A client process over `handle`: `gone()` makes its fetch refuse, as a process that has ended does. */
const caller = (handle: () => Http.Handler) => {
  let alive = true
  const layer = ShemProvider.remote({ functions: [Note] }).pipe(Layer.provideMerge(Http.provider("http://shem.test", {
    fetch: async (i, init) => { if (!alive) throw new Error("this process has ended"); return handle()(new Request(i as string, init)) }
  })))
  return { layer, gone: () => { alive = false } }
}

// The ticket's check: triggered through Http.provider, the caller gone at once: the server runs it once, with its key,
// at its time.
const t1 = Effect.scoped(Effect.gen(function* () {
  runs.length = 0
  const handle = yield* serve()
  const c = caller(() => handle)
  const due = Date.now() + 300
  yield* Effect.provide(Idempotency.withIdempotencyKey(Fn.client(Note).triggerAt(new Date(due), { n: 1 }), "t21-key"), c.layer)
  c.gone()
  yield* Effect.sleep(100)
  // (the control, judged only while it is not yet due: on a loaded machine the steps before can take past its time)
  if (Date.now() < due) assert.equal(runs.length, 0, "the control: it is not due yet")
  yield* Effect.sleep(700)
  assert.deepEqual(runs.map(({ n, key }) => ({ n, key })), [{ n: 1, key: "t21-key" }], `the server did not run it once with its key: ${JSON.stringify(runs)}`)
  assert.ok(runs[0]!.at >= due - 5, `it ran before its time: ${runs[0]!.at - due} ms`)
}))

// Kept in the server's store: the server restarted over SQLite before its time runs it after (once).
const t2 = Effect.gen(function* () {
  runs.length = 0
  const store = ShemProvider.sqliteStore(join(tempDir(join(tmpdir(), "shem-t21-")), "shem.db"))
  let current: Http.Handler | undefined
  const c = caller(() => current!)
  yield* Effect.scoped(Effect.gen(function* () {
    current = yield* serve(store)
    yield* Effect.provide(Idempotency.withIdempotencyKey(Fn.client(Note).triggerAt(new Date(Date.now() + 400), { n: 2 }), "t21-restart"), c.layer)
  }))
  c.gone()
  yield* Effect.sleep(500)   // (its time passes with no server)
  assert.equal(runs.length, 0, "it ran with no server")
  yield* Effect.scoped(Effect.andThen(serve(store), Effect.sleep(500)))
  assert.deepEqual(runs.map(({ n, key }) => ({ n, key })), [{ n: 2, key: "t21-restart" }], `after the server's restart it did not run once with its key: ${JSON.stringify(runs)}`)
  yield* Effect.scoped(Effect.andThen(serve(store), Effect.sleep(300)))
  assert.equal(runs.length, 1, "a third server ran it again")
})

// The route by hand: 202 once kept; a time that is none, and a function that streams, refused (400), running nothing.
const t3 = Effect.scoped(Effect.gen(function* () {
  runs.length = 0
  const handle = yield* serve()
  const post = (path: string, body: string, headers: Record<string, string>) => Effect.promise(async () => {
    const r = await handle(new Request(`http://x${path}`, { method: "POST", headers, body }))
    return { status: r.status, text: await r.text() }
  })
  const at = new Date(Date.now() + 100).toISOString()
  assert.equal((yield* post("/fn/t21note", '{"n":3}', { "trigger-at": at, prefer: "respond-async", "idempotency-key": "t21-hand" })).status, 202)
  assert.equal((yield* post("/fn/t21note", '{"n":4}', { "trigger-at": "soon" })).status, 400)
  assert.equal((yield* post("/fn/t21ticks", "", { "trigger-at": at })).status, 400)
  assert.equal((yield* post("/fn/t21note", '{"n":"x"}', { "trigger-at": at })).status, 400)
  assert.equal(runs.length, 0, "the control: nothing ran before its time")
  yield* Effect.sleep(400)
  assert.deepEqual(runs.map(({ n, key }) => ({ n, key })), [{ n: 3, key: "t21-hand" }])
}))

await Effect.runPromise(Effect.gen(function* () {
  yield* check("T21-1 through Http.provider, a function's triggerAt is kept by the server: run once, with its key, at its time, its caller gone", t1)
  yield* check("T21-2 kept in the server's store: a server restarted over SQLite before its time runs it after, once", t2)
  yield* check("T21-3 POST /fn/<name> with Trigger-At answers 202 once kept; a time that is none, a function that streams, an argument that does not decode: 400", t3)
}))
process.exit(failed ? 1 : 0)
