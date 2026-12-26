// Ticket 126 (decision 714) on Cloudflare (Miniflare): the idempotency key a caller gives is one call per (actor,
// method, key) within the callee's window, as on every provider (code/shem/test/same-key.ts on memory and SQLite).
// The Worker hosts `samekey` (as code/shem/test/same-key-app.ts has it), called three ways: `Http.provider` over the
// Worker's routes (`POST /<actor>/<key>/<method>`, its `/receipts`), a plain `Idempotency-Key` header, and Effect code
// in the Worker (`keyednext`, a function that calls `next` with `Idempotency.withIdempotencyKey`).
// - CF-SK1 the same key after the end: `next` twice with one key answers 1 twice, the count 1; another key runs (2).
// - CF-SK2 the same key during the run: a `watch` held open, then one with its key: the second hears the first's 0
//   and, once `release` ends the one open watch (1), the same end; a third after the end hears 0 and the kept end,
//   and opens nothing (`release` answers 0).
// - CF-SK3 the key is per method: `next`, then `add` with the key, both run.
// - CF-SK4 within the window (a Worker whose `callTableBounds` hold two calls) the kept end; once two later calls have
//   evicted it, the same key runs again (no first send given, so no watermark refuses it).
// - CF-SK5 a submission with the key is the same call as a call with it.
// (CF-SK1, SK3 and SK4 run through `Http.provider`, a plain header on `POST /<actor>/<key>/<method>`, and the Worker's own
// `POST /call` route with the header; SK2 and SK5 through `Http.provider`.)
// - CF-SK6 Effect code in the Worker: `next` with a key given, twice, runs once; an implementation's own key, passed
//   on (`samekeypair` calls `next` twice under it), is two calls.
// - CF-SK7 a trigger with the key is the same call (ticket 141): two triggers of `next` and a call with one key run it
//   once; a trigger with a call's key after its end runs nothing. Through `Http.provider`, a plain header
//   (`Prefer: respond-async`), the Worker's `POST /call` route with it, and Effect code in the Worker (`keyedtrigger`:
//   two triggers and a call with one key).
// - CF-SK8 a timed call (`triggerAt`) with the key is the same call: two timers of `next` with one key, then one of
//   `add` (100) with none due a second after them; once that has run the count is 101, one run of `next`. Through
//   `Http.provider`, a plain header (`Trigger-At`), `POST /call` with it, and Effect code in the Worker (`keyedtimers`
//   sets the three).
// - CF-SK9 an end past the table's per-entry bound (a Worker whose `endBytes` is 8) is kept only as "ran": the same key
//   after it hears `Unconfirmed`, and nothing runs again. Through `Http.provider`, a plain header and `POST /call`.
// - CF-SK10 the watermark (decision 791): with a window of one call, two calls of `next` evict the first; an `add` as an
//   actor's request carries it (its scope and first send), delivered to the actor's object as another object delivers
//   one, first sent before the evicted call's first send is refused unrun, and one first sent after runs.
// - CF-SK11 `host` refuses `callTableBounds` that are not an object, hold a key of no bound, or bound something by no
//   whole number of at least one, naming the option.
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
const source = (options) => `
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
const KeyedTrigger = Fn.define("keyedtrigger", { argument: { id: Schema.String, key: Schema.String }, result: Schema.Number })
const keyedTrigger = Fn.implement(KeyedTrigger)(({ id, key }) => Effect.gen(function* () {
  const c = Actor.client(SameKey)({ id })
  yield* c.next.trigger().pipe(Idempotency.withIdempotencyKey(key))
  yield* c.next.trigger().pipe(Idempotency.withIdempotencyKey(key))
  return yield* c.next().pipe(Idempotency.withIdempotencyKey(key))
})).pipe(Layer.provide(ShemProvider.remote({ actors: [SameKey] })))
const KeyedTimers = Fn.define("keyedtimers", { argument: { id: Schema.String, key: Schema.String, at: Schema.Number } })
const keyedTimers = Fn.implement(KeyedTimers)(({ id, key, at }) => Effect.gen(function* () {
  const c = Actor.client(SameKey)({ id })
  yield* c.next.triggerAt(new Date(at)).pipe(Idempotency.withIdempotencyKey(key))
  yield* c.next.triggerAt(new Date(at)).pipe(Idempotency.withIdempotencyKey(key))
  yield* c.add.triggerAt(new Date(at + 1000), { by: 100 })
})).pipe(Layer.provide(ShemProvider.remote({ actors: [SameKey] })))
const hosted = host({ actors: [sameKey], functions: Layer.mergeAll(keyedNext, pair, keyedTrigger, keyedTimers)${options === undefined ? "" : `, ...${JSON.stringify(options)}`} })
export const ShemActor = hosted.ShemActor
// (\`host\`'s refusals of table bounds, read at /bounds-refusals: CF-SK11)
export default { fetch: (request, env, ctx) => new URL(request.url).pathname !== "/bounds-refusals" ? hosted.worker.fetch(request, env, ctx) : Response.json(
  [[], { count: 0 }, { bytes: 1.5 }, { endBytes: -1 }, { count: "many" }, { counts: 2 }].map((b) => { try { host({ actors: [sameKey], callTableBounds: b }); return "taken" } catch (e) { return String(e.message) } })) }
`
const dir = tempDir(join(tmpdir(), "shem-cf-same-key-"))
const worker = async (name, options) => {
  const out = join(dir, `${name}.mjs`)
  await build({ stdin: { contents: source(options), resolveDir: src, loader: "ts" }, bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
    outfile: out, external: ["cloudflare:*"], logLevel: "error" })
  return new Miniflare({ modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"], durableObjects: { SHEM: "ShemActor" } })
}
const plain = await worker("plain")
// (Workers whose actors' tables hold two calls, keep no end past 8 bytes, or hold one call)
const short = await worker("window", { callTableBounds: { count: 2 } })
const ran = await worker("ran", { callTableBounds: { endBytes: 8 } })
const one = await worker("one", { callTableBounds: { count: 1 } })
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
    // a trigger (fire and forget) of `next`, or of `add` by `by`, with the key given (or none), at `at` if given
    trigger: (id, key, by, at) => {
      const t = by === undefined ? (at === undefined ? c(id).next.trigger() : c(id).next.triggerAt(at)) : (at === undefined ? c(id).add.trigger({ by }) : c(id).add.triggerAt(at, { by }))
      return run(Effect.asVoid(key === undefined ? t : keyed(key)(t)))
    },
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
// (a trigger: `Prefer: respond-async`, at a `Trigger-At` if given, answered 202)
const triggered = async (mf, id, key, by, at) => {
  const method = by === undefined ? "next" : "add"
  const headers = { "content-type": "application/json", prefer: "respond-async", ...(key === undefined ? {} : { "idempotency-key": key }), ...(at === undefined ? {} : { "trigger-at": at.toISOString() }) }
  const r = await mf.dispatchFetch(`http://shem/samekey/${segment(id)}/${method}`, { method: "POST", headers, ...(by === undefined ? {} : { body: JSON.stringify({ by }) }), signal: AbortSignal.timeout(30_000) })
  const text = await r.text()
  if (r.status !== 202) throw new Error(`a trigger of ${method}: ${r.status} ${text}`)
}
const headerCaller = (mf, fallback) => ({ ...fallback, next: (id, key) => posted(mf, `/samekey/${segment(id)}/next`, key), add: (id, by, key) => posted(mf, `/samekey/${segment(id)}/add`, key, { by }),
  trigger: (id, key, by, at) => triggered(mf, id, key, by, at) })
/** A caller through the Worker's own `POST /call` route (`{ actor, key, method, argument }`), its key a header. */
const routeCaller = (mf, fallback) => {
  const call = async (id, method, argument, key) => {
    const r = await posted(mf, "/call", key, { actor: "samekey", key: `arg:${JSON.stringify({ id })}`, method, argument })
    if (r?._tag !== "Success") throw new Error(`POST /call: ${JSON.stringify(r)}`)
    return r.value
  }
  // (a trigger: `Prefer: respond-async`, at a `Trigger-At` if given, answered 202)
  const trigger = async (id, key, by, at) => {
    const headers = { "content-type": "application/json", prefer: "respond-async", ...(key === undefined ? {} : { "idempotency-key": key }), ...(at === undefined ? {} : { "trigger-at": at.toISOString() }) }
    const r = await mf.dispatchFetch("http://shem/call", { method: "POST", headers, body: JSON.stringify({ actor: "samekey", key: `arg:${JSON.stringify({ id })}`, method: by === undefined ? "next" : "add", ...(by === undefined ? {} : { argument: { by } }) }), signal: AbortSignal.timeout(30_000) })
    const text = await r.text()
    if (r.status !== 202) throw new Error(`POST /call, a trigger: ${r.status} ${text}`)
  }
  return { ...fallback, next: (id, key) => call(id, "next", undefined, key), add: (id, by, key) => call(id, "add", { by }, key), trigger }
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
  assert.equal(await c.next(`${p}r`, "ka"), 2)
  assert.equal(await c.next(`${p}r`, "kr"), 1, "within the window: the kept end")
  assert.equal(await c.next(`${p}r`, "kb"), 3)
  assert.equal(await c.next(`${p}r`, "kc"), 4)
  assert.equal(await c.next(`${p}r`, "kb"), 3, "the window holds the latest two")
  assert.equal(await c.next(`${p}r`, "kr"), 5, "evicted, with no first send given: the same key runs again")
}
const sk5 = async (c, p) => {
  assert.equal(await c.next(`${p}s`, "ks"), 1)
  assert.equal(await c.submitNext(`${p}s`, "ks"), 1, "a submission with the key hears the kept end")
  assert.equal(await c.get(`${p}s`), 1, "and runs nothing")
}
// (a trigger's run is not answered: its effect is seen in the count, read until it reaches `least`, within 30 s)
const countReaches = async (c, id, least) => {
  const until = Date.now() + 30_000
  for (;;) {
    const n = await c.get(id)
    if (n >= least) return n
    if (Date.now() > until) throw new Error(`the count of ${id} reaching ${least}: waited for ever (${n})`)
    await new Promise((r) => setTimeout(r, 20))
  }
}
const sk7 = async (c, p) => {
  // (each wire to one actor is applied in the order sent: the triggers before the call, the call before the read)
  await c.trigger(`${p}t`, "kt")
  await c.trigger(`${p}t`, "kt")
  assert.equal(await c.next(`${p}t`, "kt"), 1, "a call with the triggers' key: the one run's end, kept (or attached to)")
  assert.equal(await c.get(`${p}t`), 1, "two triggers and a call with one key: it ran once")
  assert.equal(await c.next(`${p}t2`, "kc"), 1)
  await c.trigger(`${p}t2`, "kc")
  assert.equal(await c.next(`${p}t2`, "other"), 2, "a trigger with a call's key after its end runs nothing")
}
const sk8 = async (c, p) => {
  // (timers due ahead, the unkeyed one a second after the keyed two, so once it has run both have fired)
  const at = Date.now() + 500
  await c.trigger(`${p}ta`, "ka", undefined, new Date(at))
  await c.trigger(`${p}ta`, "ka", undefined, new Date(at))
  await c.trigger(`${p}ta`, undefined, 100, new Date(at + 1000))
  assert.equal(await countReaches(c, `${p}ta`, 100), 101, "two timed calls with one key: one ran")
}
// (the reason of a refusal: the error's, or the one in an answer's body that a plain header or `POST /call` shows)
const reasonOf = (e) => e?.reason?._tag ?? /"reason":\{"_tag":"(\w+)"/.exec(String(e?.message ?? e))?.[1]
const sk9 = async (c, p) => {
  assert.equal(await c.next(`${p}e`, "ke"), 1, "the first call answered as it ran")
  const again = await c.next(`${p}e`, "ke").then((v) => ({ v }), (e) => ({ e }))
  assert.equal(again.e === undefined ? undefined : reasonOf(again.e), "Unconfirmed", `the same key after an end kept only as "ran": Unconfirmed, not ${again.e === undefined ? `answered ${again.v}` : String(again.e?.message ?? again.e).slice(0, 300)}`)
  assert.equal(await c.get(`${p}e`), 1, "kept as ran: it ran once")
}
const sk10 = async (mf, c) => {
  assert.equal(await c.next("m", "k1"), 1)
  assert.equal(await c.next("m", "k2"), 2, "a window of one: the first call evicted")
  const ns = await mf.getDurableObjectNamespace("SHEM")
  const name = `samekey/arg:${JSON.stringify({ id: "m" })}`
  // (an `add` as an actor's request carries it: its scope (the calling actor) and its first send; replied to no one)
  const add = (handle, by, sent) => ns.get(ns.idFromName(name)).fetch("https://shem/deliver", { method: "POST",
    body: JSON.stringify({ name, wire: { t: "invoke", handle, method: "add", argument: { by }, key: handle, replyTo: { kind: "void" }, scope: "asker/one", sent } }) }).then((r) => r.text())
  await add("wm-old", 100, 1)
  await add("wm-new", 10, Date.now() + 3_600_000)
  // (each wire to one actor applied in the order sent: both adds before this call)
  assert.equal(await c.next("m", "k3"), 13, "an actor's request first sent before the evicted call's first send is refused unrun (100 not added), one first sent after runs (10 added)")
}
const saved = console.error
try {
  if (process.env.SHEM_SAME_KEY_LOUD !== "1") console.error = () => {}
  const viaProvider = providerCaller(plain), viaHeader = headerCaller(plain, viaProvider)
  const shortProvider = providerCaller(short), shortHeader = headerCaller(short, shortProvider)
  const viaRoute = routeCaller(plain, viaProvider), shortRoute = routeCaller(short, shortProvider)
  const ranProvider = providerCaller(ran), ranHeader = headerCaller(ran, ranProvider), ranRoute = routeCaller(ran, ranProvider)
  for (const [via, c, s, r] of [["http", viaProvider, shortProvider, ranProvider], ["header", viaHeader, shortHeader, ranHeader], ["call-route", viaRoute, shortRoute, ranRoute]]) {
    await check(`CF-SK1 cloudflare ${via}: the same key after the end hears the kept end and runs nothing`, () => sk1(c, via))
    if (via === "http") await check(`CF-SK2 cloudflare ${via}: the same key during the run attaches to it`, () => sk2(c, via))
    await check(`CF-SK3 cloudflare ${via}: the key is per method`, () => sk3(c, via))
    await check(`CF-SK4 cloudflare ${via}: within the window the kept end, evicted a second run`, () => sk4(s, via))
    if (via === "http") await check(`CF-SK5 cloudflare ${via}: a submission with the key is the same call`, () => sk5(c, via))
    await check(`CF-SK7 cloudflare ${via}: a trigger with the key is the same call`, () => sk7(c, via))
    await check(`CF-SK8 cloudflare ${via}: a timed call with the key is the same call`, () => sk8(c, via))
    await check(`CF-SK9 cloudflare ${via}: an end past the per-entry bound is kept as ran, the same key Unconfirmed`, () => sk9(r, via))
  }
  await check("CF-SK11 cloudflare host: callTableBounds not an object, with an unknown key, or no whole number of at least one, refused", async () => {
    const said = await (await plain.dispatchFetch("http://shem/bounds-refusals")).json()
    assert.equal(said.length, 6)
    assert.match(said[0], /^host: callTableBounds .* is not an object/, said[0])
    for (const [i, f] of [[1, "count 0"], [2, "bytes 1.5"], [3, "endBytes -1"], [4, "count many"]]) assert.match(said[i], new RegExp(`^host: CallTableBounds: ${f} is not a whole number of at least 1`), said[i])
    assert.match(said[5], /^host: callTableBounds: "counts" \(did you mean "count"\?\) is not an option/, said[5])
  })
  await check("CF-SK10 cloudflare http: an actor's request first sent before an evicted call is refused, one after runs", () => sk10(one, providerCaller(one)))
  await check("CF-SK6 cloudflare effect: Effect code in the Worker giving a key runs once; an implementation's own key, passed on, is two calls", async () => {
    assert.equal(await posted(plain, "/fn/keyednext", undefined, { id: "e", key: "ke" }), 1, "the first call")
    assert.equal(await posted(plain, "/fn/keyednext", undefined, { id: "e", key: "ke" }), 1, "the same key after its end, from Effect code in the Worker: the kept end, not a second run")
    assert.equal(await viaProvider.get("e"), 1, "it ran once")
    assert.deepEqual(await posted(plain, "/fn/samekeypair", "kp", { id: "p" }), [1, 2], "two calls under an implementation's own key are two calls")
  })
  await check("CF-SK7 cloudflare effect: two triggers and a call with one key, from Effect code in the Worker, run once", async () => {
    assert.equal(await posted(plain, "/fn/keyedtrigger", undefined, { id: "et", key: "ket" }), 1, "a call with the triggers' key, from Effect code in the Worker: the one run's end")
    assert.equal(await viaProvider.get("et"), 1, "two triggers and a call with one key: it ran once")
  })
  await check("CF-SK8 cloudflare effect: two timed calls with one key, from Effect code in the Worker, run once", async () => {
    await posted(plain, "/fn/keyedtimers", undefined, { id: "eta", key: "keta", at: Date.now() + 500 })
    assert.equal(await countReaches(viaProvider, "eta", 100), 101, "two timed calls with one key: one ran")
  })
} finally { console.error = saved; await plain.dispose(); await short.dispose(); await ran.dispose(); await one.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
