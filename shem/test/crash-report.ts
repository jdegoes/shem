/**
 * Ticket 173 on memory: a function's crash, in a call an actor made (run by the provider's executor, `executeCall`,
 * over the wire), is reported once, in `defectReport`'s wording, `<function>: a defect; its call ends interrupted:
 * <defect>`, as the same crash called in its caller's process is (`asOverTheWire`) and as an actor handler's is
 * (decision 391). Before, `executeCall` reported the Cause's bare text, the function unnamed. The caller hears the
 * call interrupted. Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero. Its mutant batch is
 * test/crash-report-mutants.mjs.
 */
import assert from "node:assert/strict"
import { Cause, Effect, Exit, Layer, Schema } from "effect"
import { Actor, Call, Fn, Method, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

const Crash = Fn.define("crashrep173", { argument: { n: Schema.Number }, result: Schema.String })
const crash = Fn.implement(Crash)(() => Effect.die(new Error("crash on purpose 173")))
const Caller = Actor.define("crashcaller173", { make: { n: Schema.Number }, methods: { go: { result: Schema.String } } })
const caller = Actor.implement(Caller)({
  methods: {
    go: Method.implement(Caller.methods.go)({
      calls: { f: Call.one(Crash) },
      on: {
        start: ({ request }) => [request.f({ n: 1 })],
        response: { f: ({ response, succeed }) => [succeed(Exit.isFailure(response) && Cause.hasInterruptsOnly(response.cause) ? "interrupted" : JSON.stringify(response).slice(0, 300))] }
      }
    })
  }
})

/** The lines logged that tell of the crash (its defect's own words, however it is worded around them). */
export const crashLines = (logged: ReadonlyArray<string>) => logged.filter((l) => l.includes("crash on purpose 173"))
/** What is wrong with the crash's report among the lines logged: none when it is said once, in the one wording. */
export const judged = (logged: ReadonlyArray<string>) => {
  const lines = crashLines(logged)
  const said = "crashrep173: a defect; its call ends interrupted: Error: crash on purpose 173"
  if (lines.length !== 1) return `the crash was reported ${lines.length} times, not once: ${JSON.stringify(lines).slice(0, 600)}`
  if (!lines[0]!.includes(said)) return `the crash was reported in other words than defectReport's (bare): ${JSON.stringify(lines[0]).slice(0, 400)}`
  return undefined
}

const cr1 = check("CR-1 memory: a function's crash in a call an actor made is reported once, as defectReport says it, and the actor hears the call interrupted", Effect.gen(function* () {
  // (memory's defects are logged; captured here, and restored by Effect.ensuring, not a `finally`, which a failed or
  // interrupted `yield*` skips)
  const logged: Array<string> = []
  const orig = { error: console.error, log: console.log }
  const heard = yield* (Effect.gen(function* () {
    console.error = console.log = (...x: Array<unknown>) => { logged.push(x.map(String).join(" ")) }
    const c = yield* Actor.create(Caller)({ n: 1 })
    const end = yield* c.go()
    // (reported before the call's end was answered, so before the actor heard it; its log line forked then: waited
    // for, not for a fixed time)
    while (crashLines(logged).length === 0) yield* Effect.sleep("5 millis")
    return end
  }).pipe(Effect.provide(ShemProvider.host(caller).pipe(Layer.provide(crash), Layer.provideMerge(ShemProvider.memory))))
    .pipe(Effect.ensuring(Effect.sync(() => { Object.assign(console, orig) }))))
  assert.equal(heard, "interrupted", "the actor heard the crashed call end otherwise than interrupted")
  const wrong = judged(logged)
  if (wrong !== undefined) throw new Error(wrong)
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* cr1
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
