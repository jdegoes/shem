/**
 * Adversarial checks, pass 114 (runtime). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits
 * non-zero. Public API only (decision 297). Neither is a bug under decision 297: ADV114-1 is a cost (noted, fixed),
 * ADV114-2 checks a lead (a reply from another definition of the callee's name) that holds on every provider.
 */
import assert from "node:assert/strict"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { Duration, Effect, Exit, Layer, Logger, Schema } from "effect"
import { Actor, ShemProvider, Timer, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit: Duration.Input = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
const memStore = (): ShemProvider.Store["Service"] => {
  const m = new Map<string, string>()
  return { save: (k, v) => Effect.sync(() => { m.set(k, v) }), load: (k) => m.get(k), ids: () => [...m.keys()], remove: (k) => Effect.sync(() => { m.delete(k) }), saveClients: () => Effect.void, loadClients: () => undefined }
}

// ---------------------------------------------------------------- ADV114-1 (noted: cost)
// On ShemProvider.memory (no store) every element an actor emits to another actor's request was numbered and kept by
// its sender until the stream ended (`LocalSystem` transport `send`, internal/local.ts): `save`, which trims them once
// the caller's snapshot holds them, writes nothing without a store, so a long stream kept every element in memory
// (about 5 MB per 1,000 elements of 5 KB, measured). Without a store there is no restart nor refused turn to replay
// after, so they are no longer kept.
setFlagsFromString("--expose-gc")
const gc = runInNewContext("gc") as () => void
const Src = Actor.define("adv114src", { methods: { watch: { emits: Schema.String } } })
const src = Actor.implement(Src)({
  methods: {
    watch: Method.implement(Src.methods.watch)({
      state: Schema.Number, calls: { t: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }) => ({ state: 0, do: [request.t({ millis: 0 })] }),
        // (each element a flat string of its own, about 5 KB)
        response: { t: ({ state, emit, request }) => ({ state: state + 1, do: [emit(Array.from({ length: 1000 }, (_, i) => state + i).join(",")), request.t({ millis: 0 })] }) }
      }
    })
  }
})
const Sink = Actor.define("adv114sink", { methods: { go: {}, n: { result: Schema.Number } } })
const sink = Actor.implement(Sink)({
  state: Schema.Number, calls: { w: Call.one(Src.methods.watch) },
  on: { start: () => ({ state: 0 }), emitted: { w: ({ state }) => ({ state: state + 1 }) } },
  methods: { go: ({ request }) => [request.w(undefined, Actor.idFor(Src)())], n: ({ state, succeed }) => [succeed(state)] }
})
const adv1 = Effect.scoped(Effect.gen(function* () {
  const ctx = yield* Layer.build(ShemProvider.host(src, sink).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)))
  const c = Actor.client(Sink)()
  yield* Effect.provide(c.go(), ctx)
  yield* Effect.sleep(300)
  // (measured from the 1,000th element on: what the process allocates once while the stream warms up (compiled code,
  // caches) came to 2 to 7 MB, more on a loaded machine, and is no element kept; from there it grew 0.2 to 2 MB at 16
  // copies beside 24 busy loops, where 3,000 elements kept are 15 MB)
  const w0 = yield* Effect.provide(c.n(), ctx)
  for (let w = w0; w - w0 < 1000;) { yield* Effect.sleep(100); w = yield* Effect.provide(c.n(), ctx) }
  gc()
  const before = process.memoryUsage().heapUsed
  const n0 = yield* Effect.provide(c.n(), ctx)
  let n = n0
  while (n - n0 < 3000) { yield* Effect.sleep(100); n = yield* Effect.provide(c.n(), ctx) }
  gc()
  const grown = (process.memoryUsage().heapUsed - before) / 1e6
  // (kept, 3,000 elements of 5 KB are about 15 MB)
  assert.ok(grown < 6, `the heap grew ${grown.toFixed(1)} MB over ${n - n0} elements of a stream still running`)
}))

// ---------------------------------------------------------------- ADV114-2 (a lead, holds)
// An actor's typed id names definition Q, but its name is hosted as another definition Q2 (an actor's ids are not
// requirements: "an actor may live in another process or component"). Q2's result and element do not decode as Q's: each is a
// defect, and the request ends `Unavailable` (host.ts `receive`; ticket 13: a value that does not decode ends its call so,
// interrupted before); the outer call ends with one outcome (G5).
const Q = Actor.define("adv114q", { methods: { m: { result: Schema.Number }, s: { emits: Schema.Number, result: Schema.Number } } })
const Q2 = Actor.define("adv114q", { methods: { m: { result: Schema.String }, s: { emits: Schema.String, result: Schema.String } } })
const q2 = Actor.implement(Q2)({
  methods: {
    m: ({ succeed }) => [succeed("not a number")],
    s: Method.implement(Q2.methods.s)({ on: { start: ({ emit, succeed }) => [emit("x"), succeed("y")] } })
  }
})
/** How a request ended, as its caller reads it. */
const how = (response: Exit.Exit<unknown, unknown>): string => Exit.isSuccess(response) ? "ok"
  : response.cause.reasons.some((r) => r._tag === "Die" && r.defect instanceof ShemProvider.Unavailable) ? "unavailable"
  : Exit.hasInterrupts(response) ? "interrupted" : "failed"
const A = Actor.define("adv114a", { methods: { go: { argument: Schema.String, result: Schema.String } } })
const a = Actor.implement(A)({
  methods: {
    go: Method.implement(A.methods.go)({
      calls: { c: Call.one(Q.methods.m), d: Call.one(Q.methods.s) },
      on: {
        start: ({ argument: state, request }) => [state === "m" ? request.c(undefined, Actor.idFor(Q)()) : request.d(undefined, Actor.idFor(Q)())],
        response: { c: ({ response, succeed }) => [succeed(how(response))], d: ({ response, succeed }) => [succeed(how(response))] }
      }
    })
  }
})
const adv2 = (durable: boolean) => Effect.gen(function* () {
  const base = durable ? ShemProvider.persistent.pipe(Layer.provide(Layer.succeed(ShemProvider.Store, memStore()))) : ShemProvider.memory
  const env = ShemProvider.host(a, q2).pipe(Layer.provideMerge(base), Layer.provide(quiet))
  for (const which of ["m", "s"]) {
    const r = yield* Effect.timeout(Effect.provide(Actor.client(A)().go(which), env), "5 seconds")
    assert.equal(r, "unavailable", `the request to ${which}`)
  }
})

await Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV114-1 on the memory provider, a running stream between actors keeps no element its caller has had", adv1)
  for (const durable of [false, true])
    yield* check(`ADV114-2 a request whose callee's name is hosted as another definition, whose answers do not decode, ends Unavailable (${durable ? "SQLite-like store" : "memory"})`, adv2(durable))
}))
if (failed) process.exit(1)
