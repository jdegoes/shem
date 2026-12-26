/**
 * Ticket 126 (decision 714) on Effect Cluster: the idempotency key a caller gives is one call per (actor, method, key)
 * within the callee's window, as on every provider (code/shem/test/same-key.ts on memory and SQLite). A runner
 * (`ShemCluster.host` over SQLite, its HTTP routes on a port), called three ways: Effect code
 * (`Idempotency.withIdempotencyKey`), `Http.provider` over the runner's routes, and a plain `Idempotency-Key` header.
 *
 * - CSK1 the same key after the end: `next` twice with one key answers 1 twice, the count 1; another key runs (2).
 * - CSK2 the same key during the run: a `watch` held open, then one with its key: the second hears the first's 0 and,
 *   once `release` ends the one open watch (1), the same end; a third after the end hears 0 and the kept end, and
 *   opens nothing (`release` answers 0).
 * - CSK3 the key is per method: `next`, then `add` with the key, both run.
 * - CSK4 within the window (two calls here, `ShemProvider.CallTableBounds`) the kept end; once two later calls have
 *   evicted it, the same key runs again (no first send given, so no watermark refuses it).
 * - CSK5 a submission with the key is the same call as a call with it.
 * - CSK6 a trigger with the key is the same call (ticket 141): two triggers of `next` and a call with one key run it
 *   once; a trigger with a call's key after its end runs nothing.
 * - CSK7 a timed call (`triggerAt`) with the key is the same call: two timers of `next` with one key, then one of
 *   `add` (100) with none due a second after them; once that has run the count is 101, one run of `next`.
 * - CSK8 an end past the table's per-entry bound (`endBytes`, 8 bytes here) is kept only as "ran": the same key after
 *   it hears `Unconfirmed`, and nothing runs again.
 * - CSK9 the watermark (decision 791): with a window of one call, two calls of `next` evict the first; an `add` from an
 *   actor (its scope and first send in its invoke, as an actor's request carries them, delivered as the cluster
 *   delivers one) first sent before the evicted call's first send is refused unrun, and one first sent after runs.
 * - CSK10 the table is the actor's, kept in the store: after the runner stops, a new one on the same store answers
 *   the same key with the kept end, and nothing runs again.
 *
 * Each check's runner serves its HTTP routes on a port of its own. Every request here (Http.provider's and the plain
 * header's) goes through this process's one fetch pool, which keeps a socket open between requests. Served on one
 * port, a check's first request could go out on a socket the previous check's runner had just closed at its teardown,
 * the close not yet read by the client, and be reset (ECONNRESET, UND_ERR_SOCKET; seen in CSK3, the socket's history
 * kept by Node's diagnostics channels: the server closed it 21 ms before the next check's request was sent on it,
 * ticket 123). A new port is a new origin, so no socket of an earlier runner is ever reused.
 *
 * `SHEM_SAME_KEY_ONLY=<prefix>` runs only the checks whose names start with it (test/same-key-mutants.mjs's targets,
 * each run alone).
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Deferred, Duration, Effect, Exit, Fiber, Layer, Logger } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Http, Idempotency, Invocation, ShemProvider } from "shem"
import type { TableBounds } from "shem/provider"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { SameKey, sameKey } from "./same-key-app.js"
import { tempDir } from "./temp.js"

let failed = false
const only = process.env.SHEM_SAME_KEY_ONLY ?? ""
const check = (name: string, body: Effect.Effect<void, unknown, any>) => Effect.gen(function* () {
  if (!name.startsWith(only)) return
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body as Effect.Effect<void, unknown>), "120 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${Cause.pretty(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
const within = <A, E, R>(e: Effect.Effect<A, E, R>, what: string) => Effect.timeoutOrElse(e, { duration: "30 seconds", orElse: () => Effect.die(new Error(`${what}: waited for ever`)) })
// (the runner's own port, shared: its sockets are the runner's, closed with it; one HTTP port the effect checks share,
// which send no HTTP; then one HTTP port per check over HTTP, 12)
const port = await portBlock(14)
let nextHttp = port + 2

type Via = "effect" | "http" | "header"
interface Caller {
  readonly next: (id: string, key: string) => Effect.Effect<number, unknown>
  readonly add: (id: string, by: number, key: string) => Effect.Effect<number, unknown>
  readonly watch: (id: string, key: string) => Effect.Effect<{ readonly elements: ReadonlyArray<number>; readonly end: Effect.Effect<number, unknown> }, unknown>
  readonly release: (id: string) => Effect.Effect<number, unknown>
  readonly get: (id: string) => Effect.Effect<number, unknown>
  readonly submitNext: (id: string, key: string) => Effect.Effect<number, unknown>
  /** A trigger (fire and forget) of `next`, or of `add` by `by`, with the key given (or none), at `at` if given. */
  readonly trigger: (id: string, key: string | undefined, by?: number, at?: Date) => Effect.Effect<void, unknown>
}
const keyed = (key: string) => <A>(e: A): A => Idempotency.withIdempotencyKey(e as never, key) as A
const effectCaller = (ctx: unknown): Caller => {
  const run = <A>(e: Effect.Effect<A, unknown, any>) => Effect.provide(e, ctx as never) as Effect.Effect<A, unknown>
  const c = (id: string) => Actor.client(SameKey)({ id })
  return {
    next: (id, key) => run(keyed(key)(c(id).next())),
    add: (id, by, key) => run(keyed(key)(c(id).add({ by }))),
    watch: (id, key) => Effect.gen(function* () {
      const elements: Array<number> = []
      const heard = yield* Deferred.make<void>()
      const fiber = yield* Effect.forkDetach(run(Ch.runForEach(keyed(key)(c(id).watch()) as never, (e: number) => Effect.andThen(Effect.sync(() => { elements.push(e) }), Deferred.succeed(heard, undefined))) as Effect.Effect<number, unknown>))
      // (its first element heard: its call reached the actor, run or attached; or its end, if it has one at once)
      yield* within(Effect.raceFirst(Deferred.await(heard), Effect.ignore(Fiber.await(fiber))), "a watch's first element")
      return { elements: [...elements], end: Fiber.join(fiber) as Effect.Effect<number, unknown> }
    }),
    release: (id) => run(c(id).release()),
    get: (id) => run(c(id).get()),
    submitNext: (id, key) => run(Effect.flatMap(keyed(key)(c(id).next.submit()), (r) => Effect.flatMap(Invocation.attach(SameKey)(r as never) as unknown as Effect.Effect<Effect.Effect<number>>, (x) => x))),
    trigger: (id, key, by, at) => {
      const t: Effect.Effect<unknown, unknown, any> = by === undefined
        ? (at === undefined ? c(id).next.trigger() : c(id).next.triggerAt(at))
        : (at === undefined ? c(id).add.trigger({ by }) : c(id).add.triggerAt(at, { by }))
      return Effect.asVoid(run(key === undefined ? t : keyed(key)(t)))
    }
  }
}
const headerCaller = (base: string, fallback: Caller): Caller => {
  const post = (id: string, method: string, key: string, body?: unknown) => Effect.promise(async () => {
    const r = await fetch(`${base}/samekey/${encodeURIComponent(`arg:${JSON.stringify({ id })}`)}/${method}`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const text = await r.text()
    if (r.status !== 200) throw new Error(`${method}: ${r.status} ${text}`)
    return JSON.parse(text) as number
  })
  // (a trigger: `Prefer: respond-async`, at a `Trigger-At` if given, answered 202)
  const trigger = (id: string, key: string | undefined, by?: number, at?: Date) => Effect.promise(async () => {
    const method = by === undefined ? "next" : "add"
    const headers: Record<string, string> = { "content-type": "application/json", prefer: "respond-async", ...(key === undefined ? {} : { "idempotency-key": key }), ...(at === undefined ? {} : { "trigger-at": at.toISOString() }) }
    const r = await fetch(`${base}/samekey/${encodeURIComponent(`arg:${JSON.stringify({ id })}`)}/${method}`, { method: "POST", headers, ...(by === undefined ? {} : { body: JSON.stringify({ by }) }) })
    const text = await r.text()
    if (r.status !== 202) throw new Error(`a trigger of ${method}: ${r.status} ${text}`)
  })
  return { ...fallback, next: (id, key) => post(id, "next", key), add: (id, by, key) => post(id, "add", key, { by }), trigger }
}
/** Run `body` with a caller of `via` against one runner over the store `sqlite` (a fresh one unless given), its
 *  actors' tables bounded by `bounds` over the defaults; `body` also gets the runner's context. */
const withCaller = (via: Via, body: (c: Caller, ctx: unknown) => Effect.Effect<void, unknown>, bounds?: Partial<TableBounds>, sqlite = join(tempDir(join(tmpdir(), "shem-cluster-same-key-")), "shem.db")) => Effect.scoped(Effect.gen(function* () {
  // (a check over HTTP gets an HTTP port of its own: see the header, a new origin so no earlier runner's socket is reused)
  const http = via === "effect" ? port + 1 : nextHttp++
  const base = `http://127.0.0.1:${http}`
  const app = (ShemCluster.host({ actors: [sameKey] as never, sqlite, runner: { port }, http: { port: http } }) as unknown as Layer.Layer<any, unknown, never>).pipe(Layer.provide(quiet),
    Layer.provide(bounds === undefined ? Layer.empty : Layer.succeed(ShemProvider.CallTableBounds, { ...ShemProvider.CallTableBounds.defaultValue(), ...bounds })))
  const ctx = yield* Layer.build(app)
  const direct = effectCaller(ctx)
  if (via === "effect") return yield* body(direct, ctx)
  const client = yield* Layer.build(ShemProvider.remote({ actors: [SameKey] }).pipe(Layer.provideMerge(Http.provider(base))) as Layer.Layer<any, unknown, never>)
  const overHttp = effectCaller(client)
  return yield* body(via === "http" ? overHttp : headerCaller(base, overHttp), ctx)
}))

const csk1 = (c: Caller) => Effect.gen(function* () {
  assert.equal(yield* c.next("a", "k1"), 1, "the first call")
  assert.equal(yield* c.next("a", "k1"), 1, "the same key after its end: the kept end, not a second run")
  assert.equal(yield* c.get("a"), 1, "it ran once")
  assert.equal(yield* c.next("a", "k2"), 2, "another key: another call")
})
const csk2 = (c: Caller) => Effect.gen(function* () {
  const first = yield* c.watch("w", "kw")
  const second = yield* c.watch("w", "kw")
  assert.deepEqual(second.elements, [0], "the same key during the run: attached, told what the call emitted")
  assert.equal(yield* c.release("w"), 1, "one watch open: the same key during the run attached to it rather than run it again")
  assert.equal(yield* within(first.end, "the first watch's end"), 1)
  assert.equal(yield* within(second.end, "the attached watch's end"), 1, "the attached call hears the first call's end")
  const third = yield* c.watch("w", "kw")
  assert.deepEqual(third.elements, [0], "after its end: its kept elements")
  assert.equal(yield* within(third.end, "the third watch's end"), 1, "after its end: its kept end")
  assert.equal(yield* c.release("w"), 0, "after its end: nothing opened again")
})
const csk3 = (c: Caller) => Effect.gen(function* () {
  assert.equal(yield* c.next("m", "km"), 1)
  assert.equal(yield* c.add("m", 10, "km"), 11, "another method with the same key: another call")
})
const csk4 = (c: Caller) => Effect.gen(function* () {
  assert.equal(yield* c.next("r", "kr"), 1)
  assert.equal(yield* c.next("r", "ka"), 2)
  assert.equal(yield* c.next("r", "kr"), 1, "within the window: the kept end")
  assert.equal(yield* c.next("r", "kb"), 3)
  assert.equal(yield* c.next("r", "kc"), 4)
  assert.equal(yield* c.next("r", "kb"), 3, "the window holds the latest two")
  assert.equal(yield* c.next("r", "kr"), 5, "evicted, with no first send given: the same key runs again")
})
const csk5 = (c: Caller) => Effect.gen(function* () {
  assert.equal(yield* c.next("s", "ks"), 1)
  assert.equal(yield* c.submitNext("s", "ks"), 1, "a submission with the key hears the kept end")
  assert.equal(yield* c.get("s"), 1, "and runs nothing")
})
// (a trigger's run is not answered: its effect is seen in the count, read until it reaches `least`, within 30 s)
const countReaches = (c: Caller, id: string, least: number) => within(Effect.gen(function* () {
  for (;;) { const n = yield* c.get(id); if (n >= least) return n; yield* Effect.sleep("20 millis") }
}), `the count of ${id} reaching ${least}`)
const csk6 = (c: Caller) => Effect.gen(function* () {
  // (each wire to one actor is applied in the order sent: the triggers before the call, the call before the read)
  yield* c.trigger("t", "kt")
  yield* c.trigger("t", "kt")
  assert.equal(yield* c.next("t", "kt"), 1, "a call with the triggers' key: the one run's end, kept (or attached to)")
  assert.equal(yield* c.get("t"), 1, "two triggers and a call with one key: it ran once")
  assert.equal(yield* c.next("t2", "kc"), 1)
  yield* c.trigger("t2", "kc")
  assert.equal(yield* c.next("t2", "other"), 2, "a trigger with a call's key after its end runs nothing")
})
const csk7 = (c: Caller) => Effect.gen(function* () {
  // (timers, not sends: a time in the past is sent at once here, so these are due ahead; the unkeyed one a second
  // after the keyed two, so once it has run both have fired)
  const at = Date.now() + 500
  yield* c.trigger("ta", "ka", undefined, new Date(at))
  yield* c.trigger("ta", "ka", undefined, new Date(at))
  yield* c.trigger("ta", undefined, 100, new Date(at + 1000))
  assert.equal(yield* countReaches(c, "ta", 100), 101, "two timed calls with one key: one ran")
})
const csk8 = (c: Caller) => Effect.gen(function* () {
  assert.equal(yield* c.next("e", "ke"), 1, "the first call answered as it ran")
  const again = yield* Effect.exit(c.next("e", "ke"))
  // (the reason's tag: the error's, or, over a plain header, the one in the answer's body)
  const reason = Exit.isFailure(again) ? (() => { const e = Cause.squash(again.cause) as { readonly reason?: { readonly _tag?: string }; readonly message?: string }; return e?.reason?._tag ?? /"reason":\{"_tag":"(\w+)"/.exec(String(e?.message))?.[1] })() : undefined
  assert.equal(reason, "Unconfirmed", `the same key after an end kept only as "ran": Unconfirmed, not ${Exit.isSuccess(again) ? `answered ${again.value}` : Cause.pretty(again.cause).slice(0, 300)}`)
  assert.equal(yield* c.get("e"), 1, "kept as ran: it ran once")
})
const csk9 = (c: Caller, ctx: unknown) => Effect.gen(function* () {
  assert.equal(yield* c.next("m", "k1"), 1)
  assert.equal(yield* c.next("m", "k2"), 2, "a window of one: the first call evicted")
  // (an `add` as an actor's request carries it: its scope (the calling actor) and its first send; replied to no one)
  const add = (handle: string, by: number, sent: number) => ShemCluster.persistedForTesting.deliver("samekey", `arg:${JSON.stringify({ id: "m" })}`, handle, { t: "invoke", handle, method: "add", argument: { by }, key: handle, replyTo: { kind: "void" }, scope: "asker/one", sent }, ShemCluster.PROTOCOL)
  const run = <A>(e: Effect.Effect<A, unknown, any>) => Effect.provide(e, ctx as never) as Effect.Effect<A, unknown>
  yield* run(add("wm-old", 100, 1))
  yield* run(add("wm-new", 10, Date.now() + 3_600_000))
  // (each wire to one actor applied in the order sent: both adds before this call)
  assert.equal(yield* c.next("m", "k3"), 13, "an actor's request first sent before the evicted call's first send is refused unrun (100 not added), one first sent after runs (10 added)")
})
const csk10 = (c: Caller) => Effect.gen(function* () {
  assert.equal(yield* c.next("p", "kp"), 1, "the first call, on the first runner")
})
const csk10After = (c: Caller) => Effect.gen(function* () {
  assert.equal(yield* c.next("p", "kp"), 1, "the same key on a new runner over the same store: the kept end")
  assert.equal(yield* c.get("p"), 1, "and nothing ran again")
})

await Effect.runPromise(Effect.gen(function* () {
  for (const via of ["effect", "http", "header"] as const) {
    yield* check(`CSK1 cluster ${via}: the same key after the end hears the kept end and runs nothing`, withCaller(via, csk1))
    if (via !== "header") yield* check(`CSK2 cluster ${via}: the same key during the run attaches to it`, withCaller(via, csk2))
    yield* check(`CSK3 cluster ${via}: the key is per method`, withCaller(via, csk3))
    yield* check(`CSK4 cluster ${via}: within the window the kept end, evicted a second run`, withCaller(via, csk4, { count: 2 }))
    if (via !== "header") yield* check(`CSK5 cluster ${via}: a submission with the key is the same call`, withCaller(via, csk5))
    yield* check(`CSK6 cluster ${via}: a trigger with the key is the same call`, withCaller(via, csk6))
    yield* check(`CSK7 cluster ${via}: a timed call with the key is the same call`, withCaller(via, csk7))
    yield* check(`CSK8 cluster ${via}: an end past the per-entry bound is kept as ran, the same key Unconfirmed`, withCaller(via, csk8, { endBytes: 8 }))
  }
  yield* check("CSK9 cluster effect: an actor's request first sent before an evicted call is refused, one after runs", withCaller("effect", csk9, { count: 1 }))
  yield* check("CSK10 cluster effect: the table outlives its runner", Effect.suspend(() => {
    const sqlite = join(tempDir(join(tmpdir(), "shem-cluster-same-key-")), "shem.db")
    return Effect.andThen(withCaller("effect", csk10, undefined, sqlite), withCaller("effect", csk10After, undefined, sqlite))
  }))
}))
process.exit(failed ? 1 : 0)
