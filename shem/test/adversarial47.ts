/**
 * Adversarial regressions, pass 47: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Child, Fn, ShemProvider, TestRuntime } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "8 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV47-1
// Pass 46 purges a request still waiting to open whose maker a later turn of the same processing removed (host.ts
// `turnOnce`, runtime.ts `process`), matching the removed path against the request's maker (`q.path`). A request
// MODE's maker is its parent, which stays: what a later `enter` of another mode removes is the mode's placeholder
// at [...path, slot, mode]. So the request is still sent at its opening (host.ts `process`, early; runtime.ts
// `open`, `there()` checks only the parent), then orphaned and interrupted: a function with a side effect runs.
// Entering the same mode again (a superseding request) or in the same turn (engine `lastEnter`) sends nothing.
const Ping = Fn.define("adv47.ping", { argument: { n: Schema.Number } })
const Kick = Fn.define("adv47.kick", {})
const Shift = Actor.define("adv47shift", { methods: { go: {} } })
const shift = Actor.implement(Shift)({
  children: {
    a: Child.one(Child.caller(Kick as never, { emit: Schema.Number, on: { start: ({ emit }: any) => [emit(2)] } } as never)),
    m: Child.modes({ r: Ping, y: Schema.Number } as never)
  },
  methods: { go: ({ call, enter }: any) => [call("a", undefined), enter("m", "r", { n: 1 })] },
  on: { yielded: { a: ({ enter, input }: any) => [enter("m", "y", input.value)] } }
} as never)
const adv1 = check("ADV47-1 a request mode replaced by another mode before it opens (a later turn of the same processing) is not sent (TestRuntime and memory)", Effect.gen(function* () {
  const pings: Array<number> = []
  const rt = new TestRuntime().register(shift as never)
    .provide(Ping as never, ((a: { n: number }) => { pings.push(a.n); return { ok: true, result: undefined } }) as never)
    .provide(Kick as never, (() => ({ ok: true, result: undefined })) as never)
  yield* Effect.exit((rt.messageClient(Shift as never, Actor.idFor(Shift)() as never) as any)({ _tag: "go", argument: undefined }) as Effect.Effect<unknown, unknown>)
  rt.run()
  const memPings: Array<number> = []
  const ping = Fn.implement(Ping)(({ n }) => Effect.sync(() => { memPings.push(n) }))
  const kick = Fn.implement(Kick)(() => Effect.never)
  yield* (Effect.gen(function* () {
    const c = Actor.client(Shift)()
    yield* Effect.exit((c as any).go() as Effect.Effect<unknown, unknown>)
    yield* Effect.sleep("100 millis")
  }).pipe(Effect.provide(ShemProvider.host(shift as never).pipe(Layer.provide(Layer.mergeAll(ping, kick)), Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<void>)
  assert.deepEqual({ rt: pings, mem: memPings }, { rt: [], mem: [] })
}) as never)

// ---------------------------------------------------------------- ADV47-2
// TestRuntime resolves a request's callee when the request is MADE (runtime.ts `process` -> `calleeOf` ->
// `ensure`), which starts a callee for an argument then and there, though since decision 225 the request itself is begun
// only at its opening, and since decision 228 not at all if its maker is removed before. On a provider's host a
// callee starts only when the request's wire reaches it, so a request never sent starts nothing. Here mode x's
// start calls actor B (an argument id); x is replaced before the request opens. On memory B never starts; on
// TestRuntime B starts, and its own start runs (it pings).
const Woken = Actor.define("adv47woken", { methods: { hello: {} } })
const woken = Actor.implement(Woken)({
  on: { start: ({ request }: any) => [request(Ping)({ n: 9 }).trigger()] },
  children: { p: Child.one(Ping) },
  methods: { hello: () => [] }
} as never)
const X = Child.mode({
  argument: Schema.Number, state: Schema.Number, init: (n: number) => n,
  children: { r: Child.one(Woken.methods.hello) },
  on: { start: ({ request }: any) => [request(Actor.idFor(Woken)()).hello()] }
} as never)
const Waker = Actor.define("adv47waker", { methods: { go: {} } })
const waker = Actor.implement(Waker)({
  children: {
    a: Child.one(Child.caller(Kick as never, { emit: Schema.Number, on: { start: ({ emit }: any) => [emit(2)] } } as never)),
    m: Child.modes({ x: X, y: Schema.Number } as never)
  },
  methods: { go: ({ call, enter }: any) => [call("a", undefined), enter("m", "x", 1)] },
  on: { yielded: { a: ({ enter, input }: any) => [enter("m", "y", input.value)] } }
} as never)
const adv2 = check("ADV47-2 TestRuntime: a request never sent (its maker removed before it opens) does not start its callee for an argument, as on memory", Effect.gen(function* () {
  const pings: Array<number> = []
  const rt = new TestRuntime().register(waker as never).register(woken as never)
    .provide(Ping as never, ((a: { n: number }) => { pings.push(a.n); return { ok: true, result: undefined } }) as never)
    .provide(Kick as never, (() => ({ ok: true, result: undefined })) as never)
  yield* Effect.exit((rt.messageClient(Waker as never, Actor.idFor(Waker)() as never) as any)({ _tag: "go", argument: undefined }) as Effect.Effect<unknown, unknown>)
  rt.run()
  const rtIds = rt.ids().map((i) => i.actor).sort()
  const memPings: Array<number> = []
  const ping = Fn.implement(Ping)(({ n }) => Effect.sync(() => { memPings.push(n) }))
  const kick = Fn.implement(Kick)(() => Effect.never)
  yield* (Effect.gen(function* () {
    const c = Actor.client(Waker)()
    yield* Effect.exit((c as any).go() as Effect.Effect<unknown, unknown>)
    yield* Effect.sleep("100 millis")
  }).pipe(Effect.provide(ShemProvider.host(waker as never, woken as never).pipe(Layer.provide(Layer.mergeAll(ping, kick)), Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<void>)
  assert.deepEqual({ rt: pings, rtIds, mem: memPings }, { rt: memPings, rtIds: ["adv47waker"], mem: memPings })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
