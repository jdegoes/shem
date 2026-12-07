// Run the Cloudflare provider on Miniflare (workerd, locally): actors as
// Durable Objects, functions, actor-to-actor fetches, alarms as timers,
// streams to external callers.
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Miniflare } from "miniflare"
import { Effect, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Http, ShemProvider } from "shem"

const make = (persist) => new Miniflare({
  modules: true,
  scriptPath: new URL("../dist/worker.mjs", import.meta.url).pathname,
  compatibilityDate: "2026-08-01",
  compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" },
  ...(persist ? { durableObjectsPersist: persist } : {})
})
const mf = make()
const call = async (actor, key, method, argument) =>
  (await mf.dispatchFetch("http://shem/call", { method: "POST", body: JSON.stringify({ actor, key, method, argument }) })).json()
try {
  const key = 'upsert:{"start":5}'
  assert.deepEqual(await call("counter", key, "next"), { _tag: "Success", value: 6 })
  assert.deepEqual(await call("counter", key, "next"), { _tag: "Success", value: 7 })
  console.log("ok - CF1 an actor is a Durable Object; its state persists")
  assert.deepEqual(await call("desk", "upsert:", "quote", { item: "tea", wait: 5000 }), { _tag: "Success", value: "tea #1" })
  console.log("ok - CF2 a function, then an actor-to-actor request")
  const t0 = Date.now()
  assert.deepEqual(await call("alarm", "upsert:", "ring", { millis: 300 }), { _tag: "Success", value: "rang" })
  assert.ok(Date.now() - t0 >= 250)
  console.log("ok - CF3 timers are Durable Object alarms")
  const res = await mf.dispatchFetch("http://shem/call", { method: "POST", body: JSON.stringify({ actor: "ticker", key: "upsert:", method: "count", argument: { to: 3 } }) })
  assert.equal(res.headers.get("content-type"), "application/x-ndjson")
  const lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l))
  assert.deepEqual(lines, [{ element: 1 }, { element: 2 }, { element: 3 }, { _tag: "Success", value: "done" }])
  console.log("ok - CF4 a streaming method streams to an external caller (NDJSON)")
  const prompt = await mf.dispatchFetch("http://shem/call", { method: "POST", body: JSON.stringify({ actor: "harness", key: 'upsert:{"instructions":"Echo.","workspace":null}', method: "prompt", argument: { text: "hi" } }) })
  const events = (await prompt.text()).trim().split("\n").map((l) => JSON.parse(l))
  assert.deepEqual(events[0], { element: { type: "text", text: "heard: 1" } })
  assert.equal(events[events.length - 1].value.text, "heard: 1")
  console.log("ok - CF6 a harness runs on Cloudflare: its model turns are streaming function calls")
  const status = async (body) => (await mf.dispatchFetch("http://shem/call", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) })).status
  assert.equal(await status("{not json"), 400)
  assert.equal(await status({ actor: "nobody", key: "upsert:", method: "x" }), 404)
  assert.equal(await status({ actor: "counter", key: key, method: "nope" }), 404)
  assert.equal(await status({ actor: "desk", key: "upsert:", method: "quote", argument: { item: 5 } }), 400)
  assert.equal(await status({ actor: "counter", key: "upsert:", method: "next" }), 400)
  assert.equal(await status({ actor: "counter", key: "create:nope", method: "next" }), 404)
  assert.deepEqual(await call("counter", 'upsert:{ "start": 5.0 }', "next"), { _tag: "Success", value: 8 })
  console.log("ok - CF7 the worker answers as Http does: 400 for what does not decode, 404 for what is not there; keys respelled")
  const wsKey = 'upsert:{"name":"cf"}'
  const scribeKey = "upsert:" + JSON.stringify({ instructions: "Scribe.", workspace: { actor: "workspace", key: wsKey } })
  const noted = (await (await mf.dispatchFetch("http://shem/call", { method: "POST", body: JSON.stringify({ actor: "scribe", key: scribeKey, method: "prompt", argument: { text: "Note it." } }) })).text()).trim().split("\n").map((l) => JSON.parse(l))
  assert.equal(noted[noted.length - 1].value.text, "noted")
  assert.deepEqual(await call("workspace", wsKey, "read", { path: "note.md" }), { _tag: "Success", value: "from the scribe" })
  console.log("ok - CF8 a harness with a workspace (Workspace.files: files in the object's storage)")
  // CF9. Effect code elsewhere calls these actors with Shem's client API, through Http.provider
  const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number } } })
  const Ticker = Actor.define("ticker", { methods: { count: { argument: { to: Schema.Number }, yields: Schema.Number, result: Schema.String } } })
  const client = ShemProvider.remote({ actors: [Counter, Ticker] }).pipe(Layer.provideMerge(Http.provider("http://shem", { fetch: (url, init) => mf.dispatchFetch(url, init) })))
  const [n, ticks] = await Effect.runPromise(Effect.gen(function* () {
    const c = yield* Actor.client(Counter)({ start: 100 })
    yield* c.next()
    const t = yield* Actor.client(Ticker)()
    return [yield* c.next(), Array.from(yield* Ch.runCollect(t.count({ to: 2 })))]
  }).pipe(Effect.provide(client)))
  assert.deepEqual([n, ticks], [102, [1, 2]])
  console.log("ok - CF9 Effect code elsewhere calls Cloudflare-hosted actors with the client API (Http.provider)")
  const st = async (init, path = "/counter/upsert%3A%7B%22start%22%3A1%7D/next") => (await mf.dispatchFetch(`http://shem${path}`, init)).status
  assert.equal(await st({ method: "GET" }), 405)
  assert.equal(await st({ method: "POST", body: "5" }), 400)                                  // next takes no argument
  assert.equal(await st({ method: "POST" }, "/counter/upsert%3A%7B%22start%22%3A1%7D/constructor"), 404)
  assert.equal(await st({ method: "POST", body: "null" }, "/call"), 400)
  console.log("ok - CF10 the Worker's routes answer as Http.handler does: 405, 400 for an argument where none is taken, 404 for Object's names")
} finally { await mf.dispose() }

// CF5. Recovery: the process dies while a job's function call runs; a new
// process over the same storage re-runs the call when the job is next used.
const dir = mkdtempSync(join(tmpdir(), "shem-cf-"))
const callOn = async (m, actor, key, method, argument) =>
  (await m.dispatchFetch("http://shem/call", { method: "POST", body: JSON.stringify({ actor, key, method, argument }) })).json()
const first = make(dir)
await callOn(first, "job", "upsert:", "result")          // the job exists and is warm
void callOn(first, "job", "upsert:", "run", { millis: 1000 }).catch(() => undefined)
await new Promise((resolve) => setTimeout(resolve, 200))
await first.dispose()                                   // the work never answered
const second = make(dir)
try {
  assert.deepEqual(await callOn(second, "job", "upsert:", "result"), { _tag: "Success", value: "none" })
  let result = "none"
  for (let i = 0; i < 80 && result === "none"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    result = (await callOn(second, "job", "upsert:", "result")).value
  }
  assert.equal(result, "worked")
  console.log("ok - CF5 a function call cut off by a restart runs again (recovery)")
} finally { await second.dispose() }
