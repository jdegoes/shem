/**
 * Ticket 283: a call one per key made inside its own run, while it runs, with that run's function and key, would attach
 * to the run it is part of and wait on itself for ever. It ends at once, `Unavailable` (`CallCycle`, `ran: true`), and
 * the run goes on. On memory and SQLite; Effect Cluster's, Cloudflare's and Golem's checks are their packages'.
 *
 * - SA1 memory, SA2 SQLite: a run of `saself` called with a given key calls `saself` with its own key (its
 *   `IdempotencyKey`, given): from the run itself, from a fiber it forked, and from inside a streaming run (`sastream`
 *   calling itself), each ends `CallCycle` within the bound, its chain naming the run and back, `ran: true`, and the run
 *   goes on to answer. A call with another key, or a call of another function with the run's key, runs: not refused.
 *   A run that run called (`saother`, with the same key), calling itself with its key, ends `CallCycle` under its own
 *   run, not its caller's.
 *
 * - SA3 memory, SA4 SQLite: the same through `ShemProvider.remote` (decision 391: a provider's call by name goes
 *   through the function's table as a direct call does, ticket 118 F4): a run's call of itself through `remote` with
 *   its key ends `CallCycle`, and two callers through `remote` with one key while it runs attach to one run.
 *
 * Without the check each self-call waits on itself: its bound (3 s) ends it as `hung`, and the check fails.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Fn, Idempotency, ShemProvider } from "../src/shem/index.js"
import { storeOf } from "./function-table-app.js"

const Mode = Schema.Literals(["self", "forked", "other-key", "other-fn", "nested", "leaf", "remote", "held"])
const SaSelf = Fn.define("saself", { argument: { mode: Mode }, result: Schema.String })
const SaOther = Fn.define("saother", { argument: { mode: Mode }, result: Schema.String })
const SaStream = Fn.define("sastream", { argument: { mode: Mode }, emits: Schema.String, result: Schema.String })

/** What a call heard: `v:<value>`, `u:<reason>|<ran>|<chain>` for an `Unavailable`, `hung` past its bound. */
const heard = (exit: Exit.Exit<unknown, unknown>): string => {
  if (Exit.isSuccess(exit)) return `v:${String(exit.value)}`
  const d = exit.cause.reasons.find((r) => Cause.isDieReason(r))
  const defect = d !== undefined && Cause.isDieReason(d) ? d.defect : undefined
  if (defect instanceof ShemProvider.Unavailable) {
    const chain = "chain" in defect.reason ? (defect.reason.chain as ReadonlyArray<string>).join(" -> ") : ""
    return `u:${defect.reason._tag}|${String(defect.ran)}|${chain}`
  }
  if (Cause.hasInterrupts(exit.cause)) return "i"
  const f = exit.cause.reasons.find((r) => Cause.isFailReason(r))
  if (f !== undefined && Cause.isFailReason(f) && (f.error as { _tag?: string })._tag === "TimeoutError") return "hung"
  return `e:${String(Cause.squash(exit.cause)).split("\n")[0]}`
}
const BOUND = "3 seconds"
const keyed = <A, E, R>(e: Effect.Effect<A, E, R>, key: string) => Idempotency.withIdempotencyKey(e, key)
const callOf = (f: typeof SaSelf | typeof SaOther, mode: typeof Mode.Type, key: string) =>
  Effect.map(Effect.exit(Effect.timeout(keyed(Fn.client(f)({ mode }) as Effect.Effect<string>, key), BOUND)), heard)

// (SA3, SA4: the context `ShemProvider.remote({ functions: [SaSelf] })` gives, over the provider under test; the runs
// `held` counted, and its latch, which the check opens once both callers wait)
const viaRemote: { ctx: Context.Context<never> | undefined } = { ctx: undefined }
const heldRuns = { n: 0, latch: Effect.runSync(Deferred.make<void>()) }
/** A run's own key, and what its self-call heard (or its other call's end) for `mode`. */
const body = (mode: typeof Mode.Type) => Effect.gen(function* () {
  if (mode === "leaf") return "leaf"
  if (mode === "held") { heldRuns.n++; yield* Deferred.await(heldRuns.latch); return "held" }
  const own = yield* Idempotency.IdempotencyKey
  if (own === undefined) return "no key"
  if (mode === "self") return yield* callOf(SaSelf, "leaf", own)
  if (mode === "other-key") return yield* callOf(SaSelf, "leaf", `${own}-other`)
  if (mode === "other-fn") return yield* callOf(SaOther, "leaf", own)
  if (mode === "nested") return yield* callOf(SaOther, "self", own)
  if (mode === "remote") return yield* Effect.provide(callOf(SaSelf, "leaf", own), viaRemote.ctx!)
  const fiber = yield* Effect.forkChild(callOf(SaSelf, "leaf", own))
  return yield* Fiber.join(fiber)
})
const saSelf = Fn.implement(SaSelf)(({ mode }) => body(mode))
// (`self`: its own call with its key, from a run its caller's run made: its own run is the one it is in, not its caller's)
const saOther = Fn.implement(SaOther)(({ mode }) => mode === "leaf" ? Effect.succeed("other-leaf")
  : mode === "self" ? Effect.flatMap(Idempotency.IdempotencyKey, (own) => callOf(SaOther, "leaf", own!)) : Effect.succeed("other"))
// (a streaming run calling itself with its key: it emits what that call heard, then answers "done")
const saStream = Fn.implement(SaStream)(({ mode }) => mode === "leaf" ? Ch.succeed("leaf") as never : Ch.unwrap(Effect.gen(function* () {
  const own = yield* Idempotency.IdempotencyKey
  const got: Array<string> = []
  const exit = yield* Effect.exit(Effect.timeout(Ch.runForEach(keyed(Fn.client(SaStream)({ mode: "leaf" }) as never, own!) as never, (e: string) => Effect.sync(() => { got.push(e) })) as Effect.Effect<unknown>, BOUND))
  return Ch.fromIterable([...got, heard(exit)]).pipe(Ch.mapDone(() => "done"))
})) as never)
const functions = Layer.mergeAll(saSelf, saOther, saStream)
// (registered, so `remote` finds it: SA3, SA4)
const registered = ShemProvider.register(SaSelf).pipe(Layer.provide(saSelf))

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, Scope.Scope>) => Effect.map(Effect.exit(Effect.scoped(body)), (exit) => {
  if (exit._tag === "Success") console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 14).join("\n  ")}`) }
})

const sa = (sqlite: boolean) => Effect.gen(function* () {
  const store = sqlite ? yield* storeOf("SQLite") : undefined
  const provider = store === undefined ? ShemProvider.memory : ShemProvider.persistent.pipe(Layer.provide(Layer.succeed(ShemProvider.Store, store)))
  const ctx = yield* Layer.build(Layer.merge(functions, registered).pipe(Layer.provideMerge(provider as never), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>)
  const top = (f: typeof SaSelf, mode: typeof Mode.Type, key: string) => Effect.provide(callOf(f, mode, key), ctx)
  const w = sqlite ? "SQLite" : "memory"
  const cycle = (k: string) => `v:u:CallCycle|true|function saself (key ${JSON.stringify(k)}) -> function saself (key ${JSON.stringify(k)})`
  assert.equal(yield* top(SaSelf, "self", "k1"), cycle("k1"), `${w}: the run's own call with its key ends CallCycle, and the run answers`)
  assert.equal(yield* top(SaSelf, "forked", "k2"), cycle("k2"), `${w}: a fiber the run forked, calling with its key, ends CallCycle`)
  assert.equal(yield* top(SaSelf, "other-key", "k3"), "v:v:leaf", `${w}: a call with another key runs`)
  assert.equal(yield* top(SaSelf, "other-fn", "k4"), "v:v:other-leaf", `${w}: a call of another function with the run's key runs`)
  const other = (k: string) => `function saother (key ${JSON.stringify(k)})`
  assert.equal(yield* top(SaSelf, "nested", "k6"), `v:v:u:CallCycle|true|${other("k6")} -> ${other("k6")}`, `${w}: a run another run called, calling with its own key, ends CallCycle under its own run`)
  // (and the self-call's key, its run ended, is answered from the table: no cycle once the run is over)
  assert.equal(yield* top(SaSelf, "self", "k1"), cycle("k1"), `${w}: the same key again hears the kept end, one run`)
  const got: Array<string> = []
  const exit = yield* Effect.exit(Effect.provide(Effect.timeout(Ch.runForEach(keyed(Fn.client(SaStream)({ mode: "self" }) as never, "k5") as never, (e: string) => Effect.sync(() => { got.push(e) })) as Effect.Effect<unknown>, BOUND), ctx))
  const party = `function sastream (key "k5")`
  assert.equal([...got, heard(exit)].join(" "), `u:CallCycle|true|${party} -> ${party} v:done`, `${w}: a streaming run's call with its key ends CallCycle`)
})

// (SA3, SA4: through `remote`, built over the same provider and functions)
const saRemote = (sqlite: boolean) => Effect.gen(function* () {
  const store = sqlite ? yield* storeOf("SQLite") : undefined
  const provider = store === undefined ? ShemProvider.memory : ShemProvider.persistent.pipe(Layer.provide(Layer.succeed(ShemProvider.Store, store)))
  const ctx = yield* Layer.build(Layer.merge(functions, registered).pipe(Layer.provideMerge(provider as never), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>)
  viaRemote.ctx = yield* Layer.build(ShemProvider.remote({ functions: [SaSelf] }).pipe(Layer.provide(Layer.succeedContext(ctx))) as unknown as Layer.Layer<never>)
  const w = sqlite ? "SQLite" : "memory"
  const remote = (mode: typeof Mode.Type, key: string) => Effect.provide(callOf(SaSelf, mode, key), viaRemote.ctx!)
  const party = (k: string) => `function saself (key ${JSON.stringify(k)})`
  assert.equal(yield* remote("remote", "r1"), `v:u:CallCycle|true|${party("r1")} -> ${party("r1")}`, `${w}: a run's call of itself through remote with its key ends CallCycle, and the run answers`)
  assert.equal(yield* remote("other-key", "r2"), "v:v:leaf", `${w}: a call through remote with another key runs`)
  heldRuns.n = 0
  heldRuns.latch = yield* Deferred.make<void>()
  const a = yield* Effect.forkChild(remote("held", "r3"))
  const b = yield* Effect.forkChild(remote("held", "r3"))
  // (the run started; then the latch opens once both callers are made: a second run would count 2)
  while (heldRuns.n === 0) yield* Effect.yieldNow
  yield* Effect.yieldNow
  yield* Deferred.succeed(heldRuns.latch, undefined)
  assert.deepEqual([yield* Fiber.join(a), yield* Fiber.join(b), heldRuns.n], ["v:held", "v:held", 1], `${w}: two callers through remote with one key while it runs attach to one run`)
})

const main = Effect.gen(function* () {
  yield* check("SA1 memory: a call one per key made inside its own run, with its key, ends CallCycle; the run goes on", sa(false))
  yield* check("SA2 SQLite: a call one per key made inside its own run, with its key, ends CallCycle; the run goes on", sa(true))
  yield* check("SA3 memory: through ShemProvider.remote, a run's call with its own key ends CallCycle, and one key's callers attach to one run", saRemote(false))
  yield* check("SA4 SQLite: through ShemProvider.remote, a run's call with its own key ends CallCycle, and one key's callers attach to one run", saRemote(true))
})
await Effect.runPromise(main)
if (failed) process.exit(1)
