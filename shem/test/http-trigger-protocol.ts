/**
 * The triggered-call protocol over HTTP (the audit after tickets 21 and 25):
 * - `Http.provider`'s `trigger` (no time) returns once the server has kept the call (202), as every provider's
 *   `trigger` does: before, it was sent from a detached fiber after `trigger` had returned, so a caller gone at once
 *   lost it. Checked on memory and on SQLite (the server restarted at once after), the caller's `fetch` refusing.
 * - every 202 answering `Prefer: respond-async` carries `Preference-Applied: respond-async` (RFC 7240), and, for a
 *   `Trigger-At`, `Trigger-At` with the time kept, as `toISOString` prints it;
 * - `Http.provider`'s `trigger` and `triggerAt` (an actor's and a function's) die when a 202 lacks either, so an older
 *   server that ignores `Trigger-At` (and runs the call now) cannot pass for one that kept it;
 * - `Trigger-At` is read strictly as an RFC 3339 date-time (`Http.parseRfc3339`), not by `new Date`, which read "1"
 *   or "Dec 24 2026" as times, nor any instant outside four-digit years (its echo would not parse); on every POST a bad
 *   one is 400 before anything else, the path included (it was checked only on a function's route and a method's, so
 *   `POST /nosuch` with `Trigger-At: soon` was 404).
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Effect, Exit, Layer, Logger, Schema } from "effect"
import { Actor, Call, Fn, Http, Idempotency, Method, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, any>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body as Effect.Effect<void, unknown>), "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])

/** What the function saw, each call: its argument and key. */
const runs: Array<{ n: number; key: string | undefined }> = []
const Record = Fn.define("tpRecord", { argument: { n: Schema.Number }, result: Schema.Number })
const record = Fn.implement(Record)(({ n }) => Effect.gen(function* () {
  runs.push({ n, key: yield* Effect.service(Idempotency.IdempotencyKey) })
  return n
}))
const Clerk = Actor.define("tpclerk", { make: { id: Schema.String }, methods: { note: { argument: { n: Schema.Number }, result: Schema.Number } } })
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

/** One server "process" over `store` (memory without one), hosting the actor and the function, and its handler. */
const serve = (store?: Layer.Layer<ShemProvider.Store>) => Effect.gen(function* () {
  const ctx = yield* Layer.build(ShemProvider.host(clerk).pipe(Layer.provideMerge(record), Layer.provideMerge(store ? ShemProvider.persistent : ShemProvider.memory),
    Layer.provide(store ?? Layer.empty), Layer.provide(quiet)) as Layer.Layer<any>)
  return yield* Effect.provide(Http.handler(Clerk, Record), ctx)
})
/** A client over `fetch`; `gone()` ends it, as a process that has ended: a request still on its way (the network takes
 *  a few milliseconds) never reaches the server. */
const caller = (fetch: (r: Request) => Promise<Response>) => {
  let alive = true
  const layer = ShemProvider.remote({ actors: [Clerk], functions: [Record] }).pipe(Layer.provideMerge(Http.provider("http://shem.test", {
    fetch: async (i, init) => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      if (!alive) throw new Error("this process has ended")
      return fetch(new Request(i as string, init))
    }
  })), Layer.provide(quiet))
  return { layer, gone: () => { alive = false } }
}
const until = (ok: () => boolean, ms: number) => Effect.gen(function* () { for (let i = 0; i < ms / 20 && !ok(); i++) yield* Effect.sleep(20) })

// `trigger` with no time, the caller gone at once (memory): the server has it, and runs it once.
const t1 = Effect.scoped(Effect.gen(function* () {
  runs.length = 0
  const handle = yield* serve()
  const c = caller(handle)
  yield* Effect.provide(Idempotency.withIdempotencyKey(Actor.client(Clerk)({ id: "a" }).note.trigger({ n: 1 }), "tp-now"), c.layer)
  c.gone()
  yield* until(() => runs.length > 0, 2000)
  yield* Effect.sleep(200)
  assert.deepEqual(runs.map(({ n }) => n), [1], `the server did not run it once: ${JSON.stringify(runs)}`)
}))

// On SQLite: triggered, the caller gone, and the server stopped at once after `trigger` returned, then restarted: it runs
// once (kept in the server's store before the 202).
const t2 = Effect.gen(function* () {
  runs.length = 0
  const store = ShemProvider.sqliteStore(join(mkdtempSync(join(tmpdir(), "shem-tp-")), "shem.db"))
  let current: Http.Handler | undefined
  const c = caller((r) => current!(r))
  yield* Effect.scoped(Effect.gen(function* () {
    current = yield* serve(store)
    yield* Effect.provide(Actor.client(Clerk)({ id: "b" }).note.trigger({ n: 2 }), c.layer)
  }))
  c.gone()
  yield* Effect.scoped(Effect.andThen(serve(store), until(() => runs.length > 0, 3000)))
  yield* Effect.scoped(Effect.andThen(serve(store), Effect.sleep(300)))
  assert.deepEqual(runs.map(({ n }) => n), [2], `after the server's restart it did not run once: ${JSON.stringify(runs)}`)
})

const k = encodeURIComponent(`arg:${JSON.stringify({ id: "c" })}`)
/** A request to `handle`, by hand: its status, headers and body. */
const send = (handle: Http.Handler, path: string, body: string, headers: Record<string, string>) => Effect.promise(async () => {
  const r = await handle(new Request(`http://x${path}`, { method: "POST", headers, body }))
  return { status: r.status, applied: r.headers.get("preference-applied"), at: r.headers.get("trigger-at"), text: await r.text() }
})

// The 202s' headers, on an actor method's route and a function's.
const t3 = Effect.scoped(Effect.gen(function* () {
  const handle = yield* serve()
  const now = yield* send(handle, `/tpclerk/${k}/note`, '{"n":3}', { prefer: "respond-async" })
  assert.deepEqual([now.status, now.applied, now.at], [202, "respond-async", null])
  const later = yield* send(handle, `/tpclerk/${k}/note`, '{"n":4}', { prefer: "respond-async", "trigger-at": "2099-12-24 10:00:00.5+01:00" })
  assert.deepEqual([later.status, later.applied, later.at], [202, "respond-async", "2099-12-24T09:00:00.500Z"])
  const fnNow = yield* send(handle, "/fn/tpRecord", '{"n":5}', { prefer: "respond-async" })
  assert.deepEqual([fnNow.status, fnNow.applied, fnNow.at], [202, "respond-async", null])
  const fnLater = yield* send(handle, "/fn/tpRecord", '{"n":6}', { prefer: "respond-async", "trigger-at": "2099-12-24t09:00:00z" })
  assert.deepEqual([fnLater.status, fnLater.applied, fnLater.at], [202, "respond-async", "2099-12-24T09:00:00.000Z"])
  // (a submission's 202 answers no preference: it carries none)
  assert.equal((yield* send(handle, `/tpclerk/${k}/note/receipts`, '{"n":7}', {})).applied, null)
}))

// Strict RFC 3339, and a bad Trigger-At refused before anything is looked up.
const t4 = Effect.scoped(Effect.gen(function* () {
  const good: ReadonlyArray<readonly [string, string]> = [
    ["2026-12-24T09:00:00Z", "2026-12-24T09:00:00.000Z"], ["2026-12-24t09:00:00z", "2026-12-24T09:00:00.000Z"],
    ["2026-12-24 09:00:00.123456Z", "2026-12-24T09:00:00.123Z"], ["2026-12-24T09:00:00-05:30", "2026-12-24T14:30:00.000Z"],
    ["2028-02-29T00:00:00+00:00", "2028-02-29T00:00:00.000Z"], ["2000-02-29T23:59:59Z", "2000-02-29T23:59:59.000Z"]
  ]
  for (const [text, iso] of good) assert.equal(Http.parseRfc3339(text)?.toISOString(), iso, text)
  const bad = ["1", "Dec 24 2026", "2026-12-24", "2026-12-24T09:00Z", "2026-12-24T09:00:00", "2026-12-24T09:00:00+0100", "2026-12-24T09:00:00.Z",
    "2026-02-30T00:00:00Z", "2027-02-29T00:00:00Z", "1900-02-29T00:00:00Z", "2026-13-01T00:00:00Z", "2026-12-24T24:00:00Z", "2026-12-24T09:60:00Z",
    "2026-12-24T09:00:60Z", "2026-12-24T09:00:00+24:00", "2026-12-24T09:00:00+01:60", " 2026-12-24T09:00:00Z", "2026-12-24T09:00:00Z ", "2026-12-24_09:00:00Z", ""]
  for (const text of bad) assert.equal(Http.parseRfc3339(text), undefined, `parsed ${JSON.stringify(text)}`)
  const handle = yield* serve()
  for (const text of ["1", "Dec 24 2026", "2026-12-24T09:00Z", "2026-02-30T00:00:00Z"]) {
    assert.equal((yield* send(handle, `/tpclerk/${k}/note`, '{"n":8}', { prefer: "respond-async", "trigger-at": text })).status, 400, text)
    assert.equal((yield* send(handle, "/fn/tpRecord", '{"n":8}', { prefer: "respond-async", "trigger-at": text })).status, 400, text)
  }
  // (before the actor, method or function is looked up: a bad time on routes that name nothing is 400, not 404)
  assert.equal((yield* send(handle, `/nosuch/${k}/note`, "{}", { "trigger-at": "soon" })).status, 400)
  assert.equal((yield* send(handle, `/tpclerk/${k}/nosuch`, "{}", { "trigger-at": "soon" })).status, 400)
  assert.equal((yield* send(handle, "/fn/nosuch", "{}", { "trigger-at": "soon" })).status, 400)
  // (on every POST, whatever the path: creation, receipts, a path of no route, one not URI-encoded)
  for (const path of ["/nosuch", "/tpclerk", `/tpclerk/${k}/note/receipts`, `/tpclerk/${k}/note/receipts/h1`, "/a/b/c/d/e/f", "/fn", "/%E0%A4%A"])
    assert.equal((yield* send(handle, path, "{}", { "trigger-at": "soon" })).status, 400, path)
  // (a good one on a route that takes none is ignored: a creation still creates)
  assert.equal((yield* send(handle, "/tpclerk", '{"id":"e"}', { "trigger-at": "2099-12-24T09:00:00Z" })).status, 200)
  // (only an instant within four-digit years: its toISOString, the 202's echo, parses again)
  for (const [text, iso] of [["0000-01-01T00:00:00Z", "0000-01-01T00:00:00.000Z"], ["9999-12-31T23:59:59.999Z", "9999-12-31T23:59:59.999Z"],
    ["0000-01-01T00:59:59-01:00", "0000-01-01T01:59:59.000Z"], ["9999-12-31T23:59:59.9999+00:00", "9999-12-31T23:59:59.999Z"]] as const) {
    assert.equal(Http.parseRfc3339(text)?.toISOString(), iso, text)
    assert.equal(Http.parseRfc3339(iso)?.toISOString(), iso, `the echo of ${text} parses again`)
  }
  for (const text of ["9999-12-31T23:59:59-23:59", "0000-01-01T00:00:00+01:00", "9999-12-31T23:59:59-00:01", "0000-01-01T00:00:00.000+00:01"])
    assert.equal(Http.parseRfc3339(text), undefined, `parsed ${text}, outside four-digit years`)
  assert.equal((yield* send(handle, `/tpclerk/${k}/note`, '{"n":8}', { prefer: "respond-async", "trigger-at": "9999-12-31T23:59:59-23:59" })).status, 400)
  const last = yield* send(handle, `/tpclerk/${k}/note`, '{"n":8}', { prefer: "respond-async", "trigger-at": "9999-12-31T23:59:59.999Z" })
  assert.deepEqual([last.status, last.at], [202, "9999-12-31T23:59:59.999Z"])
}))

// A 202 without the protocol's headers is a defect, not a kept call.
const t5 = Effect.gen(function* () {
  const answer = (headers: Record<string, string>) => async () => new Response("null", { status: 202, headers: { "content-type": "application/json", ...headers } })
  const dies = (fetch: (r: Request) => Promise<Response>, e: Effect.Effect<void, unknown, any>, what: RegExp) => Effect.gen(function* () {
    const exit = yield* Effect.exit(Effect.provide(e, caller(fetch).layer) as Effect.Effect<void, unknown>)
    assert.ok(Exit.isFailure(exit) && Cause.hasDies(exit.cause), `it did not die: ${String(exit)}`)
    assert.match(String(exit.cause), what)
  })
  const at = new Date("2099-12-24T09:00:00.000Z")
  const trigger = Actor.client(Clerk)({ id: "d" }).note.trigger({ n: 9 })
  const triggerAt = Actor.client(Clerk)({ id: "d" }).note.triggerAt(at, { n: 9 })
  const fnAt = Fn.client(Record).triggerAt(at, { n: 9 })
  yield* dies(answer({}), trigger, /Preference-Applied/)
  yield* dies(answer({}), triggerAt, /Preference-Applied/)
  yield* dies(answer({ "preference-applied": "respond-async" }), triggerAt, /no Trigger-At/)
  yield* dies(answer({ "preference-applied": "respond-async", "trigger-at": "2099-12-24T09:00:01.000Z" }), triggerAt, /Trigger-At: 2099-12-24T09:00:01/)
  yield* dies(answer({ "preference-applied": "respond-async" }), fnAt, /no Trigger-At/)
  // (an older server that runs the call now: 200 with its result)
  yield* dies(async () => new Response("9", { status: 200, headers: { "content-type": "application/json" } }), triggerAt, /answered 200/)
  // the control: the protocol's headers pass
  const fine = answer({ "preference-applied": "respond-async", "trigger-at": at.toISOString() })
  yield* Effect.provide(Effect.all([trigger, triggerAt, fnAt]), caller(fine).layer)
})

await Effect.runPromise(Effect.gen(function* () {
  yield* check("TP-1 Http.provider's trigger returns once the server has the call: the caller gone at once, it runs once (memory)", t1)
  yield* check("TP-2 on SQLite, the server stopped at once after trigger returned and restarted: it runs once", t2)
  yield* check("TP-3 a 202 answering Prefer: respond-async carries Preference-Applied, and for a Trigger-At the time kept (toISOString)", t3)
  yield* check("TP-4 Trigger-At is RFC 3339, strictly, within four-digit years (Http.parseRfc3339), and on every POST a bad one is 400 before anything else", t4)
  yield* check("TP-5 Http.provider's trigger and triggerAt die on a 202 without Preference-Applied or the Trigger-At echo", t5)
}))
process.exit(failed ? 1 : 0)
