/**
 * The output gate (internal/local.ts): a store whose write suspends (as a SQLite store waiting for another process's
 * write lock does) holds everything that depends on it. Each check runs over a store that holds a chosen write until the
 * check lets it complete, or fail, so what leaves meanwhile is seen deterministically:
 * - OG-1: a suspended snapshot save holds the turn's reply, the request the turn sends, and every later delivery;
 * - OG-2: a suspended save that fails refuses the turn, with nothing of it out (the request it would have sent never
 *   arrives, the actor's state is as before), and the turn runs again (decision 481): its caller hears the run that was
 *   saved, applied once (it heard interruption, while on Cluster the message was delivered again and applied);
 * - OG-3: as OG-2, refused by a typed failure (a fencing store's `Fenced`) rather than a defect, and refused at once
 *   (the store's write failing as it runs) rather than late;
 * - OG-4: with every write suspending for a while, many turns at once keep the one-writer order (one write in flight
 *   at a time, each actor's snapshots in turn order) and end as over a synchronous store;
 * - OG-5: entry points that write before they answer (`triggerAt`, `Actor.create`, `submit`) answer once their write
 *   is made, and fail, with nothing armed or started, if it is refused late.
 * - OG-6: while a write is in flight, no later delivery's handler even starts; once it is made, each runs, in order.
 * - OG-7: a write no caller waits on refuses what it is for the same whenever it is refused: a store from before,
 *   whose timers the system moves to entries of their own as it starts, refusing that write at once or late, fails
 *   the provider's Layer alike (refused at once it threw, refused late it was only a defect and the Layer built).
 * - OG-8: a call whose turn the store keeps refusing: past `RefusedTurnWait` from its first refusal (not before) its
 *   caller hears `Unavailable` (`StoreRefused`, `ran: true`), once, and the message is still tried (it waited for
 *   ever); and a store that then recovers applies the turn exactly once.
 * Each check runs in a process of its own, killed past 10 s, so one that hangs (even spinning the event loop, where no
 * timeout fires) fails alone. Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { Duration, Effect, Exit, Fiber, Layer, Logger, Schema } from "effect"
import { Actor, Call, Method, ShemProvider } from "../src/shem/index.js"

let failed = false
/** Each check bounded (10 s, against a few hundred ms needed): run in a fiber of its own, and given up on, not awaited,
 *  past its bound, so one that hangs (a gate that never opens, a provider that does not stop) fails alone and the file
 *  goes on to the next. */
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit: Duration.Input = "10 seconds") => Effect.gen(function* () {
  const saved = { log: console.log, error: console.error }
  const fiber = yield* Effect.forkDetach(Effect.suspend(() => body))
  const exit = yield* Effect.timeoutOption(Fiber.await(fiber), limit)
  Object.assign(console, saved)
  if (exit._tag === "None") { failed = true; fiber.interruptUnsafe(); console.log(`not ok - ${name}\n  did not end within ${String(limit)}`); return }
  if (Exit.isSuccess(exit.value)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.value.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
const silently = <A, E, R>(e: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error }
  console.log = () => {}; console.error = () => {}
  return Effect.ensuring(e, Effect.sync(() => { Object.assign(console, saved) }))
})

/** A refusal a fencing store gives: a typed failure, not a defect. */
class Fenced extends Error { override readonly name = "Fenced" }

/**
 * A memory store whose writes complete at once, unless `hold` picks one: that write suspends until `release` lets it
 * complete (made, then done) or fail; `delay` suspends every write for that many milliseconds. It counts the writes in
 * flight (never more than one, if the system keeps the one-writer order) and records each write made, in order.
 */
const storeOf = () => {
  const m = new Map<string, string>()
  let clients: string | undefined
  const st = {
    hold: undefined as ((key: string) => boolean) | undefined,
    held: [] as Array<{ readonly key: string; readonly release: (how: "made" | "die" | "fenced") => void }>,
    delay: undefined as (() => number) | undefined,
    /** A write refused at once (its Effect fails as it runs, never suspending). */
    refuseNow: undefined as ((key: string) => boolean) | undefined,
    inFlight: 0, maxInFlight: 0,
    made: [] as Array<string>
  }
  const write = (key: string, make: () => void): Effect.Effect<void, unknown> => Effect.suspend(() => {
    const done = () => { make(); st.made.push(key) }
    if (st.refuseNow?.(key)) return Effect.die(new Error(`the store refused ${key}`))
    if (st.hold?.(key)) {
      st.hold = undefined
      return Effect.callback<void, unknown>((resume) => {
        st.inFlight++; st.maxInFlight = Math.max(st.maxInFlight, st.inFlight)
        st.held.push({ key, release: (how) => {
          st.inFlight--
          if (how === "made") { done(); resume(Effect.void) }
          else resume(how === "die" ? Effect.die(new Error(`the store refused ${key}`)) : Effect.fail(new Fenced(`fenced: ${key}`)))
        } })
      })
    }
    const delay = st.delay?.()
    if (delay === undefined) { done(); return Effect.void }
    return Effect.callback<void, unknown>((resume) => {
      st.inFlight++; st.maxInFlight = Math.max(st.maxInFlight, st.inFlight)
      setTimeout(() => { st.inFlight--; done(); resume(Effect.void) }, delay)
    })
  })
  const store: ShemProvider.Store["Service"] = {
    save: (k, v) => write(k, () => { m.set(k, v) }),
    load: (k) => m.get(k),
    ids: () => [...m.keys()],
    remove: (k) => write(k, () => { m.delete(k) }),
    saveClients: (j) => write("~clients", () => { clients = j }),
    loadClients: () => clients
  }
  return { m, st, store }
}

// A sink that totals what it is sent, and a relay that bumps its own count or passes a number on to the sink.
const Sink = Actor.define("ogsink", { make: { s: Schema.String }, methods: { note: { argument: { n: Schema.Number }, result: Schema.Number }, total: { result: Schema.Number } } })
const sink = Actor.implement(Sink)({
  state: Schema.Number,
  methods: { note: ({ state, argument, succeed }) => ({ state: state + argument.n, do: [succeed(state + argument.n)] }), total: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) }
})
const Relay = Actor.define("ogrelay", { make: { r: Schema.String }, methods: { bump: { argument: { n: Schema.Number }, result: Schema.Number }, pass: { argument: { n: Schema.Number }, result: Schema.Number } } })
const relay = Actor.implement(Relay)({
  state: Schema.Number,
  methods: {
    bump: ({ state, argument, succeed }) => ({ state: state + argument.n, do: [succeed(state + argument.n)] }),
    pass: Method.implement(Relay.methods.pass)({
      calls: { s: Call.one(Sink.methods.note) },
      on: {
        start: ({ argument, request }) => [request.s({ n: argument.n }, Actor.idFor(Sink)({ s: "one" }))],
        response: { s: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] }
      }
    })
  },
  on: { start: () => ({ state: 0 }) }
})

// An actor whose handler records each call (outside its state: what ran, not what was saved), to see that no handler
// starts while a write is in flight.
const ran: Array<string> = []
const Rec = Actor.define("ogrec", { make: { k: Schema.String }, methods: { mark: { argument: { n: Schema.Number }, result: Schema.Number } } })
const rec = Actor.implement(Rec)({
  state: Schema.Number,
  methods: { mark: ({ state, argument, succeed }) => { ran.push(`mark ${argument.n}`); return { state: state + 1, do: [succeed(state + 1)] } } },
  on: { start: () => ({ state: 0 }) }
})

type Env = { readonly run: <A>(e: Effect.Effect<A, unknown, any>) => Effect.Effect<A, unknown> }
/** The provider over `store` (in a scope the caller closes), and a way to run client code in it. */
const provider = (store: ShemProvider.Store["Service"], refusedTurnWait?: Duration.Input) => Effect.map(
  Layer.build(ShemProvider.host(relay, sink, rec).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet),
    Layer.provide(refusedTurnWait === undefined ? Layer.empty : Layer.succeed(ShemProvider.RefusedTurnWait, refusedTurnWait))) as unknown as Layer.Layer<never>),
  (ctx): Env => ({ run: (e) => Effect.provide(e, ctx) as Effect.Effect<never, unknown> }))
/** Until `cond` holds (each look a turn of the event loop apart), or fail after `ms`. */
const until = (cond: () => boolean, what: string, ms = 5_000) => Effect.gen(function* () {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) return yield* Effect.die(new Error(`waited ${ms} ms for ${what}`))
    yield* Effect.sleep(1)
  }
})
/** Time for anything not held to have gone out (a gate that leaks would leak by then). */
const meanwhile = Effect.sleep(50)
const isKey = (prefix: string, name: string) => (k: string) => k.startsWith(prefix) && k.includes(name)
const running = (f: Fiber.Fiber<unknown, unknown>) => f.pollUnsafe() === undefined

// ---------------------------------------------------------------- OG-1
const og1 = silently(Effect.scoped(Effect.gen(function* () {
  const { m, st, store } = storeOf()
  const env = yield* provider(store)
  const one = Actor.client(Relay)({ r: "one" }), other = Actor.client(Relay)({ r: "other" }), s = Actor.client(Sink)({ s: "one" })
  assert.equal(yield* env.run(one.bump({ n: 0 })), 0)
  assert.equal(yield* env.run(other.bump({ n: 0 })), 0)
  assert.equal(yield* env.run(s.total()), 0)
  // (the reply: held with the snapshot of the turn that makes it)
  st.hold = isKey("ogrelay/", "one")
  const bump = yield* Effect.forkDetach(env.run(one.bump({ n: 1 })))
  yield* until(() => st.held.length === 1, "the held save")
  // (a later delivery, to another actor: not delivered while the gate is closed)
  const later = yield* Effect.forkDetach(env.run(other.bump({ n: 1 })))
  const madeBefore = st.made.length
  yield* meanwhile
  assert.ok(running(bump), "the caller heard the turn's answer before its snapshot was saved")
  assert.ok(running(later), "a later delivery was applied while a write was in flight")
  assert.equal(st.made.length, madeBefore, `something was written while a write was in flight: ${st.made.slice(madeBefore).join(", ")}`)
  st.held.shift()!.release("made")
  assert.equal(yield* Fiber.join(bump), 1)
  assert.equal(yield* Fiber.join(later), 1)
  const order = st.made.filter((k) => k.startsWith("ogrelay/"))
  assert.ok(order.findIndex((k) => k.includes("one")) < order.findIndex((k) => k.includes("other")), `the writes left their order: ${order.join(", ")}`)
  // (the request a turn sends: held with its snapshot)
  const sinkBefore = [...m.keys()].filter((k) => k.startsWith("ogsink/")).map((k) => m.get(k)).join()
  st.hold = isKey("ogrelay/", "one")
  const pass = yield* Effect.forkDetach(env.run(one.pass({ n: 5 })))
  yield* until(() => st.held.length === 1, "the held save")
  yield* meanwhile
  assert.ok(running(pass), "the caller heard the call's end before its turn was saved")
  assert.equal([...m.keys()].filter((k) => k.startsWith("ogsink/")).map((k) => m.get(k)).join(), sinkBefore, "the request the turn sent reached its callee before the turn was saved")
  st.held.shift()!.release("made")
  assert.equal(yield* Fiber.join(pass), 5)
  assert.equal(yield* env.run(s.total()), 5)
  assert.equal(st.maxInFlight, 1)
})))

// ---------------------------------------------------------------- OG-2, OG-3
const refused = (how: "die" | "fenced" | "now") => silently(Effect.scoped(Effect.gen(function* () {
  const { m, st, store } = storeOf()
  const env = yield* provider(store)
  const one = Actor.client(Relay)({ r: "one" }), s = Actor.client(Sink)({ s: "one" })
  assert.equal(yield* env.run(one.bump({ n: 2 })), 2)
  assert.equal(yield* env.run(s.total()), 0)
  const relayBefore = [...m.entries()].filter(([k]) => k.startsWith("ogrelay/")).join()
  const keysBefore = [...m.keys()].sort().join()
  const self = isKey("ogrelay/", "one")
  const relayNow = () => [...m.entries()].filter(([k]) => k.startsWith("ogrelay/")).join()
  // (refused once: at once, the store's write failing as it runs; or late, held, then failed)
  let refusedOnce = false
  if (how === "now") st.refuseNow = (k) => !refusedOnce && self(k) && (refusedOnce = true)
  else st.hold = self
  const pass = yield* Effect.forkDetach(env.run(one.pass({ n: 7 })))
  if (how === "now") yield* until(() => refusedOnce, "the refused save")
  else {
    yield* until(() => st.held.length === 1, "the held save")
    yield* meanwhile
    assert.ok(running(pass), "the caller heard of the turn while its write was in flight")
    st.held.shift()!.release(how)
  }
  // (nothing of the refused run is out: its request did not reach the sink, its snapshot is not stored; the store
  // holds what it held until the run again is saved)
  assert.equal(relayNow(), relayBefore, "the refused turn's snapshot was stored")
  assert.equal([...m.keys()].filter((k) => !k.startsWith("ogsink/")).sort().join(), keysBefore.split(",").filter((k) => !k.startsWith("ogsink/")).join(), "the refused turn left an entry in the store")
  // (run again: the caller hears the run that was saved, its request sent and applied once)
  const exit = yield* Fiber.await(pass)
  assert.ok(Exit.isSuccess(exit) && exit.value === 7, `the caller of a refused turn heard ${String(exit)}, not the run again's 7`)
  assert.equal(yield* env.run(s.total()), 7, "the refused turn's request was applied other than once")
  assert.equal(yield* env.run(one.bump({ n: 1 })), 3, "the relay's state is not its last saved turn's")
  assert.equal(yield* env.run(s.total()), 7)
  assert.equal(st.maxInFlight, how === "now" ? 0 : 1)
})))

// ---------------------------------------------------------------- OG-8
/** The `Unavailable` a call's exit died with, if it did. */
const unavailableOf = (exit: Exit.Exit<unknown, unknown>): ShemProvider.Unavailable | undefined =>
  Exit.isFailure(exit) ? exit.cause.reasons.map((r) => (r as { defect?: unknown }).defect).find((d): d is ShemProvider.Unavailable => d instanceof ShemProvider.Unavailable) : undefined
const og8 = (then: "refusing" | "recovers") => silently(Effect.scoped(Effect.gen(function* () {
  const WAIT = 300
  const { st, store } = storeOf()
  const env = yield* provider(store, `${WAIT} millis`)
  const one = Actor.client(Relay)({ r: "one" })
  assert.equal(yield* env.run(one.bump({ n: 2 })), 2)
  let refusing = true, refusals = 0
  st.refuseNow = (k) => refusing && isKey("ogrelay/", "one")(k) && ++refusals > 0
  const began = Date.now()
  const exit = yield* Effect.exit(env.run(one.bump({ n: 5 })))
  const waited = Date.now() - began
  const u = unavailableOf(exit)
  assert.ok(u !== undefined, `the caller of a turn the store keeps refusing heard ${String(exit)}, not Unavailable`)
  assert.equal(u.reason._tag, "StoreRefused")
  assert.equal(u.ran, true)
  assert.equal(u.kind, "actor")
  assert.equal(u.name, "ogrelay")
  assert.ok(waited >= WAIT, `it heard Unavailable after ${waited} ms, before RefusedTurnWait (${WAIT} ms)`)
  // (still tried after the caller heard it)
  const told = refusals
  yield* until(() => refusals > told, "a try after the caller heard Unavailable", 4 * WAIT + 1_000)
  if (then === "refusing") return
  // (the store recovers: the turn is applied once, before the next)
  refusing = false
  assert.equal(yield* env.run(one.bump({ n: 1 })), 8, "the refused turn was not applied exactly once once the store recovered")
})))

// ---------------------------------------------------------------- OG-4
const many = (async: boolean) => silently(Effect.scoped(Effect.gen(function* () {
  const { m, st, store } = storeOf()
  let seed = 7
  const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  if (async) st.delay = () => Math.floor(next() * 3)
  const env = yield* provider(store)
  const relays = Array.from({ length: 12 }, (_, i) => Actor.client(Relay)({ r: `r${i}` }))
  const results = yield* Effect.forEach(relays, (r, i) => Effect.forEach([1, 2, 3, 4], (n) => env.run(n % 2 === 0 ? r.pass({ n: i + n }) : r.bump({ n })), { concurrency: "unbounded" }), { concurrency: "unbounded" })
  const total = yield* env.run(Actor.client(Sink)({ s: "one" }).total())
  const finals = yield* Effect.forEach(relays, (r) => env.run(r.bump({ n: 0 })))
  assert.ok(st.maxInFlight <= 1, `${st.maxInFlight} writes were in flight at once`)
  assert.ok(m.size > 0)
  return { passes: results.map((rs) => [rs[1], rs[3]]), total, finals }
})))
const og4 = Effect.gen(function* () {
  const sync = yield* many(false)
  const gated = yield* many(true)
  assert.equal(gated.total, sync.total, "the sink's total differs from a synchronous store's")
  assert.deepEqual(gated.finals, sync.finals, "the relays' final states differ from a synchronous store's")
  assert.deepEqual(gated.finals, Array.from({ length: 12 }, () => 4))
  assert.equal(gated.total, Array.from({ length: 12 }, (_, i) => (i + 2) + (i + 4)).reduce((a, b) => a + b, 0))
})

// each actor's snapshots are written in turn order: the snapshot's own count of turns, in the order written
const og4order = silently(Effect.scoped(Effect.gen(function* () {
  const { st, store } = storeOf()
  const seen: Array<[string, number]> = []
  const watched: ShemProvider.Store["Service"] = { ...store, save: (k, v) => Effect.tap(store.save(k, v), () => Effect.sync(() => {
    if (k.startsWith("ogrelay/")) seen.push([k, (JSON.parse(v) as { turn: number }).turn])
  })) }
  let seed = 11
  st.delay = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * 3) }
  const env = yield* provider(watched)
  const r = Actor.client(Relay)({ r: "ordered" })
  yield* Effect.forEach(Array.from({ length: 30 }, (_, i) => i), (i) => env.run(r.bump({ n: i })), { concurrency: "unbounded" })
  let last = -1
  for (const [, turn] of seen) { assert.ok(turn >= last, `a snapshot of turn ${turn} was written after one of turn ${last}`); last = turn }
  assert.ok(seen.length >= 30)
  assert.ok(st.maxInFlight <= 1)
})))

// ---------------------------------------------------------------- OG-5
const og5 = (op: "triggerAt" | "create" | "submit", how: "made" | "die") => silently(Effect.scoped(Effect.gen(function* () {
  const { st, store } = storeOf()
  const env = yield* provider(store)
  const one = Actor.client(Relay)({ r: "one" })
  assert.equal(yield* env.run(one.bump({ n: 0 })), 0)
  st.hold = op === "triggerAt" ? (k) => k.startsWith("~timer/") : op === "create" ? (k) => k.startsWith("shem-init:") : (k) => k.startsWith("~receipt")
  const at = new Date(Date.now() + 150)
  const started = yield* Effect.forkDetach(env.run(op === "triggerAt" ? one.bump.triggerAt(at, { n: 10 })
    : op === "create" ? Effect.asVoid(Actor.create(Sink)({ s: "made" })) : Effect.asVoid(one.bump.submit({ n: 10 }))))
  yield* until(() => st.held.length === 1, "the held write")
  yield* meanwhile
  assert.ok(running(started), `the ${op} answered before its write was made`)
  st.held.shift()!.release(how)
  const exit = yield* Fiber.await(started)
  if (how === "made") assert.ok(Exit.isSuccess(exit), `the ${op} whose write was made failed: ${String(exit)}`)
  else assert.ok(Exit.isFailure(exit), `the ${op} whose write was refused answered`)
  yield* Effect.sleep(300)
  const now = yield* env.run(one.bump({ n: 0 }))
  if (op !== "create") assert.equal(now, how === "made" ? 10 : 0, how === "made" ? `the ${op} was not applied` : `the ${op} whose write was refused was applied`)
})))

// ---------------------------------------------------------------- OG-6
const og6 = silently(Effect.scoped(Effect.gen(function* () {
  const { st, store } = storeOf()
  const env = yield* provider(store)
  const one = Actor.client(Relay)({ r: "one" }), r = Actor.client(Rec)({ k: "x" })
  assert.equal(yield* env.run(one.bump({ n: 0 })), 0)
  assert.equal(yield* env.run(r.mark({ n: 0 })), 1)
  ran.length = 0
  st.hold = isKey("ogrelay/", "one")
  const bump = yield* Effect.forkDetach(env.run(one.bump({ n: 1 })))
  yield* until(() => st.held.length === 1, "the held save", 1_000)
  // (two later deliveries to another actor: neither handler starts while the write is in flight)
  const first = yield* Effect.forkDetach(env.run(r.mark({ n: 1 })))
  yield* meanwhile
  const second = yield* Effect.forkDetach(env.run(r.mark({ n: 2 })))
  yield* meanwhile
  assert.deepEqual(ran, [], `a later delivery's handler ran while a write was in flight: ${ran.join(", ")}`)
  st.held.shift()!.release("made")
  assert.equal(yield* Fiber.join(bump), 1)
  assert.equal(yield* Fiber.join(first), 2)
  assert.equal(yield* Fiber.join(second), 3)
  // (a handler is called more than once per input, by design, on every provider: its runs for one input are adjacent)
  const turns = ran.filter((x, i) => i === 0 || ran[i - 1] !== x)
  assert.deepEqual(turns, ["mark 1", "mark 2"], `the later deliveries ran other than once each, in order: ${ran.join(", ")}`)
})))

// ---------------------------------------------------------------- OG-7
const og7 = (how: "made" | "now" | "late") => silently(Effect.scoped(Effect.gen(function* () {
  const { m, st, store } = storeOf()
  // (a store from before: its timers in one entry; this one far off, never due in the check)
  m.set("~timers", JSON.stringify([{ id: "legacy", at: Date.now() + 1e9, to: { kind: "actor", actor: "ogrelay", key: "arg:x" }, wire: { t: "end", handle: "h-legacy", exit: { _tag: "Success", value: null }, toCaller: true } }]))
  if (how === "now") st.refuseNow = (k) => k.startsWith("~timer/")
  else st.hold = (k) => k.startsWith("~timer/")
  const built = yield* Effect.forkDetach(Effect.scoped(Effect.asVoid(provider(store))))
  if (how !== "now") {
    yield* until(() => st.held.length === 1, "the held write")
    yield* meanwhile
    assert.ok(running(built), "the provider's Layer was built before what it writes as it starts was made")
    st.held.shift()!.release(how === "made" ? "made" : "die")
  }
  const exit = yield* Fiber.await(built)
  if (how === "made") { assert.ok(Exit.isSuccess(exit), `the Layer whose start was made failed: ${String(exit)}`); assert.ok(m.has("~timer/legacy")); return }
  assert.ok(Exit.isFailure(exit) && !Exit.hasInterrupts(exit) && String(exit.cause).includes("moving a timer"), `the Layer whose start the store refused ${how === "now" ? "at once" : "late"} ended ${String(exit)}, not refused`)
})))

const checks: ReadonlyArray<readonly [string, Effect.Effect<void, unknown, never>]> = [
  ["OG-1 a suspended snapshot save holds the turn's reply, the request it sends, and later deliveries", og1],
  ["OG-2 a suspended save that dies refuses the turn, nothing of it out; it runs again, its caller hearing the saved run", refused("die")],
  ["OG-3 a suspended save refused by a typed failure (Fenced) refuses the turn alike; it runs again, heard once", refused("fenced")],
  ["OG-3 a save refused at once refuses the turn alike; it runs again, its caller hearing the saved run", refused("now")],
  ["OG-8 a call whose turn the store keeps refusing hears Unavailable (StoreRefused, ran) at RefusedTurnWait, still tried", og8("refusing")],
  ["OG-8 a store that recovers after the caller heard Unavailable applies the turn exactly once", og8("recovers")],
  ["OG-4 with every write suspending, many turns end as over a synchronous store, one write in flight at a time", og4],
  ["OG-4 with every write suspending, an actor's snapshots are written in turn order", og4order],
  ["OG-6 while a write is in flight no later delivery's handler starts; once it is made each runs once, in order", og6],
  ["OG-7 a store from before whose move to entries of their own is made: the provider's Layer is built once it is", og7("made")],
  ["OG-7 a store from before whose move the store refuses at once fails the provider's Layer", og7("now")],
  ["OG-7 a store from before whose move the store refuses late fails the provider's Layer, as at once", og7("late")],
  ...(["triggerAt", "create", "submit"] as const).flatMap((op) => (["made", "die"] as const).map((how) =>
    [`OG-5 a ${op} whose write suspends answers once it is ${how === "made" ? "made" : "refused (failing)"}`, og5(op, how)] as const))
]
/** The bound of one check: a few hundred milliseconds needed, ten seconds given. */
const LIMIT_MS = 10_000
const only = process.argv[2]
if (only !== undefined) {
  // (a child: one check)
  const [name, body] = checks[Number(only)]!
  await Effect.runPromise(check(name, body, `${LIMIT_MS} millis`))
  process.exit(failed ? 1 : 0)
}
// (the parent: each check in a process of its own, killed past its bound, so one that hangs, even spinning the event
// loop where no timeout can fire, fails alone and the next runs)
for (let i = 0; i < checks.length; i++) {
  const out = await new Promise<{ readonly text: string; readonly killed: boolean }>((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), String(i)], { stdio: ["ignore", "pipe", "pipe"] })
    let text = "", killed = false
    child.stdout.on("data", (d) => { text += String(d) })
    child.stderr.on("data", (d) => { text += String(d) })
    const kill = setTimeout(() => { killed = true; child.kill("SIGKILL") }, LIMIT_MS + 2_000)
    // (on "close", once its output is read to its end: at "exit" its last lines may still be in the pipe, ticket 303)
    child.once("close", (code) => { clearTimeout(kill); if (code !== 0 && !killed && !text.includes("not ok")) text += `not ok - ${checks[i]![0]}\n  exited ${code}\n`; resolve({ text, killed }) })
  })
  if (out.killed) { failed = true; console.log(`not ok - ${checks[i]![0]}\n  did not end within ${LIMIT_MS / 1000} s (killed)`) }
  else { if (out.text.includes("not ok")) failed = true; process.stdout.write(out.text) }
}
process.exit(failed ? 1 : 0)
