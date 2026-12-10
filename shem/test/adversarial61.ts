/**
 * Adversarial regressions, pass 61: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, Http, ShemProvider, TestRuntime, Timer, Call, Method } from "../src/shem/index.js"
import * as Cli from "../src/shem/Cli.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV61-1
// Decision 242: "a union of void and undefined takes nothing at runtime too, as its type says". The fix went into
// internal/tools.ts only (`nothingAst`/`takesNothing`); Http.ts keeps its own `takesNothing`
// (`m.schemas.argument.ast._tag === "Void" || ... === "Undefined"`, Http.ts:37), which reads the union as an
// argument, so a request with no body (what `Http.handler` documents for "a method without one", and what
// `shem run` sends when no argument is given) is decoded as `undefined` through the union's JSON codec, which
// refuses it (`toCodecJson` reads both members as `null`): 400 "the argument does not match", and `shem run` exits
// 2, a usage mistake. A method typed `void | undefined` is called with no argument by every client form; a
// `Schema.Void` argument is accepted without a body. (The Cloudflare Worker, shem-cloudflare.ts:294, and the Golem
// router, shem-golem.ts:467, keep the same copy.)
const VU = Schema.Union([Schema.Void, Schema.Undefined])
const Bell = Actor.define("adv61bell", { methods: { ring: { argument: VU, result: Schema.String }, ding: { result: Schema.String } } })
const bell = Actor.implement(Bell)({ methods: { ring: ({ succeed }) => [succeed("rang")], ding: ({ succeed }) => [succeed("dinged")] } })
const Tick = Fn.define("adv61tick", { argument: VU, result: Schema.String })
const tick = Fn.implement(Tick)(() => Effect.succeed("ticked"))
const adv1 = check("ADV61-1 Http.handler and shem run: a method whose argument is void | undefined takes no body, as a void one does", Effect.gen(function* () {
  const env = Layer.mergeAll(ShemProvider.host(bell), tick).pipe(Layer.provideMerge(ShemProvider.memory))
  const results = yield* (Effect.gen(function* () {
    const handle = yield* Http.handler(Bell, Tick)
    const post = (path: string) => Effect.promise(async () => { const r = await handle(new Request(`http://x${path}`, { method: "POST" })); return `${r.status} ${await r.text()}` })
    return { ding: yield* post("/adv61bell/arg%3A/ding"), ring: yield* post("/adv61bell/arg%3A/ring"), tick: yield* post("/fn/adv61tick") }
  }).pipe(Effect.provide(env)) as Effect.Effect<{ ding: string; ring: string; tick: string }>)
  const lines: Array<string> = []
  const code = yield* Effect.promise(() => Cli.run(Cli.app([Bell], ShemProvider.host(bell).pipe(Layer.provideMerge(ShemProvider.memory))), "adv61bell", "arg:", "ring", undefined, (l: string) => { lines.push(l) }))
  assert.deepEqual({ ...results, cli: `${code} ${lines.join("|")}` },
    { ding: `200 "dinged"`, ring: `200 "rang"`, tick: `200 "ticked"`, cli: `0 "rang"` })
}) as never)

// ---------------------------------------------------------------- ADV61-2
// Decision 207 (pass 25): TestRuntime's sleeps are "clamped and capped as the host's (past 2189, never)". The host
// caps the due time against the wall clock (host.ts `begin`: `at = processNow + millis`, `processNow` from
// `transport.now()`, Date.now(), and `if (!(at < LAST_TIMER)) return`: never scheduled), but TestRuntime's clock
// starts at 0, the epoch (runtime.ts `now = 0`), and caps `this.now + millis` against the same absolute date
// (runtime.ts:461-462). So a sleep ending after 2189 counted from today, but before 2189 counted from 1970 (any
// sleep between about 163 and 219 years), is scheduled and fires on TestRuntime, while every provider never
// schedules it: a test passes that the program fails in production.
const Nap = Actor.define("adv61nap", { methods: { go: { argument: Schema.Number, result: Schema.String } } })
const nap = Actor.implement(Nap)({
  methods: {
    go: Method.implement(Nap.methods.go)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ argument: state, request }) => [request.t({ millis: state })], response: { t: ({ succeed }) => [succeed("fired")] } }
    })
  }
})
const adv2 = check("ADV61-2 TestRuntime: a sleep ending past 2189 from now is never scheduled, as the host never schedules it", Effect.gen(function* () {
  const millis = 180 * 365.25 * 24 * 3600 * 1000   // 180 years: past 2189 from today, not from 1970
  // the host's verdict, as every provider's: the due time from now is past its last timer, so it never ends
  const hostNeverSchedules = !(Date.now() + millis < Date.UTC(2189, 0, 1))
  // memory: the sleep is not scheduled (no timer is stored), so the call is still waiting a moment later
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Nap)()
    return yield* Effect.match(Effect.timeout(c.go(millis), "300 millis"), { onSuccess: (v) => v, onFailure: () => "waiting" })
  }).pipe(Effect.provide(ShemProvider.host(nap).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(nap)
  rt.invoke(Actor.idFor(Nap)(), Nap.methods.go, millis); rt.run()
  const scheduled = rt.timers.size
  rt.advance(millis)
  assert.deepEqual({ hostNeverSchedules, memory: onMemory, scheduled, inbox: rt.inbox.length },
    { hostNeverSchedules: true, memory: "waiting", scheduled: 0, inbox: 0 })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
