/**
 * Ticket 33: memory and SQLite let go of an idle actor (`ShemProvider.IdleTime`), as Effect Cluster passivates an idle
 * entity and Cloudflare and Golem evict an idle object or agent, and restore it on its next message. On memory, on
 * `persistent` over a memory store, and on SQLite, with `IdleTime` 100 ms:
 * - IDLE1: an actor with no open work leaves memory after its idle time, and its next call finds its state.
 * - IDLE2: an actor serving an invocation (its method waiting on a slow function) stays in memory past its idle time,
 *   and leaves once the invocation has ended and its idle time passed again.
 * - IDLE3: an actor let go with a timed trigger pending is woken by it: the trigger is applied once.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import { Effect, Exit, Fiber, Layer, Logger, Schema } from "effect"
import { Actor, Call, Fn, Method, ShemProvider } from "../src/shem/index.js"
import { SYSTEM } from "../src/shem/internal/launch.js"

let failed = false
const check = (name: string, body: () => Promise<void>) => body().then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e instanceof Error ? e.message : e).split("\n").join("\n  ")}`) })

const IDLE = 100
const Counter = Actor.define("idle33", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number }, run: { argument: { millis: Schema.Number }, result: Schema.String } } })
const Slow = Fn.define("idle33slow", { argument: { millis: Schema.Number }, result: Schema.String })
const slow = Fn.implement(Slow)(({ millis }) => Effect.as(Effect.sleep(millis), "worked"))
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    run: Method.implement(Counter.methods.run)({ calls: { f: Call.one(Slow) }, on: {
      start: ({ argument, request }) => [request.f(argument)],
      response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] } } })
  },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
const platforms: ReadonlyArray<readonly [string, () => Layer.Layer<ShemProvider.ShemProvider>]> = [
  ["memory", () => ShemProvider.memory],
  ["memory store", () => ShemProvider.persistent.pipe(Layer.provide(ShemProvider.memoryStore))],
  ["SQLite", () => ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(":memory:")))]
]
const envOf = (platform: Layer.Layer<ShemProvider.ShemProvider>) =>
  ShemProvider.host(counter).pipe(Layer.provide(slow), Layer.provideMerge(slow), Layer.provideMerge(platform),
    Layer.provide(Layer.succeed(ShemProvider.IdleTime, `${IDLE} millis`)), Layer.provide(Logger.layer([])))
/** The ids of the actors in memory, and how many were let go so far. */
const inMemory = Effect.map(Effect.service(ShemProvider.ShemProvider), (p) => {
  const sys = (p as unknown as Record<symbol, { ids(): ReadonlyArray<string>; readonly letGo: { readonly count: number } } & Record<string, Map<unknown, unknown>>>)[SYSTEM]!
  return { ids: sys.ids(), letGo: sys.letGo.count, timers: sys["timers"]!.size + sys["firing"]!.size }
})
/** Waits, polling every 20 ms, until `ready` holds of what is in memory (at most 5 s, else it fails naming `what`). */
const until = (what: string, ready: (m: { readonly ids: ReadonlyArray<string>; readonly letGo: number; readonly timers: number }) => boolean) => Effect.gen(function* () {
  for (const t0 = Date.now(); ;) {
    const m = yield* inMemory
    if (ready(m)) return m
    if (Date.now() - t0 > 5_000) return yield* Effect.die(new Error(`${what}, not within 5 s (in memory: ${JSON.stringify(m.ids)})`))
    yield* Effect.sleep(20)
  }
})
const run = <A>(platform: Layer.Layer<ShemProvider.ShemProvider>, program: Effect.Effect<A, unknown, any>) =>
  Effect.runPromise(program.pipe(Effect.timeout("20 seconds"), Effect.provide(envOf(platform))) as Effect.Effect<A, unknown>)
const key = (start: number) => `idle33/arg:${JSON.stringify({ start })}`

await check("IDLE1 an actor with no open work leaves memory after its idle time, and its next call finds its state", async () => {
  for (const [where, platform] of platforms) {
    const got = await run(platform(), Effect.gen(function* () {
      const c = Actor.client(Counter)({ start: 5 })
      const first = yield* c.next()
      const held = yield* inMemory
      if (!held.ids.includes(key(5))) return yield* Effect.die(new Error(`${where}: the control: the actor is not in memory after its call`))
      yield* until(`${where}: the idle actor was not let go`, (m) => !m.ids.includes(key(5)))
      const second = yield* c.next()
      return { first, second }
    }))
    if (got.second !== 7) throw new Error(`${where}: the actor let go lost its state: its next call gave ${got.second}, not 7 (first ${got.first})`)
  }
})
await check("IDLE2 an actor serving an invocation stays in memory past its idle time, and leaves once it has ended", async () => {
  for (const [where, platform] of platforms) {
    await run(platform(), Effect.gen(function* () {
      const c = Actor.client(Counter)({ start: 10 })
      const call = yield* Effect.forkChild(c.run({ millis: 6 * IDLE }))
      yield* until(`${where}: the control: the actor serving its call is in memory`, (m) => m.ids.includes(key(10)))
      yield* Effect.sleep(3 * IDLE)
      const during = yield* inMemory
      if (!during.ids.includes(key(10))) return yield* Effect.die(new Error(`${where}: the actor was let go with an invocation open`))
      const answer = yield* Fiber.await(call)
      if (!Exit.isSuccess(answer) || answer.value !== "worked") return yield* Effect.die(new Error(`${where}: the open call ended ${String(answer)}`))
      yield* until(`${where}: the actor was not let go once its invocation ended`, (m) => !m.ids.includes(key(10)))
      const n = yield* c.next()
      if (n !== 11) return yield* Effect.die(new Error(`${where}: the actor let go lost its state: next gave ${n}, not 11`))
    }))
  }
})
await check("IDLE3 an actor let go with a timed trigger pending is woken by it, and the trigger is applied once", async () => {
  for (const [where, platform] of platforms) {
    await run(platform(), Effect.gen(function* () {
      const c = Actor.client(Counter)({ start: 20 })
      yield* c.next()
      const letGo = (yield* inMemory).letGo
      yield* c.next.triggerAt(new Date(Date.now() + 6 * IDLE))
      yield* until(`${where}: the idle actor with a trigger pending was not let go`, (m) => !m.ids.includes(key(20)) && m.letGo > letGo)
      // (its timer leaves the system once its wire is applied, its actor restored for it)
      yield* until(`${where}: the trigger was not applied`, (m) => m.timers === 0)
      const n = yield* c.next()
      if (n !== 23) return yield* Effect.die(new Error(`${where}: after the trigger, next gave ${n}, not 23 (the trigger applied other than once)`))
    }))
  }
})
process.exit(failed ? 1 : 0)
