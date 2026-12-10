/**
 * Adversarial regressions, pass 43: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, TestRuntime, Call, Method } from "../src/shem/index.js"
import * as Core from "../src/shem/core.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "8 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV43-1
// A creation (`Call.one(Actor.create(D))`) is a core request: a provider's host completes it only when the
// request opens, and only if the requesting node still holds it (host.ts `begin`: "the requesting node was
// removed meanwhile"; `process` sends a core request after its opening turn). TestRuntime begins every request
// at the end of the turn that made it (runtime.ts `process`, `later`), so it creates the actor (whose start
// runs) even when the opening turn crashes, or the requester is gone before the request opens.
const Ping = Fn.define("adv43.ping", { argument: { who: Schema.String } })
const Made = Actor.define("adv43made", { make: { n: Schema.Number }, methods: {} })
const made = Actor.implement(Made)({
  state: Schema.Number,
  calls: { ping: Call.one(Ping) },
  methods: {},
  on: { start: ({ argument, request }: any) => ({ state: argument.n, do: [request.ping({ who: "made" })] }) }
} as never)
const Maker = Actor.define("adv43maker", { methods: { go: {} } })
const maker = Actor.implement(Maker)({
  calls: { mk: Call.one(Call.handled(Actor.create(Made) as never, { on: { start: () => { throw new Error("boom") } } } as never)) },
  methods: { go: ({ request }: any) => [request.mk({ n: 1 })] }
} as never)

const adv1 = check("ADV43-1a TestRuntime: the opening turn of a creation crashes: no creation, on TestRuntime as on memory", Effect.gen(function* () {
  const pings: Array<string> = []
  const rt = new TestRuntime().register(made as never).register(maker as never).provide(Ping as never, ((a: { who: string }) => { pings.push(`rt:${a.who}`); return { ok: true, result: undefined } }) as never)
  yield* (rt.messageClient(Maker as never, Actor.idFor(Maker)() as never) as any)({ _tag: "go", argument: undefined })
  rt.run()
  const memPings: Array<string> = []
  const ping = Fn.implement(Ping)(({ who }) => Effect.sync(() => { memPings.push(`mem:${who}`) }))
  yield* (Effect.gen(function* () {
    const c = Actor.client(Maker)()
    yield* (c as any).go()
    yield* Effect.sleep("100 millis")
  }).pipe(Effect.provide(ShemProvider.host(made as never, maker as never).pipe(Layer.provide(ping), Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<void>)
  assert.deepEqual({ rt: pings, mem: memPings }, { rt: [], mem: [] })
}) as never)

// (no crash: an earlier request's opening turn ends the invocation that made the creation)
const Maker2 = Actor.define("adv43maker2", { methods: { go: {} } })
const maker2 = Actor.implement(Maker2)({
  methods: {
    go: Method.implement(Maker2.methods.go)({
      provides: ({ caller }: any) => ({ inv: caller }),
      calls: {
        a: Call.one(Call.handled(Ping as never, { uses: { inv: {} }, on: { start: ({ provided, interrupt }: any) => [interrupt(provided.inv)] } } as never)),
        mk: Call.one(Actor.create(Made))
      },
      on: { start: ({ request }: any) => [request.a({ who: "a" }), request.mk({ n: 2 })] }
    } as never)
  }
} as never)
const adv1b = check("ADV43-1b TestRuntime: a creation whose requester is gone before it opens: none, on TestRuntime as on memory", Effect.gen(function* () {
  const pings: Array<string> = []
  const rt = new TestRuntime().register(made as never).register(maker2 as never).provide(Ping as never, ((a: { who: string }) => { pings.push(`rt:${a.who}`); return { ok: true, result: undefined } }) as never)
  const rtExit = yield* Effect.exit((rt.messageClient(Maker2 as never, Actor.idFor(Maker2)() as never) as any)({ _tag: "go", argument: undefined }) as Effect.Effect<unknown, unknown>)
  rt.run()
  const memPings: Array<string> = []
  const ping = Fn.implement(Ping)(({ who }) => Effect.sync(() => { memPings.push(`mem:${who}`) }))
  const memExit = yield* (Effect.gen(function* () {
    const c = Actor.client(Maker2)()
    const e = yield* Effect.exit((c as any).go() as Effect.Effect<unknown, unknown>)
    yield* Effect.sleep("100 millis")
    return e
  }).pipe(Effect.provide(ShemProvider.host(made as never, maker2 as never).pipe(Layer.provide(ping), Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<Exit.Exit<unknown, unknown>>)
  assert.deepEqual({ rt: pings.filter((p) => p.endsWith("made")), mem: memPings.filter((p) => p.endsWith("made")), rtExit: rtExit._tag, memExit: memExit._tag }, { rt: [], mem: [], rtExit: "Failure", memExit: "Failure" })
}) as never)

// ---------------------------------------------------------------- ADV43-2
// A request for a place another request still waiting to open holds supersedes it: the older one is never
// sent (host.ts `turnOnce`, across the openings of one processing). TestRuntime supersedes only within one turn
// (runtime.ts `process`, `superseded`) and has already begun the older one, so its function runs.
const Maker3 = Actor.define("adv43maker3", { methods: { go: {} } })
const maker3 = Actor.implement(Maker3)({
  methods: {
    go: Method.implement(Maker3.methods.go)({
      calls: {
        b: Call.one(Call.handled(Ping as never, { emit: Schema.String, on: { start: ({ emit }: any) => [emit("again")] } } as never)),
        x: Call.one(Ping)
      },
      on: {
        start: ({ request }: any) => [request.b({ who: "b" }), request.x({ who: "x1" })],
        emitted: { b: ({ request }: any) => [request.x({ who: "x2" })] },
        // (the superseded x1, never sent, is heard interrupted, decision 385: wait for x2)
        response: { x: ({ response, succeed }: any) => Exit.isSuccess(response) ? [succeed()] : [] }
      }
    } as never)
  }
} as never)
const adv1c = check("ADV43-2 TestRuntime: a request superseded before it opens is never sent, on TestRuntime as on memory", Effect.gen(function* () {
  const pings: Array<string> = []
  const rt = new TestRuntime().register(maker3 as never).provide(Ping as never, ((a: { who: string }) => { pings.push(a.who); return { ok: true, result: undefined } }) as never)
  yield* Effect.exit((rt.messageClient(Maker3 as never, Actor.idFor(Maker3)() as never) as any)({ _tag: "go", argument: undefined }) as Effect.Effect<unknown, unknown>)
  rt.run()
  const memPings: Array<string> = []
  const ping = Fn.implement(Ping)(({ who }) => Effect.sync(() => { memPings.push(who) }))
  yield* (Effect.gen(function* () {
    const c = Actor.client(Maker3)()
    yield* Effect.exit((c as any).go() as Effect.Effect<unknown, unknown>)
    yield* Effect.sleep("100 millis")
  }).pipe(Effect.provide(ShemProvider.host(maker3 as never).pipe(Layer.provide(ping), Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<void>)
  assert.deepEqual({ rt: [...pings].sort(), mem: [...memPings].sort() }, { rt: ["b", "x2"], mem: ["b", "x2"] })
}) as never)

// ---------------------------------------------------------------- ADV43-3 (from the type pass, decision 225)
// A foundation node's `decide` answers undefined for "no decision", so a decision Schema admitting undefined
// would drop decisions (a void one never decides): refused when the node is built.
const Clear3 = Actor.define("clear433", { methods: { set: { argument: Schema.UndefinedOr(Schema.Number) } } })
const adv3 = check("ADV43-3 Core: a decision Schema admitting undefined (or void) is refused when the node is built", Effect.sync(() => {
  const refused = (f: () => unknown) => { try { f(); return false } catch { return true } }
  assert.deepEqual([
    refused(() => Core.callee(Clear3.methods.set, { decision: Schema.UndefinedOr(Schema.Number) as never, decide: () => undefined })),
    refused(() => Core.callee(Clear3.methods.set, { decision: Schema.Void as never, decide: () => undefined })),
    refused(() => Core.callee(Clear3.methods.set, { decision: Schema.Number, decide: () => 1 }))
  ], [true, true, false])
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv1b
  yield* adv1c
  yield* adv3
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
