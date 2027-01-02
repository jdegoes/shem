// Ticket 126 (decision 714) on Golem: the idempotency key a caller gives is one call per (actor, method, key) within
// the receipt retention, as on every provider (code/shem/test/same-key.ts). `samekey` (src/same-key-app.ts) is called
// through Shem's router two ways: `Http.provider`, and a plain `Idempotency-Key` header; and from Effect code in a
// worker (`keyednext`, a function that calls `next` with `Idempotency.withIdempotencyKey`).
// - GSK1 the same key after the end: `next` twice with one key answers 1 twice, the count 1; another key runs (2).
// - GSK2 the same key during the run: a `watch` held open, then one with its key: the second hears the first's 0 and,
//   once `release` ends the one open watch (1), the same end; a third after the end hears 0 and the kept end, and
//   opens nothing (`release` answers 0).
// - GSK3 the key is per method: `next`, then `add` with the key, both run.
// - GSK5 a submission with the key is the same call as a call with it.
// - GSK6 Effect code in a worker giving a key runs once; an implementation's own key, passed on (`samekeypair` calls
//   `next` twice under it), is two calls.
// - GSK4 the window (ticket 118): on the other component (/shem-other), whose table keeps 2 calls (other/src/main.ts),
//   its actor `osamekey`, through a plain `Idempotency-Key` header: kr 1, ka 2, kr again its kept 1, kb 3, kc 4 (kr
//   and ka evicted), kb again its kept 3, and kr, evicted, sent with no first send, runs again: 5.
// - GSK9 "ran": an end past the table's 256 bytes (`echo` of 400 characters) is kept as having run, and a same-key call
//   hears `Unconfirmed`, through a plain header and through `Http.provider`.
// - GSK10 the watermark: three calls (k1 to k3) evict k1; an actor's request (`scope`, its first send `sent`) for a
//   key never held, delivered to the actor's agent through the CLI, first sent at 1, below the watermark, runs nothing
//   (`Unconfirmed`, its reply-to void); one first sent after it runs: the count is 3 + 10.
// - GSK7 a trigger with the key is the same call (ticket 141): two triggers of `next` and a call with one key run it
//   once; a trigger with a call's key after its end runs nothing. Through `Http.provider` and a plain header
//   (`Prefer: respond-async`).
// - GSK8 a timed call (`triggerAt`) with the key is the same call: two timers of `next` with one key, then one of
//   `add` (100) with none due a second after them; once that has run the count is 101, one run of `next`. Through
//   `Http.provider` and a plain header (`Trigger-At`).
// Their mutants (`trigger-unmarked`, `timed-unmarked`, `router-trigger-unmarked`, `sink-delivered`) are caught
// statically by scripts/outside-check.mjs --mutants.
// Its mutant `router-unmarked` (the router's call sent without `scope: ""`, so the actor runs a same-key call again) is
// caught statically by scripts/outside-check.mjs --mutants, and by GSK1 golem header on a server.
//   node scripts/same-key.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on any failure.
import { need } from "./env.mjs"
import { envelope } from "./envelope.mjs"
import { execFile } from "node:child_process"
import assert from "node:assert/strict"
import { Deferred, Effect, Fiber, Layer, Logger, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Http, Idempotency, Invocation, ShemProvider } from "shem"
import { followLog, ownSignal } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"
// (router requests bounded net of Golem's creation of their own agents: ticket 494, scripts/route-own.mjs)
followLog()

const run = Number(process.argv[2])
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const SameKey = Actor.define("samekey", {
  make: { id: Schema.String },
  methods: {
    next: { result: Schema.Number },
    add: { argument: { by: Schema.Number }, result: Schema.Number },
    watch: { emits: Schema.Number, result: Schema.Number },
    release: { result: Schema.Number },
    get: { result: Schema.Number },
    echo: { argument: { text: Schema.String }, result: Schema.String }
  }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").slice(0, 10).join(" ")}`) }
}
const within = (e, what) => Effect.timeoutOrElse(e, { duration: "60 seconds", orElse: () => Effect.die(new Error(`${what}: no answer in 60 s`)) })
const keyed = (key) => (e) => Idempotency.withIdempotencyKey(e, key)
const client = ShemProvider.remote({ actors: [SameKey] }).pipe(Layer.provideMerge(Http.provider(base)), Layer.provide(Logger.layer([])))
const go = (e) => Effect.runPromise(Effect.provide(within(e, "a call"), client))
const c = (id) => Actor.client(SameKey)({ id: `${id}-${run}` })
const viaProvider = {
  next: (id, key) => go(keyed(key)(c(id).next())),
  add: (id, by, key) => go(keyed(key)(c(id).add({ by }))),
  release: (id) => go(c(id).release()),
  get: (id) => go(c(id).get()),
  submitNext: (id, key) => go(Effect.flatMap(keyed(key)(c(id).next.submit()), (r) => Effect.flatMap(Invocation.attach(SameKey)(r), (x) => x))),
  // a trigger (fire and forget) of `next`, or of `add` by `by`, with the key given (or none), at `at` if given
  trigger: (id, key, by, at) => {
    const t = by === undefined ? (at === undefined ? c(id).next.trigger() : c(id).next.triggerAt(at)) : (at === undefined ? c(id).add.trigger({ by }) : c(id).add.triggerAt(at, { by }))
    return go(Effect.asVoid(key === undefined ? t : keyed(key)(t)))
  },
  // a watch, started: its elements once its first is heard (or its end), and its end
  watch: (id, key) => Effect.runPromise(Effect.gen(function* () {
    const elements = []
    const heard = yield* Deferred.make()
    const fiber = yield* Effect.forkDetach(Effect.provide(Ch.runForEach(keyed(key)(c(id).watch()), (e) => Effect.andThen(Effect.sync(() => { elements.push(e) }), Deferred.succeed(heard, undefined))), client))
    yield* within(Effect.raceFirst(Deferred.await(heard), Effect.ignore(Fiber.await(fiber))), "a watch's first element")
    return { elements: [...elements], end: () => Effect.runPromise(within(Fiber.join(fiber), "a watch's end")) }
  }))
}
const segment = (id) => encodeURIComponent(`arg:${JSON.stringify({ id: `${id}-${run}` })}`)
const posted = async (path, key, body) => {
  const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(key !== undefined ? { "idempotency-key": key } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: ownSignal(60_000, routeOwn(`${base}${path}`)) })
  const text = await r.text()
  if (r.status !== 200) throw new Error(`${path}: ${r.status} ${text}`)
  return JSON.parse(text)
}
// (a trigger: `Prefer: respond-async`, at a `Trigger-At` if given, answered 202)
const triggered = async (id, key, by, at) => {
  const method = by === undefined ? "next" : "add"
  const headers = { "content-type": "application/json", prefer: "respond-async", ...(key === undefined ? {} : { "idempotency-key": key }), ...(at === undefined ? {} : { "trigger-at": at.toISOString() }) }
  const r = await fetch(`${base}/samekey/${segment(id)}/${method}`, { method: "POST", headers, ...(by === undefined ? {} : { body: JSON.stringify({ by }) }), signal: ownSignal(60_000, routeOwn(`${base}/samekey/${segment(id)}/${method}`)) })
  const text = await r.text()
  if (r.status !== 202) throw new Error(`a trigger of ${method}: ${r.status} ${text}`)
}
const viaHeader = { ...viaProvider, next: (id, key) => posted(`/samekey/${segment(id)}/next`, key), add: (id, by, key) => posted(`/samekey/${segment(id)}/add`, key, { by }), trigger: triggered }
// (a trigger's run is not answered: its effect is seen in the count, read until it reaches `least`, within 60 s)
const countReaches = async (x, id, least) => {
  const until = Date.now() + 60_000
  for (;;) {
    const n = await x.get(id)
    if (n >= least) return n
    if (Date.now() > until) throw new Error(`the count of ${id} reaching ${least}: waited for ever (${n})`)
    await new Promise((r) => setTimeout(r, 100))
  }
}
const k = (key) => `${key}-${run}`
const otherBase = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem-other`
const postedOther = async (path, key, body) => {
  const r = await fetch(`${otherBase}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(key !== undefined ? { "idempotency-key": key } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: ownSignal(60_000, routeOwn(`${otherBase}${path}`)) })
  const text = await r.text()
  if (r.status !== 200) throw new Error(`${path}: ${r.status} ${text}`)
  return JSON.parse(text)
}
/** The reason tag of a failed call's answer (`Unconfirmed`, say), from Http.handler's body or a client's Cause. */
const reasonOf = (e) => /"reason":\{"_tag":"(\w+)"/.exec(String(e?.message ?? e))?.[1] ?? /\b(Unconfirmed)\b/.exec(String(e?.message ?? e))?.[1]
const OSameKey = Actor.define("osamekey", {
  make: { id: Schema.String },
  methods: {
    next: { result: Schema.Number },
    add: { argument: { by: Schema.Number }, result: Schema.Number },
    watch: { emits: Schema.Number, result: Schema.Number },
    release: { result: Schema.Number },
    get: { result: Schema.Number },
    echo: { argument: { text: Schema.String }, result: Schema.String }
  }
})
const otherClient = ShemProvider.remote({ actors: [OSameKey] }).pipe(Layer.provideMerge(Http.provider(otherBase)), Layer.provide(Logger.layer([])))
const goOther = (e) => Effect.runPromise(Effect.provide(within(e, "a call"), otherClient))
const golem = (args) => new Promise((done) => execFile("golem", args, { encoding: "utf8", timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }, (e, out, err) => done({ ok: !e, out: out ?? "", err: `${err ?? ""}${e?.message ?? ""}` })))

for (const [via, x] of [["http", viaProvider], ["header", viaHeader]]) {
  await check(`GSK1 golem ${via}: the same key after the end hears the kept end and runs nothing`, async () => {
    assert.equal(await x.next(`${via}a`, k("k1")), 1, "the first call")
    assert.equal(await x.next(`${via}a`, k("k1")), 1, "the same key after its end: the kept end, not a second run")
    assert.equal(await x.get(`${via}a`), 1, "it ran once")
    assert.equal(await x.next(`${via}a`, k("k2")), 2, "another key: another call")
  })
  await check(`GSK3 golem ${via}: the key is per method`, async () => {
    assert.equal(await x.next(`${via}m`, k("km")), 1)
    assert.equal(await x.add(`${via}m`, 10, k("km")), 11, "another method with the same key: another call")
  })
  await check(`GSK7 golem ${via}: a trigger with the key is the same call`, async () => {
    // (each wire to one actor is applied in the order sent: the triggers before the call, the call before the read)
    await x.trigger(`${via}t`, k("kt"))
    await x.trigger(`${via}t`, k("kt"))
    assert.equal(await x.next(`${via}t`, k("kt")), 1, "a call with the triggers' key: the one run's end, kept (or attached to)")
    assert.equal(await x.get(`${via}t`), 1, "two triggers and a call with one key: it ran once")
    assert.equal(await x.next(`${via}t2`, k("kc")), 1)
    await x.trigger(`${via}t2`, k("kc"))
    assert.equal(await x.next(`${via}t2`, k("other")), 2, "a trigger with a call's key after its end runs nothing")
  })
  await check(`GSK8 golem ${via}: a timed call with the key is the same call`, async () => {
    // (timers due ahead, the unkeyed one a second after the keyed two, so once it has run both have fired)
    const at = Date.now() + 2000
    await x.trigger(`${via}ta`, k("ka"), undefined, new Date(at))
    await x.trigger(`${via}ta`, k("ka"), undefined, new Date(at))
    await x.trigger(`${via}ta`, undefined, 100, new Date(at + 1000))
    assert.equal(await countReaches(x, `${via}ta`, 100), 101, "two timed calls with one key: one ran")
  })
}
await check("GSK2 golem http: the same key during the run attaches to it", async () => {
  const first = await viaProvider.watch("w", k("kw"))
  const second = await viaProvider.watch("w", k("kw"))
  assert.deepEqual(second.elements, [0], "the same key during the run: attached, told what the call emitted")
  assert.equal(await viaProvider.release("w"), 1, "one watch open: the same key during the run attached to it rather than run it again")
  assert.equal(await first.end(), 1)
  assert.equal(await second.end(), 1, "the attached call hears the first call's end")
  const third = await viaProvider.watch("w", k("kw"))
  assert.deepEqual(third.elements, [0], "after its end: its kept elements")
  assert.equal(await third.end(), 1, "after its end: its kept end")
  assert.equal(await viaProvider.release("w"), 0, "after its end: nothing opened again")
})
await check("GSK5 golem http: a submission with the key is the same call", async () => {
  assert.equal(await viaProvider.next("s", k("ks")), 1)
  assert.equal(await viaProvider.submitNext("s", k("ks")), 1, "a submission with the key hears the kept end")
  assert.equal(await viaProvider.get("s"), 1, "and runs nothing")
})
await check("GSK6 golem effect: Effect code in a worker giving a key runs once; an implementation's own key, passed on, is two calls", async () => {
  const id = `e-${run}`
  assert.equal(await posted("/fn/keyednext", undefined, { id, key: k("ke") }), 1, "the first call")
  assert.equal(await posted("/fn/keyednext", undefined, { id, key: k("ke") }), 1, "the same key after its end, from Effect code in a worker: the kept end, not a second run")
  assert.equal(await viaProvider.get("e"), 1, "it ran once")
  assert.deepEqual(await posted("/fn/samekeypair", k("kp"), { id: `p-${run}` }), [1, 2], "two calls under an implementation's own key are two calls")
})
await check("GSK4 golem header: the window: a key the table still holds hears its kept end; one evicted runs again", async () => {
  const next = (key) => postedOther(`/osamekey/${segment("r")}/next`, k(key))
  const seen = []
  for (const key of ["kr", "ka", "kr", "kb", "kc", "kb", "kr"]) seen.push(await next(key))
  assert.deepEqual(seen, [1, 2, 1, 3, 4, 3, 5], "count 2: kr and ka evicted by kb and kc; kr, with no first send, runs again")
  assert.equal(await postedOther(`/osamekey/${segment("r")}/get`), 5, "it ran five times")
})
await check("GSK9 golem header: an end past endBytes is kept as having run: the same key hears Unconfirmed", async () => {
  const text = "x".repeat(400)
  assert.equal(await postedOther(`/osamekey/${segment("ran")}/echo`, k("kx"), { text }), text, "the first call")
  const again = await postedOther(`/osamekey/${segment("ran")}/echo`, k("kx"), { text }).then(() => "answered", (e) => e)
  assert.equal(reasonOf(again), "Unconfirmed", `the same key: ${String(again?.message ?? again).slice(0, 300)}`)
  assert.equal(await postedOther(`/osamekey/${segment("ran")}/echo`, k("ky"), { text: "y" }), "y", "a small end is kept")
  assert.equal(await postedOther(`/osamekey/${segment("ran")}/echo`, k("ky"), { text: "z" }), "y", "and heard again")
})
await check("GSK9 golem http: an end past endBytes is kept as having run: the same key hears Unconfirmed", async () => {
  const c = Actor.client(OSameKey)({ id: `ranh-${run}` })
  const text = "x".repeat(400)
  assert.equal(await goOther(keyed(k("kx"))(c.echo({ text }))), text, "the first call")
  const again = await goOther(keyed(k("kx"))(c.echo({ text }))).then(() => "answered", (e) => e)
  assert.equal(again?.reason?._tag ?? reasonOf(again), "Unconfirmed", `the same key: ${String(again?.message ?? again).slice(0, 300)}`)
})
await check("GSK10 golem actor: the watermark: an actor's request first sent at or below it runs nothing; one after it runs", async () => {
  const id = `wm-${run}`
  for (const key of ["k1", "k2", "k3"]) await postedOther(`/osamekey/${segment("wm")}/next`, k(key))
  const agent = `ShemOsamekey(${JSON.stringify(`arg:${JSON.stringify({ id })}`)})`
  const deliver = async (handle, by, sent) => {
    const wire = { t: "invoke", handle: `${handle}-${run}`, method: "add", argument: { by }, key: k(handle), replyTo: { kind: "void" }, scope: "asker/one", sent }
    const r = await golem(["agent", "invoke", "-L", agent, "deliver", ...envelope({ wire: JSON.stringify(wire) })])
    assert.ok(r.ok, `the delivery of ${handle}: ${r.err.slice(-400)}`)
  }
  await deliver("old", 100, 1)
  await deliver("new", 10, Date.now() + 60_000)
  assert.equal(await postedOther(`/osamekey/${segment("wm")}/get`), 13, "first sent at 1, below the watermark: not run; first sent after it: run")
})
process.exit(failed ? 1 : 0)
