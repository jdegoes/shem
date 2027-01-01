/**
 * Ticket 425 on Effect Cluster: a function run asked to stop keeps what it holds (its key in its function's table, its
 * call in its `ShemFn` entity) until it has ended, its uninterruptible part included; an end that does not come within
 * the mid-call bound (`RunnerOptions.midCallBound`, 1 s here) is reported at each bound, by name, never waited on in
 * silence; and a caller that needs what it holds ends `Unavailable` (`RunUnended`, `ran: false`) within one bound.
 *
 * - T425-C1 a call one per key (a key its caller gave) whose only caller left while its run is in an uninterruptible
 *   part on a latch: its key stays held ("its key stays held", reported at each bound), so a next call of the key does
 *   not run beside it: it ends `RunUnended`, naming the run, answered by the run's entity one bound after it was left
 *   (the hook `fnUnended`: not sooner, and due no later, counted from its leaving, not from the next call's Attach);
 *   once the part ends, a call of the key runs, the key's second run.
 * - T425-C2 the provider's scope closing while a run is in such a part: the close waits for the run's end, reported at
 *   each bound ("the provider's stop stays held"), and is over once it has ended.
 *
 * A poll for news is answered within 200 ms here (`testing.pollWait`), under the bound, as the default bound is over
 * the default poll wait. `SHEM_T425_ONLY=<prefix>` runs only the checks whose names start with it (the mutants'
 * targets). Its waits on the cluster (`until`) fail a check at `WAIT`, derived as function-table.ts's: a handful of SQLite
 * commits, each under 1 s on a loaded file, five times over. Prints `ok - <name>` or `not ok - <name>`; any failure
 * exits non-zero. Mutants (`node test/ticket425-mutants.mjs`): the key told at once (C1), the attach unbounded (C1),
 * no report (C2).
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import { Fn, Idempotency, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { portBlock } from "./ports.js"
import { tempDir } from "./temp.js"

const WAIT = 30_000
const BOUND = 1000
let failed = false
const state = { runs: 0, finished: 0, latch: undefined as Deferred.Deferred<void> | undefined }
const only = process.env.SHEM_T425_ONLY ?? ""
// (Cluster's test hook: each RunUnended the run's entity answers, with its times, ticket 425)
const hooks = { unended: [] as Array<{ readonly left: number; readonly due: number; readonly at: number; readonly asked: number }> }
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = { fnUnended: (_entity: string, left: number, due: number, at: number, asked: number) => { hooks.unended.push({ left, due, at, asked }) } }
const check = (name: string, body: Effect.Effect<void, unknown, Scope.Scope>) => Effect.gen(function* () {
  if (!name.startsWith(only)) return
  state.runs = 0
  state.finished = 0
  state.latch = Deferred.makeUnsafe<void>()
  warnings.length = 0
  // (the latch released whatever happens, so a check that fails leaves no run in its part, and no close waiting on it)
  const exit = yield* Effect.exit(Effect.scoped(Effect.ensuring(Effect.timeout(body, "120 seconds"), Effect.suspend(() => Deferred.succeed(state.latch!, undefined)))))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${Cause.pretty(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const until = (ok: () => boolean, what: string) => Effect.gen(function* () {
  const t = performance.now()
  while (!ok()) {
    if (performance.now() - t > WAIT) return yield* Effect.die(new Error(`${what}: not within ${WAIT} ms`))
    yield* Effect.sleep(5)
  }
})
/** Two reports are due by the second bound after `from`; by the fourth, at least two must be in (one may run late
 *  on a loaded runner, none may be missing). */
const twoReports = (count: () => number, from: number) => Effect.gen(function* () {
  while (count() < 2 && Date.now() < from + 4 * BOUND) yield* Effect.sleep(5)
  assert.ok(count() >= 2, `the run asked to stop was not reported at each mid-call bound: ${count()} report(s) by ${4 * BOUND} ms`)
})

// a function whose run, once begun, is uninterruptible until the latch is released; its runs counted
const F = Fn.define("f425c", { argument: { x: Schema.Number }, result: Schema.String })
const f = Fn.implement(F)(({ x }) => Effect.uninterruptible(Effect.gen(function* () {
  const run = ++state.runs
  yield* Deferred.await(state.latch!)
  state.finished++
  return `v:${x}:${run}`
})))

const warnings: Array<string> = []
const logger = Logger.layer([Logger.make((o) => { if (o.logLevel === "Warn") warnings.push(String(Array.isArray(o.message) ? o.message.join(" ") : o.message)) })])
const WORDS = (held: string) => new RegExp(`^shem: function f425c's call \\S+, asked to stop \\d+ s ago, has not ended \\(still running, or its end lost\\): ${held} stays held$`)
const reports = (held: string) => warnings.filter((w) => WORDS(held).test(w)).length

const port = await portBlock(12)
let nextPort = port
const fresh = () => join(tempDir(join(tmpdir(), "shem-cluster-ticket425-")), "shem.db")
/** A runner and the provider over it, each in a scope of its own (so the runner can close with the provider open). */
const start = Effect.gen(function* () {
  const sqlite = fresh()
  const runnerScope = yield* Scope.make()
  const providerScope = yield* Scope.make()
  yield* Effect.addFinalizer(() => Effect.andThen(Scope.close(providerScope, Exit.void), Scope.close(runnerScope, Exit.void)))
  const runner = yield* Layer.buildWithScope((ShemCluster.runner({ sqlite, runner: { port: nextPort++ }, midCallBound: `${BOUND} millis` }) as Layer.Layer<any, unknown>).pipe(Layer.provide(logger)), runnerScope)
  const ctx = yield* Layer.buildWithScope((f as Layer.Layer<any, never, any>).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(Layer.succeedContext(runner as Context.Context<any>)), Layer.provide(logger)), providerScope)
  // (a poll for news is answered within 200 ms, not 10 s (`POLL_WAIT`), so a caller's own mid-call bound, 1 s here,
  // counts only polls no runner answers, as at the default bound, which is POLL_WAIT and more)
  const testing = (Context.get(ctx as Context.Context<any>, ShemProvider.ShemProvider as any) as unknown as Record<symbol, { testing: { pollWait: number } }>)[Symbol.for("shem/internal/system")]!.testing
  testing.pollWait = 200
  return { ctx, runnerScope, providerScope }
})
const on = <A>(ctx: unknown, e: Effect.Effect<A, unknown, any>) => Effect.provide(e, ctx as never) as Effect.Effect<A, unknown>
const callKeyed = (ctx: unknown, x: number, key: string) => Effect.exit(on(ctx, Idempotency.withIdempotencyKey(Fn.client(F)({ x }) as unknown as Effect.Effect<string, unknown>, key) as Effect.Effect<string, unknown>))
const unavailableOf = (exit: Exit.Exit<unknown, unknown>): ShemProvider.Unavailable | undefined => {
  if (Exit.isSuccess(exit)) return undefined
  const d = exit.cause.reasons.find((r) => Cause.isDieReason(r))
  return d !== undefined && Cause.isDieReason(d) && d.defect instanceof ShemProvider.Unavailable ? d.defect : undefined
}

const c1 = Effect.gen(function* () {
  const { ctx } = yield* start
  const first = yield* Effect.forkChild(callKeyed(ctx, 1, "k425"))
  yield* until(() => state.runs === 1, "the run")
  yield* Fiber.interrupt(first)
  const left = Date.now()
  hooks.unended.length = 0
  const next = yield* Effect.forkChild(callKeyed(ctx, 1, "k425"))
  yield* until(() => next.pollUnsafe() !== undefined || state.runs > 1, "the next call ended RunUnended, or a second run began")
  assert.equal(state.runs, 1, "no second run began beside the first, still in its part (the key was freed at once)")
  const second = yield* Fiber.join(next)
  const u = unavailableOf(second)
  assert.ok(u !== undefined, `the next call ended Unavailable (${Exit.isSuccess(second) ? `v:${second.value}` : Cause.pretty(second.cause).slice(0, 300)})`)
  assert.equal(u.reason._tag, "RunUnended", `the next call ended RunUnended: its reason (${u.reason._tag})`)
  assert.equal(u.ran, false, "it did not run")
  assert.match((u.reason as { readonly detail: string }).detail, WORDS("its key"), "its detail is the report's words")
  // (the law, judged where the run is held, on its clock: answered no sooner than a bound after the run was asked to
  // stop (0.9 of it, for the clock's grain), and due no later than one bound after it, or at once when the Attach
  // itself came past that bound (`asked`): a commit or a poll stretched by load delays the Attach, not the law, which
  // a due counted from the Attach breaks either way (ticket 457: judged by the bound alone, a late Attach failed it,
  // 1584 to 4617 ms). How late a timer fires past its due time, and how long the answer takes to reach the caller, are
  // the machine's, ticket 425)
  assert.equal(hooks.unended.length, 1, `the run's entity answered one RunUnended (${hooks.unended.length})`)
  const a = hooks.unended[0]!
  assert.ok(a.at - a.left >= 0.9 * BOUND, `answered a bound after the run was left, not sooner (${a.at - a.left} ms)`)
  assert.ok(a.due - a.left <= BOUND || a.due === a.asked, `due within one bound of the run's being left, or at once when asked past it, not counted from the next call's Attach (due ${a.due - a.left} ms after it, asked ${a.asked - a.left} ms after it)`)
  yield* twoReports(() => reports("its key"), left)
  yield* Deferred.succeed(state.latch!, undefined)
  yield* until(() => state.finished === 1, "the part's end")
  const after = yield* callKeyed(ctx, 1, "k425")
  assert.ok(Exit.isSuccess(after) && after.value === "v:1:2", `a call of the key after the end runs, the key's second run (${Exit.isSuccess(after) ? after.value : Cause.pretty(after.cause).slice(0, 300)})`)
})

const c3 = Effect.gen(function* () {
  const { ctx, providerScope } = yield* start
  yield* Effect.forkChild(callKeyed(ctx, 3, "k425c3"))
  yield* until(() => state.runs === 1, "the run")
  const t0 = Date.now()
  const closing = yield* Effect.forkChild(Scope.close(providerScope, Exit.void))
  // (what is judged is taken first, and the latch released and the close awaited before any assertion: a check that
  // failed with the close still waiting on the run left it to the scope's end, which then waited on it for ever)
  const reported = yield* Effect.exit(twoReports(() => reports("the provider's stop"), t0))
  const early = closing.pollUnsafe() !== undefined
  yield* Deferred.succeed(state.latch!, undefined)
  yield* until(() => closing.pollUnsafe() !== undefined, "the provider's close, once the part ended")
  assert.ok(!early, "the provider's close returned while its run was still in its part")
  if (Exit.isFailure(reported)) return yield* Effect.failCause(reported.cause)
  assert.equal(state.finished, 1, "the part ran to its end")
})

await Effect.runPromise(Effect.gen(function* () {
  yield* check("T425-C1 a call one per key whose only caller left keeps its key until its run has ended; a next call ends RunUnended after a bound, and one after the end runs", c1)
  yield* check("T425-C2 the provider closing while a run is in an uninterruptible part waits for its end, reporting it at each bound", c3)
}))
process.exit(failed ? 1 : 0)
