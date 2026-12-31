/**
 * Ticket 425 on memory: a function run asked to stop keeps what it holds (its port, its key's mark) until it has ended,
 * its uninterruptible part included; an end that does not come within the provider's mid-call bound
 * (`ShemProvider.MidCallBound`) is reported at each bound, by name, never waited on in silence; and a caller that needs
 * what it holds ends `Unavailable` (`RunUnended`, `ran: false`) within one bound.
 *
 * - T425-1 an actor's call of a function, cut by its caller's interruption while the run is in an uninterruptible part
 *   on a latch: reported at each bound ("its port stays held") while the part runs, the port held; released, the run
 *   ends, the port is let go, and the reports stop.
 * - T425-2 a call one per key (a key its caller gave, decision 815) whose only caller left while its run is in such a
 *   part: the key stays held, so a next call of the key does not run beside it; that call ends `RunUnended`, naming
 *   the run, answered one bound after the run was asked to stop (the provider's hook `unendedAnswered`: not sooner,
 *   and due no later); a call after that ends so at once; once the part ends, a call runs, as the key's second run.
 * - T425-3 the provider's scope closing while a run is in such a part: the close waits for the run's end, reported at
 *   each bound ("the provider's stop stays held"), and is over once it has ended.
 *
 * The bound is 200 ms here. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero. Mutants
 * (`node test/ticket425-mutants.mjs`): the key freed at once (T425-2), the stop not waiting (T425-3), no report
 * (T425-1 and T425-3).
 */
import assert from "node:assert/strict"
import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import { Actor, Call, Fn, Idempotency, Method, ShemProvider } from "../src/shem/index.js"
import { SYSTEM } from "../src/shem/internal/launch.js"
import { guardUnfinished } from "./unfinished.js"

guardUnfinished("ticket425")
process.on("exit", () => { if (waiting !== "") console.log(`not ok - ticket425: left waiting until ${waiting}`) })
let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, Scope.Scope>) => Effect.gen(function* () {
  // (the latch released whatever happens, so a check that fails leaves no run in its part, and no close waiting on it)
  const exit = yield* Effect.exit(Effect.scoped(Effect.ensuring(Effect.suspend(() => body), Effect.suspend(() => state.latch === undefined ? Effect.void : Deferred.succeed(state.latch, undefined)))))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`) }
})
const BOUND = 200
/** Polls `cond` every 5 ms until it holds. No bound of its own: a wait that never ends is a hang, which the runner's
 *  deadline for this suite catches, and `guardUnfinished` names; `what` says which. */
let waiting = ""
const until = (what: string, cond: () => boolean) => Effect.gen(function* () {
  waiting = what
  while (!cond()) yield* Effect.sleep("5 millis")
  waiting = ""
})
/** Two reports are due by the second bound; by the third, at least two must be in (one may run late, none may be
 *  missing): a report that never comes fails here, by name, rather than leaving the check to the runner's deadline. */
const twoReports = (count: () => number) => Effect.gen(function* () {
  const by = Date.now() + 3 * BOUND
  while (count() < 2 && Date.now() < by) yield* Effect.sleep("5 millis")
  assert.ok(count() >= 2, `the run asked to stop was not reported at each mid-call bound: ${count()} report(s) by ${3 * BOUND} ms`)
})

// a function whose run, once begun, is uninterruptible until `latch` is released; its runs counted
const F = Fn.define("f425", { argument: { x: Schema.Number }, result: Schema.String })
const state = { runs: 0, finished: 0, latch: undefined as Deferred.Deferred<void> | undefined }
const f = Fn.implement(F)(({ x }) => Effect.uninterruptible(Effect.gen(function* () {
  const run = ++state.runs
  yield* Deferred.await(state.latch!)
  state.finished++
  return `v:${x}:${run}`
})))
const A = Actor.define("a425", { methods: { go: { argument: { x: Schema.Number }, result: Schema.String } } })
const a = Actor.implement(A)({
  methods: {
    go: Method.implement(A.methods.go)({
      calls: { f: Call.one(F) },
      on: {
        start: ({ argument, request }) => [request.f(argument)],
        response: { f: ({ response, succeed }) => [succeed(response._tag === "Success" ? response.value : "ended")] }
      }
    })
  }
})
/** The provider, its warnings kept in `warnings`, its mid-call bound `BOUND`, built in `scope`. */
const build = (warnings: Array<string>, scope: Scope.Scope) => Layer.buildWithScope(Layer.mergeAll(ShemProvider.host(a).pipe(Layer.provide(f)), f).pipe(
  Layer.provideMerge(ShemProvider.memory),
  Layer.provide(Layer.succeed(ShemProvider.MidCallBound, `${BOUND} millis`)),
  Layer.provide(Logger.layer([Logger.make((o) => { if (o.logLevel === "Warn") warnings.push(String(Array.isArray(o.message) ? o.message.join(" ") : o.message)) })]))
) as unknown as Layer.Layer<never>, scope)
const fresh = () => Effect.gen(function* () {
  state.runs = 0; state.finished = 0; state.latch = yield* Deferred.make<void>()
})
type Maps = Record<string, Map<unknown, unknown>>
const mapsOf = (ctx: Context.Context<never>) => (Context.get(ctx as never, ShemProvider.ShemProvider as never) as unknown as Record<symbol, Maps>)[SYSTEM]!
const WORDS = (held: string) => new RegExp(`^shem: function f425's call \\S+, asked to stop \\d+ s ago, has not ended \\(still running, or its end lost\\): ${held} stays held$`)
const reports = (warnings: Array<string>, held: string) => warnings.filter((w) => WORDS(held).test(w)).length

const t1 = check("T425-1 an actor's function call cut while its run is in an uninterruptible part is reported at each mid-call bound, its port held, until it ends", Effect.gen(function* () {
  yield* fresh()
  const warnings: Array<string> = []
  const scope = yield* Scope.make()
  const ctx = yield* build(warnings, scope)
  const ports = mapsOf(ctx)["functionPorts"]!
  const go = yield* Effect.forkChild(Effect.provide(Actor.client(A)().go({ x: 1 }) as unknown as Effect.Effect<unknown, unknown, never>, ctx))
  yield* until("the run began", () => state.runs === 1)
  yield* Fiber.interrupt(go)
  yield* twoReports(() => reports(warnings, "its port"))
  assert.equal(ports.size, 1, "the run still in its part is held")
  assert.equal(state.finished, 0, "the run is still in its part")
  yield* Deferred.succeed(state.latch!, undefined)
  yield* until("the port let go once the run ended", () => ports.size === 0)
  const after = reports(warnings, "its port")
  yield* Effect.sleep(`${3 * BOUND} millis`)
  assert.equal(reports(warnings, "its port"), after, "the reports stopped once the run ended")
  yield* Scope.close(scope, Exit.void)
}))

const callKeyed = (ctx: Context.Context<never>, x: number) => Effect.provide(Idempotency.withIdempotencyKey(Fn.client(F)({ x }) as unknown as Effect.Effect<string, unknown, never>, "k425"), ctx)
const t2 = check("T425-2 a call one per key whose only caller left keeps its key until its run has ended: a next call does not run beside it, ends RunUnended within one bound, and a later one runs after the end", Effect.gen(function* () {
  yield* fresh()
  const warnings: Array<string> = []
  const scope = yield* Scope.make()
  const ctx = yield* build(warnings, scope)
  const first = yield* Effect.forkChild(callKeyed(ctx, 1))
  yield* until("the key's first run began", () => state.runs === 1)
  const answered: Array<{ readonly left: number; readonly came: number; readonly due: number; readonly at: number }> = []
  ;(mapsOf(ctx) as unknown as { unendedAnswered: (left: number, came: number, due: number, at: number) => void }).unendedAnswered = (left, came, due, at) => { answered.push({ left, came, due, at }) }
  yield* Fiber.interrupt(first)
  // (half a bound later, so a bound counted from the call, not from the run's being asked to stop, is due past it)
  yield* Effect.sleep(`${BOUND / 2} millis`)
  const next = yield* Effect.forkChild(Effect.exit(callKeyed(ctx, 1)))
  yield* until("the next call ended, or a second run began", () => next.pollUnsafe() !== undefined || state.runs > 1)
  assert.equal(state.runs, 1, "no second run began beside the first, still in its part (the key was freed at once)")
  const second = yield* Fiber.join(next)
  assert.ok(Exit.isFailure(second), `the next call ended ${String(second)}`)
  const u = Exit.isFailure(second) ? second.cause.reasons.map((r) => Cause.isDieReason(r) ? r.defect : undefined).find((d) => d instanceof ShemProvider.Unavailable) as { readonly _tag?: string; readonly reason?: { readonly _tag: string; readonly detail?: string }; readonly ran?: boolean } : undefined
  assert.equal(u?._tag, "Unavailable", `the next call ended ${String(second)}`)
  assert.equal(u?.reason?._tag, "RunUnended")
  assert.equal(u?.ran, false)
  assert.match(u?.reason?.detail ?? "", WORDS("its key"))
  // (the law, judged where the run is held, on its clock: answered no sooner than a bound after the run was asked to
  // stop (0.9 of it, for the clock's grain), and due no later than one bound after it; how late a timer fires past
  // its due time, and how long the answer takes to reach the caller, are the machine's, ticket 425)
  assert.equal(answered.length, 1, `the provider answered one RunUnended (${answered.length})`)
  const a = answered[0]!
  assert.ok(a.at - a.left >= 0.9 * BOUND, `answered a bound after the run was asked to stop, not sooner (${a.at - a.left} ms)`)
  assert.ok(a.due - a.left <= BOUND, `due within one bound of the run's being asked to stop, not counted from the call (${a.due - a.left} ms)`)
  // (a call that comes once the run has gone a bound unended is answered so at once: nothing is left to wait for)
  const third = yield* Effect.exit(callKeyed(ctx, 1))
  assert.equal(state.runs, 1, "the later call did not run beside the first")
  assert.equal(answered.length, 2, `the provider answered the later call RunUnended too (${answered.length})`)
  const b = answered[1]!
  assert.ok(Exit.isFailure(third), `the later call ended ${String(third)}`)
  assert.ok(b.came >= b.left + BOUND && b.due <= b.came, `the later call, come past the bound, was due at once, not a bound after it came (came ${b.came - b.left} ms after the run was asked to stop, due ${b.due - b.came} ms after it came)`)
  yield* Deferred.succeed(state.latch!, undefined)
  yield* until("the first run ended, its key let go", () => state.finished === 1 && mapsOf(ctx)["fnRuns"]!.size === 0)
  assert.equal(yield* callKeyed(ctx, 1), "v:1:2", "once the first ended, a call of the key ran as its second run")
  yield* Scope.close(scope, Exit.void)
}))

const t3 = check("T425-3 the provider's scope closing while a run is in an uninterruptible part waits for its end, reporting it at each bound", Effect.gen(function* () {
  yield* fresh()
  const warnings: Array<string> = []
  const scope = yield* Scope.make()
  const ctx = yield* build(warnings, scope)
  yield* Effect.forkChild(callKeyed(ctx, 3))
  yield* until("the run began", () => state.runs === 1)
  const closing = yield* Effect.forkChild(Scope.close(scope, Exit.void))
  yield* twoReports(() => reports(warnings, "the provider's stop"))
  assert.equal(closing.pollUnsafe(), undefined, "the close returned while the run was still in its part")
  yield* Deferred.succeed(state.latch!, undefined)
  yield* Fiber.join(closing)
  assert.equal(state.finished, 1, "the run ended before the close was over")
}))

await Effect.runPromise(Effect.andThen(Effect.andThen(t1, t2), t3) as Effect.Effect<void>)
process.exit(failed ? 1 : 0)
