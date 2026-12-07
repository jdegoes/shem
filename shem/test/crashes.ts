/**
 * Crashes: a handler that throws, anywhere in an invocation's life, removes
 * the invocation and interrupts everything it started (spec §7), with no
 * handler run (theirs crashed). Each case was found by a cold read.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Child, Fn, ShemProvider, Timer } from "../src/shem/index.js"

const log: string[] = []
const Hang = Fn.define("hang", { argument: { tag: Schema.String } })
const hang = Fn.implement(Hang)(({ tag }) => Effect.andThen(Effect.sync(() => log.push(`started ${tag}`)), Effect.never).pipe(Effect.onInterrupt(() => Effect.sync(() => { log.push(`interrupted ${tag}`) })), Effect.ensuring(Effect.sync(() => log.push(`ended ${tag}`)))))

// parked actor method: counts open invocations
const Park = Actor.define("park", { methods: { wait: {}, open: { result: Schema.Number } } })
const park = Actor.implement(Park)({
  methods: {
    wait: Child.invocation(Park.methods.wait, {}),
    open: ({ serving, succeed }) => [succeed(Object.keys(serving.wait).length)]
  }
})

const A = Actor.define("a", {
  methods: {
    openedCrash: { result: Schema.Number },     // request's own start throws (Opened turn)
    openedCrashActor: { result: Schema.Number },
    doneThenStopCrash: { result: Schema.Number }, // done throws, then stopping throws
    doneCrash: { result: Schema.Number },        // done throws only (control)
    stopCrash: { result: Schema.Number },        // parked; stopping throws (cancel)
    succeedStopCrash: { result: Schema.Number }, // succeeds; stopping throws
    count: { result: Schema.Number }
  }
})
const a = Actor.implement(A)({
  methods: {
    openedCrash: Child.invocation(A.methods.openedCrash, {
      children: { h: Child.one(Child.request(Hang, { on: { start: () => { throw new Error("opened bug") } } })) },
      on: { start: ({ call }) => [call("h", { tag: "opened" })] }
    }),
    openedCrashActor: Child.invocation(A.methods.openedCrashActor, {
      children: { w: Child.one(Child.request(Park.methods.wait, { on: { start: () => { throw new Error("opened bug 2") } } })) },
      on: { start: ({ call }) => [call("w", undefined, Actor.upsert(Park)())] }
    }),
    doneThenStopCrash: Child.invocation(A.methods.doneThenStopCrash, {
      children: { h: Child.one(Hang), t: Child.one(Timer.Sleep) },
      on: {
        start: ({ call }) => [call("h", { tag: "dts" }), call("t", { millis: 5 })],
        done: { t: () => { throw new Error("done bug") } },
        stopping: () => { throw new Error("stopping bug") }
      }
    }),
    doneCrash: Child.invocation(A.methods.doneCrash, {
      children: { h: Child.one(Hang), t: Child.one(Timer.Sleep) },
      on: {
        start: ({ call }) => [call("h", { tag: "dc" }), call("t", { millis: 5 })],
        done: { t: () => { throw new Error("done bug") } }
      }
    }),
    stopCrash: Child.invocation(A.methods.stopCrash, {
      children: { h: Child.one(Hang) },
      on: { start: ({ call }) => [call("h", { tag: "sc" })], stopping: () => { throw new Error("stopping bug") } }
    }),
    succeedStopCrash: Child.invocation(A.methods.succeedStopCrash, {
      children: { h: Child.one(Hang) },
      on: { start: ({ call, succeed }) => [call("h", { tag: "ssc" }), succeed(1)], stopping: () => { throw new Error("stopping bug") } }
    }),
    count: ({ serving, succeed }: any) => [succeed(Object.values(serving as Record<string, Record<string, unknown>>).reduce((n, r) => n + Object.keys(r).length, 0))]
  } as never
})

const within = <X, E, R>(e: Effect.Effect<X, E, R>, ms = 200) => Effect.exit(Effect.timeout(e, `${ms} millis`))

const program = Effect.gen(function* () {
  const c = yield* Actor.client(A)() as Effect.Effect<any>
  const p = yield* Actor.client(Park)()
  /** Run a case; then its function calls are interrupted and nothing stays open. */
  const run = (name: string, e: Effect.Effect<unknown, unknown>, expect: "interrupted" | "timeout" | "success", tag: string, sent = true) => Effect.gen(function* () {
    log.length = 0
    const x = yield* within(e)
    yield* Effect.sleep("30 millis")
    const outcome = Exit.isSuccess(x) ? "success" : Exit.hasInterrupts(x) ? "interrupted" : "timeout"
    assert.equal(outcome, expect, name)
    if (tag) assert.deepEqual(log, sent ? [`started ${tag}`, `interrupted ${tag}`, `ended ${tag}`] : [], name)
    assert.equal(yield* c.count(), 0, `${name}: nothing open on the actor`)
    assert.equal(yield* p.open(), 0, `${name}: nothing open on the callee`)
  })
  yield* run("a request's opening turn throws", c.openedCrash(), "interrupted", "opened")
  yield* run("an actor request's opening turn throws", c.openedCrashActor(), "interrupted", "")
  yield* run("done throws", c.doneCrash(), "interrupted", "dc")
  yield* run("done throws, then stopping throws", c.doneThenStopCrash(), "interrupted", "dts")
  yield* run("the caller gives up; stopping throws", c.stopCrash(), "timeout", "sc")
  // (its call is never sent: the invocation ended in the turn that made it, so the call's node is gone when it
  // opens, decision 226, as on TestRuntime)
  yield* run("succeeds; stopping throws", c.succeedStopCrash(), "success", "ssc", false)
  console.log("ok - C1 a crash anywhere in an invocation removes it and interrupts what it started")
})

const env = Layer.mergeAll(ShemProvider.host(a as never), ShemProvider.host(park)).pipe(Layer.provideMerge(hang), Layer.provideMerge(ShemProvider.memory))
Effect.runPromise((program as Effect.Effect<void, unknown, any>).pipe(Effect.provide(env as never)) as Effect.Effect<void>).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
