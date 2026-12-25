// Ticket 13 (decision 409) on Cloudflare, on Miniflare: a deploy with work in flight. Each "deploy" disposes of the
// runtime running one version's Worker and starts one of another version over the same persisted storage
// (deploys-kit.mjs), as code/shem/test/deploys.ts does on SQLite; callers reach the Worker over HTTP.
//
// - CF1 to CF3: a compatible change, a rename by a transform, a field removed with a transform: moved by the deploy, each runs the new code.
// - CF4, CF5: a field removed without a transform, a field's type changed: the actor is not hosted (Unavailable to
//   every call and receipt), its snapshot left for a deploy that reads it.
// - CF6: a method removed: its open invocation's receipt, an actor's open request of it, and a new call of it from a
//   caller with the earlier definition die with `Unavailable`; the rest of the actor goes on.
// - CF7: a pending function call whose argument the new Schema does not read ends `Unavailable`, which its actor
//   hears.
// - CFD8: the same key across a deploy (decision 714), as code/shem/test/deploys.ts's D7: a call v1 ran with a key,
//   made again with it under the new Worker, hears the kept end; a stream v1 opened with a key, made again with it while
//   it runs, attaches to it, and once it has ended hears its kept elements and end.
// CF1 to CF5 are cases of the deploy property's model (shem/test-properties/deploys), which says what each ends with.
// Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { Cause, Effect, Exit } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Idempotency, Invocation } from "shem"
import { deploysCase } from "shem/test-properties/deploys"
import { app, deployed, freshStore } from "./deploys-kit.mjs"

const { Counter, CounterLess, Holder, Caller, describe } = app
let failed = false
const check = async (name, body) => {
  if (process.env.DPL_ONLY !== undefined && !name.startsWith(process.env.DPL_ONLY)) return
  const exit = await Effect.runPromise(Effect.exit(Effect.timeout(body, "180 seconds")))
  if (Exit.isSuccess(exit) && exit.value === undefined) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${Exit.isSuccess(exit) ? exit.value : Cause.pretty(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
}
const kit = { Actor, Invocation, Counter, CounterLess, describe }
const modelCase = (deploys) => Effect.suspend(() => { const store = freshStore(); return deploysCase(kit, deploys, (v, program) => deployed(v, store, program)) })
const within = (e) => Effect.timeoutOrElse(e, { duration: "30 seconds", orElse: () => Effect.die(new Error("waited for ever")) })
const attached = (d, receipt) => Effect.gen(function* () {
  const call = yield* Invocation.attach(d)(receipt)
  return describe(yield* Effect.exit(call))
})

const removedMethod = Effect.gen(function* () {
  const store = freshStore()
  const { hold, viaHold } = yield* deployed("v1", store, Effect.gen(function* () {
    const c = Actor.client(Counter)({ id: "a" })
    yield* c.add({ by: 5 })
    const hold = yield* c.hold.submit()
    // (an actor's request of hold, open across the deploy: its caller hears the end as a response)
    const viaHold = yield* Actor.client(Holder)().viaHold.submit()
    yield* Effect.sleep(300)
    return { hold, viaHold }
  }))
  yield* deployed("removed", store, Effect.gen(function* () {
    const c = Actor.client(CounterLess)({ id: "a" })
    assert.equal(yield* c.version(), "removed")
    assert.equal(yield* c.get(), 5)
    assert.equal(yield* within(attached(CounterLess, hold)), "unavailable (ran): no such method hold", "the removed method's open invocation")
    // (the actor that holds it is hosted again at its next call: there its open invocation of hold ends)
    assert.equal(yield* Actor.client(CounterLess)({ id: "h" }).get(), 0)
    assert.equal(yield* within(Effect.flatMap(Invocation.attach(Holder)(viaHold), (x) => x)), "unavailable (ran): no such method hold", "an actor's open request of it")
  }))
  // a caller with the earlier definition, over HTTP: a new call of the removed method dies with `Unavailable` too
  yield* deployed("removed", store, Effect.gen(function* () {
    const old = Actor.client(Counter)({ id: "a" })
    assert.equal(describe(yield* Effect.exit(old.hold())), "unavailable (not run): no such method hold", "over HTTP")
    assert.equal(yield* old.get(), 5)
  }), 1, [Counter, Holder, Caller])
})

/** CFD8: the same key is the same call across a deploy, after its end and during its run (decision 714). */
const streamed = (receipt) => Effect.gen(function* () {
  const call = yield* Invocation.attach(Counter)(receipt)
  const elements = []
  const exit = yield* Effect.exit(Ch.runForEach(call, (e) => Effect.sync(() => { elements.push(e) })))
  return { elements, end: describe(exit) }
})
const sameKey = Effect.gen(function* () {
  const store = freshStore()
  const k = (key) => (e) => Idempotency.withIdempotencyKey(e, key)
  const first = yield* deployed("v1", store, Effect.gen(function* () {
    const c = Actor.client(Counter)({ id: "a" })
    assert.equal(yield* k("add-1")(c.add({ by: 5 })), 5)
    const watch = yield* k("watch-1")(c.watch.submit())
    yield* c.push({ x: 1 })
    return watch
  }))
  yield* deployed("compatible", store, Effect.gen(function* () {
    const c = Actor.client(Counter)({ id: "a" })
    assert.equal(yield* k("add-1")(c.add({ by: 5 })), 5, "the same key after the end, across the deploy: the kept end, not a second run")
    assert.equal(yield* c.get(), 5, "it ran once")
    const retry = yield* k("watch-1")(c.watch.submit())
    yield* c.push({ x: 2 })
    yield* c.stop()
    assert.deepEqual(yield* within(streamed(first)), { elements: [1, 200], end: "ok 100" }, "the stream v1 opened")
    assert.deepEqual(yield* within(streamed(retry)), { elements: [1, 200], end: "ok 100" }, "the same key during the run, across the deploy: attached to it, told what it emitted before")
    const after = yield* k("watch-1")(c.watch.submit())
    assert.deepEqual(yield* within(streamed(after)), { elements: [1, 200], end: "ok 100" }, "the same key after its end: its kept elements and end")
  }))
})

const pending = Effect.gen(function* () {
  const store = freshStore()
  const receipt = yield* deployed("v1", store, Effect.gen(function* () {
    const r = yield* Actor.client(Caller)().viaFn.submit()
    // (the deploy comes once the call is under way: the request is made, and open, in the caller's snapshot)
    yield* Effect.sleep(1000)
    return r
  }), 1)
  yield* deployed("v1", store, Effect.gen(function* () {
    // (the caller woken, by its own receipt's attach, asks again for its call, which F's new Schema does not read)
    const f = yield* within(Effect.flatMap(Invocation.attach(Caller)(receipt), (x) => x))
    assert.match(f, /^unavailable \(not run\): its argument does not decode/, `a request to a function: ${f}`)
  }), 2)
})

await check("CF1 compatible (a field added): moved by the deploy, it runs the new code; the state, an open invocation and an open stream go on under it", modelCase(["compatible"]))
await check("CF2 renamed by a transform: the same, the state read through the transform", modelCase(["renamed"]))
await check("CF3 a field removed with a transform: the same", modelCase(["droppedFixed"]))
await check("CF4 a field removed without a transform: not hosted (Unavailable), the snapshot left for a deploy that reads it", modelCase(["dropped", "droppedFixed"]))
await check("CF5 a field's type changed: not hosted (Unavailable), then v1 deployed back reads it", modelCase(["incompatible", "v1"]))
await check("CF6 a method removed: its open invocation, an actor's request of it, and a new call over HTTP, die with Unavailable; the rest goes on", removedMethod)
await check("CF7 a pending function call whose argument the new Schema does not read ends Unavailable", pending)
await check("CFD8 the same key across a deploy is the same call: after its end it hears the kept end, during its run it attaches", sameKey)
process.exit(failed ? 1 : 0)
