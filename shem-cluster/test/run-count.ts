/**
 * Ticket 170 on Effect Cluster: record before send. A function call's run is numbered by the call's own count of runs
 * (`~fnrun/<entity>`), so a run again after its runner died is numbered past it, and its receiver hears one run
 * (ticket 27). The count is a write of the run's own; refused (later, as a write is on a busy file or a lapsed lease:
 * `Fenced`, `Stalled`), its elements went out all the same, their sends waiting only for the write to end; and a run
 * again after a death read the count before it, took the same number, and its receiver heard two runs spliced: the call
 * never ended (ticket31 under load, 2026-12-26). Now a run sends nothing until its count is written, and a count
 * refused gives the run up: nothing of it is sent, its `Run` stays unanswered, and the next runner runs it again.
 *
 * - RC1: the count write of the first run held pending (the test hook `refuseWrite`), and refused, never made, only
 *   once the run's first send is parked waiting for it (`countWait`): no clock decides when. A send of the run that
 *   reaches the wire (`runSent`) while the write is pending, or after its refusal, fails the check at once. Once
 *   refused, the check waits for the run's end under the refusal (`countRefused`, said once the run is stopped); then
 *   for every send fiber the run handed to its destination's chain (none, if none was sent) to settle, so a send
 *   ordered just before the end is seen too, and requires that none was sent. Then the runner restarts over the same file, writes allowed again: the call runs again
 *   once, numbered past every run of it that sent (none: run 1), and its receipt hears that run's six elements, in
 *   order, and its result.
 *   Its one bound, `ENDED_WITHIN`, only fails the check: a run whose first send neither parks for its count nor
 *   reaches the wire, or that, refused, neither sends nor ends (none would fail it otherwise). Derived: the first
 *   element is due 50 ms after the run starts (`T27_GAP`), and the run's end needs no I/O (its fiber interrupted, in
 *   process); 10 s for each wait is two hundred times that, for a loaded machine.
 *
 * Mutants (`run-count-mutants.mjs`): `send-before-count`, the run's sends no longer waiting for its count, and
 * `refusal-ignored`, waiting for it but going out though it was refused (as before ticket 170): RC1 says "sent element
 * ... of a run whose count write was refused".
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Fiber, Layer, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Invocation, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { endOf } from "./gates.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

const dir = tempDir(join(tmpdir(), "shem-cluster-run-count-"))
// (the function's elements 50 ms apart, as ticket27-app.ts is loaded; no runs database: a run again ends on its own)
process.env.T27_GAP ??= "50"
delete process.env.T27_RUNS_DB
const { Fwd, fwd, stream, COUNT } = await import("./ticket27-app.js")

const ENDED_WITHIN = 10_000

// ---------------------------------------------------------------- the hooks

const state = {
  armed: true,
  refusedEntity: undefined as string | undefined,
  refusals: 0,
  refuse: undefined as (() => void) | undefined,
  waiting: false,
  ended: undefined as string | undefined,
  sentWhileRefused: [] as Array<string>,
  sentAfter: [] as Array<string>,
  fibers: [] as Array<Fiber.Fiber<void>>
}
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  refuseWrite: (entry: string) => {
    if (!state.armed || !entry.startsWith("~fnrun/") || state.refusedEntity !== undefined) return undefined
    state.refusedEntity = entry.slice("~fnrun/".length)
    state.refusals++
    return new Promise<void>((resolve) => { state.refuse = resolve })
  },
  countWait: (entity: string) => { if (entity === state.refusedEntity) state.waiting = true },
  countRefused: (entity: string) => { if (entity === state.refusedEntity) state.ended ??= entity },
  runSent: (entity: string, id: string, fiber: Fiber.Fiber<void> | undefined) => {
    if (entity !== state.refusedEntity) return
    if (!state.armed) { state.sentAfter.push(id); return }
    state.sentWhileRefused.push(id)
    if (fiber !== undefined) state.fibers.push(fiber)
  }
}

// ---------------------------------------------------------------- the case

const port = await portBlock(2)
const sqlite = join(dir, "cluster.db")
const layer = (p: number) => (ShemProvider.host(fwd) as Layer.Layer<never, never, any>).pipe(Layer.provide(stream as Layer.Layer<never, never, any>),
  Layer.provideMerge(ShemCluster.provider), Layer.provideMerge(ShemCluster.runner({ sqlite, runner: { port: p } }) as Layer.Layer<any, unknown>))

const body = Effect.gen(function* () {
  const wrong: Array<string> = []
  let scope = yield* Scope.make()
  let ctx = yield* Layer.buildWithScope(layer(port) as unknown as Layer.Layer<never>, scope)
  const receipt = yield* Effect.provide(Actor.client(Fwd)({ k: "g" }).relay.submit({ call: "g" }), ctx)
  // (the run's first send parked for its count, the write still pending; a send of the run meanwhile fails at once)
  let t = performance.now()
  while (!state.waiting && state.sentWhileRefused.length === 0 && performance.now() - t < ENDED_WITHIN) yield* Effect.sleep(10)
  const sentPending = state.sentWhileRefused.length
  // (then refused: the run's end under the refusal; a send of the run meanwhile fails at once)
  state.refuse?.()
  t = performance.now()
  while (sentPending === 0 && state.waiting && state.ended === undefined && state.sentWhileRefused.length === 0 && performance.now() - t < ENDED_WITHIN) yield* Effect.sleep(10)
  if (state.refusals !== 1) wrong.push(`the control: the run's count write was asked ${state.refusals} times, not once`)
  if (sentPending > 0) wrong.push(`sent element ${state.sentWhileRefused[0]} of a run whose count write was refused, while the write was pending`)
  else if (!state.waiting) wrong.push(`the run's first send neither waited for its count nor was sent within ${ENDED_WITHIN} ms`)
  else if (state.sentWhileRefused.length > 0) wrong.push(`sent element ${state.sentWhileRefused[0]} of a run whose count write was refused (${state.sentWhileRefused.length} sends)`)
  else if (state.ended === undefined) wrong.push(`the run whose count write was refused neither ended nor sent within ${ENDED_WITHIN} ms`)
  else {
    // (every send fiber it handed over settled: nothing more of it can go out)
    yield* Fiber.awaitAll(state.fibers)
    if (state.sentWhileRefused.length > 0) wrong.push(`sent element ${state.sentWhileRefused[0]} of a run whose count write was refused, after its end`)
  }
  state.armed = false
  yield* Scope.close(scope, Exit.void)
  // (writes allowed again: the next runner runs the call again, and its receipt hears that one run)
  scope = yield* Scope.make()
  ctx = yield* Layer.buildWithScope(layer(port + 1) as unknown as Layer.Layer<never>, scope)
  const heard: Array<string> = []
  const exit = yield* Effect.exit(Effect.timeout(Effect.provide(Effect.flatMap(Invocation.attach(Fwd)(receipt), (call) =>
    Ch.runForEach(call as never, (e: string) => Effect.sync(() => { heard.push(e) }))), ctx), "60 seconds"))
  const runs = new Set(heard.map((e) => e.slice(0, e.lastIndexOf(":"))))
  const wanted = Array.from({ length: COUNT }, (_, i) => `:${i + 1}`)
  if (runs.size !== 1 || heard.length !== COUNT || !heard.every((e, i) => e.endsWith(wanted[i]!)))
    wrong.push(`the receipt heard ${heard.join(" ") || "nothing"}, not one run's ${COUNT} elements in order`)
  const run = [...runs][0]
  // (numbered past every run of the call that sent: none did, so the run again is run 1, its count now written)
  const numbers = new Set(state.sentAfter.map((id) => id.split("#")[1]))
  if (numbers.size !== 1 || !numbers.has("r1")) wrong.push(`the run again was numbered ${[...numbers].join(", ") || "(nothing sent)"}, not r1 alone (no run of the call sent before it)`)
  if (endOf(exit) !== `result ${run}`) wrong.push(`the receipt ended ${endOf(exit)}, not with its run's result (result ${run})`)
  yield* Scope.close(scope, Exit.void)
  return wrong
})

const wrong = await Effect.runPromise(body as unknown as Effect.Effect<Array<string>>).catch((e: unknown) => [`the case failed: ${String(e)}`])
const name = "RC1 a function run whose count of runs is refused sends nothing, and ends unanswered; the next runner runs it again, and its receipt hears that one run (ticket 170, record before send)"
if (wrong.length === 0) console.log(`ok - ${name}`)
else console.log(`not ok - ${name}\n  ${wrong.join("\n  ")}`)
process.exit(wrong.length === 0 ? 0 : 1)
