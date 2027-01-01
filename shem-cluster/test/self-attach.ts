/**
 * Ticket 283 on Effect Cluster: a call one per key made inside its own run, while it runs, with that run's function
 * and key, would attach to the run it is part of and wait on itself for ever. It ends at once, `Unavailable`
 * (`CallCycle`, `ran: true`), and the run goes on. Core's check (code/shem/test/self-attach.ts) is memory's and
 * SQLite's; this one runs the same cases on one Cluster runner over SQLite, where a run one per key is the function's
 * table entity's (ticket 118 F2, `executeCall` with scope "", which marks the run's own).
 *
 * - SA-CL1: a run of `saself` called with a given key calls `saself` with its own key: from the run itself, from a
 *   fiber it forked, and from inside a streaming run (`sastream` calling itself), each ends `CallCycle` within the
 *   bound, its chain naming the run and back, `ran: true`, and the run goes on to answer. A call with another key, or a
 *   call of another function with the run's key, runs. A run that run called (`saother`, the same key), calling itself
 *   with its key, ends `CallCycle` under its own run, not its caller's. The first key again hears the kept end.
 * - SA-CL2: the same through `ShemProvider.remote` (decision 391: a provider's call by name goes through the
 *   function's table as a direct call does, ticket 118 F4): a run's call of itself through `remote` with its key ends
 *   `CallCycle`; a call through `remote` with another key runs; and two callers through `remote` with one key while it
 *   runs attach to one run (the second's attach seen by the runner's `fnAttached` hook before the run is let go).
 *
 * Without the check each self-call waits on itself: its bound (`BOUND`) ends it as `hung`, and the check fails. The
 * bound only fails a check (a cycle ends at once, with no commit): it is function-table.ts's `WAIT` for one call.
 *
 * `SHEM_SA_ONLY=<prefix>` runs only the checks whose names start with it (self-attach-mutants.mjs's targets).
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Fn, Idempotency, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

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
const BOUND = "30 seconds"
const keyed = <A, E, R>(e: Effect.Effect<A, E, R>, key: string) => Idempotency.withIdempotencyKey(e, key)
const callOf = (f: typeof SaSelf | typeof SaOther, mode: typeof Mode.Type, key: string) =>
  Effect.map(Effect.exit(Effect.timeout(keyed(Fn.client(f)({ mode }) as Effect.Effect<string>, key), BOUND)), heard)

// (SA-CL2: the context `ShemProvider.remote({ functions: [SaSelf] })` gives over the runner; the runs `held` counted,
// and its latch, which the check opens once the second caller has attached)
const viaRemote: { ctx: Context.Context<never> | undefined } = { ctx: undefined }
const heldRuns = { n: 0, latch: Effect.runSync(Deferred.make<void>()) }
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
const saOther = Fn.implement(SaOther)(({ mode }) => mode === "leaf" ? Effect.succeed("other-leaf")
  : mode === "self" ? Effect.flatMap(Idempotency.IdempotencyKey, (own) => callOf(SaOther, "leaf", own!)) : Effect.succeed("other"))
const saStream = Fn.implement(SaStream)(({ mode }) => mode === "leaf" ? Ch.succeed("leaf") as never : Ch.unwrap(Effect.gen(function* () {
  const own = yield* Idempotency.IdempotencyKey
  const got: Array<string> = []
  const exit = yield* Effect.exit(Effect.timeout(Ch.runForEach(keyed(Fn.client(SaStream)({ mode: "leaf" }) as never, own!) as never, (e: string) => Effect.sync(() => { got.push(e) })) as Effect.Effect<unknown>, BOUND))
  return Ch.fromIterable([...got, heard(exit)]).pipe(Ch.mapDone(() => "done"))
})) as never)
// (registered too, so `remote` finds saself: SA-CL2)
const functions = Layer.mergeAll(saSelf, saOther, saStream, ShemProvider.register(SaSelf).pipe(Layer.provide(saSelf)))

// (the runner's hook: the calls that attached to a run, function-table.ts's `fnAttached`)
const attached: Array<string> = []
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = { fnAttached: (_at: string, listener: string) => { attached.push(listener) } }

let failed = false
const only = process.env.SHEM_SA_ONLY ?? ""
const check = (name: string, body: Effect.Effect<void, unknown, Scope.Scope>) => Effect.gen(function* () {
  if (!name.startsWith(only)) return
  const exit = yield* Effect.exit(Effect.scoped(Effect.timeout(body, "120 seconds")))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${Cause.pretty(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

const port = await portBlock(4)
let nextPort = port
/** One runner over a fresh SQLite file, the functions built over it: its context. Closed with the check's scope. */
const runner = Effect.gen(function* () {
  const sqlite = join(tempDir(join(tmpdir(), "shem-cluster-self-attach-")), "shem.db")
  const app = (functions as Layer.Layer<any, never, any>).pipe(Layer.provideMerge(ShemCluster.provider),
    Layer.provideMerge(ShemCluster.runner({ sqlite, runner: { port: nextPort++ } }) as Layer.Layer<any, unknown>), Layer.provide(Logger.layer([])))
  return (yield* Layer.build(app)) as Context.Context<never>
})
const party = (f: string, k: string) => `function ${f} (key ${JSON.stringify(k)})`
const cycle = (f: string, k: string) => `u:CallCycle|true|${party(f, k)} -> ${party(f, k)}`

const sa1 = Effect.gen(function* () {
  const ctx = yield* runner
  const top = (f: typeof SaSelf, mode: typeof Mode.Type, key: string) => Effect.provide(callOf(f, mode, key), ctx)
  assert.equal(yield* top(SaSelf, "self", "k1"), `v:${cycle("saself", "k1")}`, "the run's own call with its key ends CallCycle, and the run answers")
  assert.equal(yield* top(SaSelf, "forked", "k2"), `v:${cycle("saself", "k2")}`, "a fiber the run forked, calling with its key, ends CallCycle")
  assert.equal(yield* top(SaSelf, "other-key", "k3"), "v:v:leaf", "a call with another key runs")
  assert.equal(yield* top(SaSelf, "other-fn", "k4"), "v:v:other-leaf", "a call of another function with the run's key runs")
  assert.equal(yield* top(SaSelf, "nested", "k6"), `v:v:${cycle("saother", "k6")}`, "a run another run called, calling with its own key, ends CallCycle under its own run")
  assert.equal(yield* top(SaSelf, "self", "k1"), `v:${cycle("saself", "k1")}`, "the same key again hears the kept end, one run")
  const got: Array<string> = []
  const exit = yield* Effect.exit(Effect.provide(Effect.timeout(Ch.runForEach(keyed(Fn.client(SaStream)({ mode: "self" }) as never, "k5") as never, (e: string) => Effect.sync(() => { got.push(e) })) as Effect.Effect<unknown>, BOUND), ctx))
  assert.equal([...got, heard(exit)].join(" "), `${cycle("sastream", "k5")} v:done`, "a streaming run's call with its key ends CallCycle")
})

const sa2 = Effect.gen(function* () {
  const ctx = yield* runner
  viaRemote.ctx = (yield* Layer.build(ShemProvider.remote({ functions: [SaSelf] }).pipe(Layer.provide(Layer.succeedContext(ctx))) as unknown as Layer.Layer<never>)) as Context.Context<never>
  const remote = (mode: typeof Mode.Type, key: string) => Effect.provide(callOf(SaSelf, mode, key), viaRemote.ctx!)
  assert.equal(yield* remote("remote", "r1"), `v:${cycle("saself", "r1")}`, "a run's call of itself through remote with its key ends CallCycle, and the run answers")
  assert.equal(yield* remote("other-key", "r2"), "v:v:leaf", "a call through remote with another key runs")
  heldRuns.n = 0
  heldRuns.latch = yield* Deferred.make<void>()
  attached.length = 0
  const a = yield* Effect.forkChild(remote("held", "r3"))
  const t = performance.now()
  while (heldRuns.n === 0) { if (performance.now() - t > 30_000) return yield* Effect.die(new Error("the held run never began")); yield* Effect.sleep(5) }
  const b = yield* Effect.forkChild(remote("held", "r3"))
  while (attached.length === 0) { if (performance.now() - t > 30_000) return yield* Effect.die(new Error(`the second caller never attached (runs begun: ${heldRuns.n})`)); yield* Effect.sleep(5) }
  yield* Deferred.succeed(heldRuns.latch, undefined)
  assert.deepEqual([yield* Fiber.join(a), yield* Fiber.join(b), heldRuns.n], ["v:held", "v:held", 1], "two callers through remote with one key while it runs attach to one run")
})

await Effect.runPromise(Effect.gen(function* () {
  yield* check("SA-CL1 Cluster: a call one per key made inside its own run, with its key, ends CallCycle; the run goes on", sa1)
  yield* check("SA-CL2 Cluster: through ShemProvider.remote, a run's call with its own key ends CallCycle, and one key's callers attach to one run", sa2)
}))
if (failed) process.exit(1)
