// Ticket 126 (decision 714) on Cloudflare (Miniflare): the idempotency key a caller gives is one call per (actor,
// method, key) within the receipt retention, as on every provider (code/shem/test/same-key.ts on memory and SQLite).
// The Worker hosts `samekey` (as code/shem/test/same-key-app.ts has it), called three ways: `Http.provider` over the
// Worker's routes (`POST /<actor>/<key>/<method>`, its `/receipts`), a plain `Idempotency-Key` header, and Effect code
// in the Worker (`keyednext`, a function that calls `next` with `Idempotency.withIdempotencyKey`).
// - CF-SK1 the same key after the end: `next` twice with one key answers 1 twice, the count 1; another key runs (2).
// - CF-SK2 the same key during the run: a `watch` held open, then one with its key: the second hears the first's 0
//   and, once `release` ends the one open watch (1), the same end; a third after the end hears 0 and the kept end,
//   and opens nothing (`release` answers 0).
// - CF-SK3 the key is per method: `next`, then `add` with the key, both run.
// - CF-SK4 past the retention (a Worker whose `receiptRetention` is 300 ms) the same key runs again.
// - CF-SK5 a submission with the key is the same call as a call with it.
// (CF-SK1, SK3 and SK4 run through `Http.provider`, a plain header on `POST /<actor>/<key>/<method>`, and the Worker's own
// `POST /call` route with the header; SK2 and SK5 through `Http.provider`.)
// - CF-SK6 Effect code in the Worker: `next` with a key given, twice, runs once; an implementation's own key, passed
//   on (`samekeypair` calls `next` twice under it), is two calls.
// `SHEM_SAME_KEY_SRC`: the provider's source folder to bundle (test/same-key-mutants.mjs's copies); else ../src.
// Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Deferred, Effect, Fiber, Layer, Logger } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Http, Idempotency, Invocation, ShemProvider } from "shem"
import { SameKey } from "./same-key-app.mjs"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const src = process.env.SHEM_SAME_KEY_SRC ?? new URL("../src", import.meta.url).pathname
const source = (retention) => `
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, Idempotency, Method, ShemProvider } from "shem"
import { host } from "./shem-cloudflare.js"
const SameKey = Actor.define("samekey", { make: { id: Schema.String }, methods: {
  next: { result: Schema.Number }, add: { argument: { by: Schema.Number }, result: Schema.Number },
  watch: { emits: Schema.Number, result: Schema.Number }, release: { result: Schema.Number }, get: { result: Schema.Number } } })
const sameKey = Actor.implement(SameKey)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: {
  next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
  add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }),
  watch: Method.implement(SameKey.methods.watch)({ on: { start: ({ emit }) => [emit(0)] } }),
  release: ({ serving, succeedFor, succeed }) => { const open = Object.values(serving.watch); return [...open.map((h) => succeedFor(h, open.length)), succeed(open.length)] },
  get: ({ state, succeed }) => [succeed(state)] } })
const KeyedNext = Fn.define("keyednext", { argument: { id: Schema.String, key: Schema.String }, result: Schema.Number })
const keyedNext = Fn.implement(KeyedNext)(({ id, key }) => Actor.client(SameKey)({ id }).next().pipe(Idempotency.withIdempotencyKey(key))).pipe(Layer.provide(ShemProvider.remote({ actors: [SameKey] })))
const Pair = Fn.define("samekeypair", { argument: { id: Schema.String }, result: Schema.Array(Schema.Number) })
const pair = Fn.implement(Pair)(({ id }) => Effect.gen(function* () { const c = Actor.client(SameKey)({ id }); return [yield* c.next(), yield* c.next()] })).pipe(Layer.provide(ShemProvider.remote({ actors: [SameKey] })))
const hosted = host({ actors: [sameKey], functions: Layer.mergeAll(keyedNext, pair)${retention === undefined ? "" : `, receiptRetention: ${JSON.stringify(retention)}`} })
export const ShemActor = hosted.ShemActor
export default hosted.worker
`
const dir = tempDir(join(tmpdir(), "shem-cf-same-key-"))
const worker = async (name, retention) => {
  const out = join(dir, `${name}.mjs`)
  await build({ stdin: { contents: source(retention), resolveDir: src, loader: "ts" }, bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
    outfile: out, external: ["cloudflare:*"], logLevel: "error" })
  return new Miniflare({ modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"], durableObjects: { SHEM: "ShemActor" } })
}
const plain = await worker("plain")
const short = await worker("short", "300 millis")
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const within = (e, what) => Effect.timeoutOrElse(e, { duration: "30 seconds", orElse: () => Effect.die(new Error(`${what}: waited for ever`)) })
const keyed = (key) => (e) => Idempotency.withIdempotencyKey(e, key)
/** A caller through `Http.provider` over Worker `mf`. */
const providerCaller = (mf) => {
  const client = ShemProvider.remote({ actors: [SameKey] }).pipe(Layer.provideMerge(Http.provider("http://shem", { fetch: (i, init) => mf.dispatchFetch(i, init) })), Layer.provide(Logger.layer([])))
  const run = (e) => Effect.runPromise(Effect.provide(e, client))
  const c = (id) => Actor.client(SameKey)({ id })
  return {
    next: (id, key) => run(keyed(key)(c(id).next())),
    add: (id, by, key) => run(keyed(key)(c(id).add({ by }))),
    release: (id) => run(c(id).release()),
    get: (id) => run(c(id).get()),
    submitNext: (id, key) => run(Effect.flatMap(keyed(key)(c(id).next.submit()), (r) => Effect.flatMap(Invocation.attach(SameKey)(r), (x) => x))),
    // a watch, started: its elements so far (once its first is heard, or its end), and its end
    watch: (id, key) => Effect.runPromise(Effect.gen(function* () {
      const elements = []
      const heard = yield* Deferred.make()
      const fiber = yield* Effect.forkDetach(Effect.provide(Ch.runForEach(keyed(key)(c(id).watch()), (e) => Effect.andThen(Effect.sync(() => { elements.push(e) }), Deferred.succeed(heard, undefined))), client))
      yield* within(Effect.raceFirst(Deferred.await(heard), Effect.ignore(Fiber.await(fiber))), "a watch's first element")
      return { elements: [...elements], end: () => Effect.runPromise(within(Fiber.join(fiber), "a watch's end")) }
    }))
  }
}
const segment = (id) => encodeURIComponent(`arg:${JSON.stringify({ id })}`)
const posted = async (mf, path, key, body) => {
  const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", headers: { "content-type": "application/json", ...(key !== undefined ? { "idempotency-key": key } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30_000) })
  const text = await r.text()
  if (r.status !== 200) throw new Error(`${path}: ${r.status} ${text}`)
  return JSON.parse(text)
}
const headerCaller = (mf, fallback) => ({ ...fallback, next: (id, key) => posted(mf, `/samekey/${segment(id)}/next`, key), add: (id, by, key) => posted(mf, `/samekey/${segment(id)}/add`, key, { by }) })
/** A caller through the Worker's own `POST /call` route (`{ actor, key, method, argument }`), its key a header. */
const routeCaller = (mf, fallback) => {
  const call = async (id, method, argument, key) => {
    const r = await posted(mf, "/call", key, { actor: "samekey", key: `arg:${JSON.stringify({ id })}`, method, argument })
    if (r?._tag !== "Success") throw new Error(`POST /call: ${JSON.stringify(r)}`)
    return r.value
  }
  return { ...fallback, next: (id, key) => call(id, "next", undefined, key), add: (id, by, key) => call(id, "add", { by }, key) }
}

const sk1 = async (c, p) => {
  assert.equal(await c.next(`${p}a`, "k1"), 1, "the first call")
  assert.equal(await c.next(`${p}a`, "k1"), 1, "the same key after its end: the kept end, not a second run")
  assert.equal(await c.get(`${p}a`), 1, "it ran once")
  assert.equal(await c.next(`${p}a`, "k2"), 2, "another key: another call")
}
const sk2 = async (c, p) => {
  const first = await c.watch(`${p}w`, "kw")
  const second = await c.watch(`${p}w`, "kw")
  assert.deepEqual(second.elements, [0], "the same key during the run: attached, told what the call emitted")
  assert.equal(await c.release(`${p}w`), 1, "one watch open: the same key during the run attached to it rather than run it again")
  assert.equal(await first.end(), 1)
  assert.equal(await second.end(), 1, "the attached call hears the first call's end")
  const third = await c.watch(`${p}w`, "kw")
  assert.deepEqual(third.elements, [0], "after its end: its kept elements")
  assert.equal(await third.end(), 1, "after its end: its kept end")
  assert.equal(await c.release(`${p}w`), 0, "after its end: nothing opened again")
}
const sk3 = async (c, p) => {
  assert.equal(await c.next(`${p}m`, "km"), 1)
  assert.equal(await c.add(`${p}m`, 10, "km"), 11, "another method with the same key: another call")
}
const sk4 = async (c, p) => {
  assert.equal(await c.next(`${p}r`, "kr"), 1)
  // (within the retention the kept end is the first check's, under the default retention: asked here,
  // under a retention this short, it would race the clock)
  // (the retention, 300 ms, let pass: the law's own precondition, not a wait for a race)
  await new Promise((r) => setTimeout(r, 600))
  assert.equal(await c.next(`${p}r`, "kr"), 2, "past the retention: the same key runs again")
}
const sk5 = async (c, p) => {
  assert.equal(await c.next(`${p}s`, "ks"), 1)
  assert.equal(await c.submitNext(`${p}s`, "ks"), 1, "a submission with the key hears the kept end")
  assert.equal(await c.get(`${p}s`), 1, "and runs nothing")
}
const saved = console.error
try {
  if (process.env.SHEM_SAME_KEY_LOUD !== "1") console.error = () => {}
  const viaProvider = providerCaller(plain), viaHeader = headerCaller(plain, viaProvider)
  const shortProvider = providerCaller(short), shortHeader = headerCaller(short, shortProvider)
  const viaRoute = routeCaller(plain, viaProvider), shortRoute = routeCaller(short, shortProvider)
  for (const [via, c, s] of [["http", viaProvider, shortProvider], ["header", viaHeader, shortHeader], ["call-route", viaRoute, shortRoute]]) {
    await check(`CF-SK1 cloudflare ${via}: the same key after the end hears the kept end and runs nothing`, () => sk1(c, via))
    if (via === "http") await check(`CF-SK2 cloudflare ${via}: the same key during the run attaches to it`, () => sk2(c, via))
    await check(`CF-SK3 cloudflare ${via}: the key is per method`, () => sk3(c, via))
    await check(`CF-SK4 cloudflare ${via}: past the retention the same key runs again`, () => sk4(s, via))
    if (via === "http") await check(`CF-SK5 cloudflare ${via}: a submission with the key is the same call`, () => sk5(c, via))
  }
  await check("CF-SK6 cloudflare effect: Effect code in the Worker giving a key runs once; an implementation's own key, passed on, is two calls", async () => {
    assert.equal(await posted(plain, "/fn/keyednext", undefined, { id: "e", key: "ke" }), 1, "the first call")
    assert.equal(await posted(plain, "/fn/keyednext", undefined, { id: "e", key: "ke" }), 1, "the same key after its end, from Effect code in the Worker: the kept end, not a second run")
    assert.equal(await viaProvider.get("e"), 1, "it ran once")
    assert.deepEqual(await posted(plain, "/fn/samekeypair", "kp", { id: "p" }), [1, 2], "two calls under an implementation's own key are two calls")
  })
} finally { console.error = saved; await plain.dispose(); await short.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
