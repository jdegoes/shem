/**
 * Adversarial regressions, pass 57: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer } from "effect"
import { Actor, ShemProvider, TestRuntime, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV57-1
// A crash while processing an input interrupts, on TestRuntime, the requests the processing still waits to open, though they were never
// sent. TestRuntime's `crashed` (runtime.ts) ends every open route under the removed invocation
// (`this.endFrom(me, { id }, Interrupt, false)`) BEFORE its Remove turn purges the queued openings, and a queued
// opening's route is open from the moment it was requested. A provider's host purges those openings first
// (host.ts `crashed` -> `turnOnce(Remove, opened)` deletes their `outgoing`), so it tells their callees nothing.
// Here the invocation opens [c, b]: c's opening turn (its request node's start) throws, and b, a call to an actor for an
// argument that is not running (TestRuntime starts it only at b's opening), gets an `Ended` delivered to an actor that
// does not exist: `process` reads `this.running.get(key)!` as undefined and reports two spurious crashes
// ("p57b/arg: <method>: a defect; its call ends interrupted: TypeError ..."). Memory reports only the real crash.
const W = Actor.define("p57w", { methods: { wait: {} } })
const w = Actor.implement(W)({ methods: { wait: Method.implement(W.methods.wait)({} as never) } } as never)
const B = Actor.define("p57b", { methods: { ping: {} } })
const b = Actor.implement(B)({ methods: { ping: ({ succeed }: any) => [succeed()] } } as never)
const A = Actor.define("p57a", { methods: { go: {} } })
const crashy = Call.handled(W.methods.wait, { on: { start: () => { throw new Error("boom") } } } as never)
const a = Actor.implement(A)({
  methods: {
    go: Method.implement(A.methods.go)({
      calls: { c: Call.one(crashy as never), b: Call.one(B.methods.ping) },
      on: { start: ({ request }: any) => [request.c(undefined, Actor.idFor(W)()), request.b(undefined, Actor.idFor(B)())] }
    } as never)
  }
} as never)
const adv1 = check("ADV57-1 TestRuntime: a crash interrupts no request still waiting to open (never sent), as a provider's host, so it reports no crash of an actor that never started", Effect.gen(function* () {
  const rt = new TestRuntime().register(a as never).register(b as never).register(w as never)
  rt.invoke(Actor.idFor(A)() as never, A.methods.go as never, undefined as never)
  rt.run()
  // memory: the same processing; its defects are logged (captured here)
  const logged: Array<string> = []
  const orig = { error: console.error, log: console.log }
  console.error = console.log = (...x: Array<unknown>) => { logged.push(x.map(String).join(" ")) }
  // (restored by Effect.ensuring, not a `finally`: a failed or interrupted `yield*` skips a generator's `finally`)
  yield* (Effect.gen(function* () {
    yield* Effect.exit(Actor.client(A)().go() as Effect.Effect<unknown, unknown, any>)
    yield* Effect.sleep("100 millis")
  }).pipe(Effect.provide(ShemProvider.host(a as never, b as never, w as never).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<void>)
    .pipe(Effect.ensuring(Effect.sync(() => { Object.assign(console, orig) })))
  const crashes = (ds: ReadonlyArray<string>) => ds.filter((d) => d.includes("a defect; its call ends interrupted")).map((d) => d.slice(d.indexOf("p57")).split("/")[0])
  assert.deepEqual({ testRuntime: crashes(rt.defects) }, { testRuntime: crashes(logged) })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
