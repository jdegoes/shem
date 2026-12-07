/**
 * Adversarial regressions, pass 111: each check fails before its fix. Prints `ok - <name>` or `not ok - <name>` per
 * check; any failure exits non-zero. Public API only (decision 297): no casts, no `any`, no internal imports.
 */
import assert from "node:assert/strict"
import { Duration, Effect, Exit, Layer, Logger, Schema } from "effect"
import { Cause } from "effect"
import { Actor, Child, Fn, ShemProvider, Timer } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit: Duration.Input = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
const silently = <A, E, R>(e: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error }
  console.log = () => {}; console.error = () => {}
  return Effect.ensuring(e, Effect.sync(() => { Object.assign(console, saved) }))
})
/** A store, listing its ids or not, whose writes `faults` may refuse or lose (a process that died). */
const storeOf = (listed: boolean, faults: { readonly refuse?: (k: string) => boolean; readonly lose?: (k: string) => boolean }) => {
  const m = new Map<string, string>()
  const base = {
    save: (k: string, v: string) => { if (faults.refuse?.(k)) throw new Error("the store is busy"); if (!faults.lose?.(k)) m.set(k, v) },
    load: (k: string) => m.get(k), saveClients: (_: string) => {}, loadClients: () => undefined
  }
  const store: ShemProvider.Store["Service"] = listed ? { ...base, ids: () => [...m.keys()], remove: (k: string) => { if (!faults.lose?.(k)) m.delete(k) } } : base
  return { m, store }
}

// ---------------------------------------------------------------- ADV111-1
// A trigger from Effect code whose turn the store refused was acknowledged (the trigger succeeded) and held only in
// memory for a retry: a restart before the retry lost it (G1). `LocalSystem.fire` (internal/local.ts) queued the
// invocation without storing it; it now goes as a forgotten request does, kept in the store until its actor applies it.
const T1 = Actor.define("adv111t1", { methods: { add: { argument: { by: Schema.Number } }, total: { result: Schema.Number } } })
const t1 = Actor.implement(T1)({
  state: Schema.Number, init: () => 0,
  methods: { add: ({ state, argument }) => ({ state: state + argument.by }), total: ({ state, succeed }) => [succeed(state)] }
})
const adv1 = (listed: boolean) => silently(Effect.gen(function* () {
  const st = { refuseNext: false, refused: 0 }
  const { store } = storeOf(listed, { refuse: (k) => { if (!st.refuseNext || !k.startsWith("adv111t1/")) return false; st.refuseNext = false; st.refused++; return true } })
  const env = () => ShemProvider.host(t1).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  const acknowledged = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const c = yield* Effect.provide(Actor.client(T1)(), ctx)
    yield* Effect.provide(c.total(), ctx)
    st.refuseNext = true
    // (the provider goes as soon as the trigger is acknowledged: a restart)
    return Exit.isSuccess(yield* Effect.exit(Effect.provide(c.add.trigger({ by: 5 }), ctx)))
  }))
  const total = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const c = yield* Effect.provide(Actor.client(T1)(), ctx)
    yield* Effect.provide(c.total(), ctx)
    yield* Effect.sleep(400)
    return yield* Effect.provide(c.total(), ctx)
  }))
  assert.equal(st.refused, 1, "the control: the store refused the trigger's turn")
  assert.equal(acknowledged, true, "the control: the trigger was acknowledged")
  assert.equal(total, 5, "after a restart, the acknowledged trigger whose turn the store refused was lost")
}))

// ---------------------------------------------------------------- ADV111-2
// An element an actor sends its request (`send`), made by a turn saved just before the process ended, was lost: the
// restart re-sent the request (its callee, still serving it, ignored that) but not the element, and the callee waited
// for it for ever (G1; the caller's invocation never ended). LocalSystem's transport (internal/local.ts, `send`) kept
// the elements a callee sends its caller until the caller's snapshot held them (pass 107), but not those a caller sends
// its callee; they are now numbered and kept by the caller, replayed after the re-sent request, and the callee drops
// the ones it had.
const S2 = Actor.define("adv111s2", { methods: { sum: { receives: Schema.Number, result: Schema.Number } } })
const s2 = Actor.implement(S2)({
  methods: {
    sum: Child.invocation(S2.methods.sum, {
      state: Schema.Number, init: () => 0,
      on: { received: ({ state, input, succeed }) => input.value === 0 ? [succeed(state)] : { state: state + input.value } }
    })
  }
})
const A2 = Actor.define("adv111a2", { methods: { go: {}, result: { result: Schema.Number } } })
const a2 = Actor.implement(A2)({
  state: Schema.Number, init: () => -1,
  methods: {
    go: Child.invocation(A2.methods.go, {
      children: { s: Child.one(S2.methods.sum), t: Child.one(Timer.Sleep) },
      on: {
        start: ({ call }) => [call("s", undefined, Actor.upsert(S2)()), call("t", { millis: 80 })],
        done: {
          t: ({ children, send }) => children.s ? [send(children.s, 5), send(children.s, 2), send(children.s, 0)] : [],
          s: ({ input, succeed }) => input.ok ? [succeed()] : []
        }
      }
    }),
    result: ({ state, succeed }) => [succeed(state)]
  },
  on: { served: { go: ({ input }) => ({ state: input.ok ? 1 : 0 }) } }
})
const adv2 = (listed: boolean, die: boolean) => silently(Effect.gen(function* () {
  // (the process dies just after the snapshot of A's turn that sends the elements lands: every later write is lost)
  const st = { dieAfterA: false, dead: false }
  const { store } = storeOf(listed, { lose: (k) => { if (st.dead) return true; if (st.dieAfterA && k.startsWith("adv111a2/")) { st.dead = true; return false } return false } })
  const env = () => ShemProvider.host(a2, s2).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    yield* Effect.provide(Effect.flatMap(Actor.client(A2)(), (c) => c.go.trigger()), ctx)
    yield* Effect.sleep(30)
    st.dieAfterA = die
    yield* Effect.sleep(150)
  }))
  assert.equal(st.dead, die, "the control: the process died after A's sending turn was saved")
  st.dead = false; st.dieAfterA = false
  const served = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const c = yield* Effect.provide(Actor.client(A2)(), ctx)
    yield* Effect.provide(c.result(), ctx)   // (a store that cannot list its ids: A resumes on first use)
    yield* Effect.sleep(400)
    return yield* Effect.provide(c.result(), ctx)
  }))
  assert.equal(served, 1, "after a restart, the invocation whose sent elements were lost was never served")
}))

// ---------------------------------------------------------------- ADV111-3
// As ADV111-2, to a function that receives: the restart runs the function call again (at least once, with its key), but
// the elements its caller sent it before were not sent again, and the call waited for them for ever (G1). The caller
// now keeps every element it sent a function's request until the request ends, and replays them after the re-sent call.
const Sum3 = Fn.define("adv111sum3", { receives: Schema.Number, result: Schema.Number })
const sum3 = Fn.implement(Sum3)(() => Fn.fold(0, (total, n: number) => n === 0 ? Cause.Done(total) : total + n))
const A3 = Actor.define("adv111a3", { methods: { go: { result: Schema.Number }, result: { result: Schema.Number } } })
const a3 = Actor.implement(A3)({
  state: Schema.Number, init: () => -1,
  methods: {
    go: Child.invocation(A3.methods.go, {
      children: { s: Child.one(Sum3), t: Child.one(Timer.Sleep) },
      on: {
        start: ({ call }) => [call("s", undefined), call("t", { millis: 80 })],
        done: {
          t: ({ children, send }) => children.s ? [send(children.s, 5), send(children.s, 2), send(children.s, 0)] : [],
          s: ({ input, succeed }) => input.ok ? [succeed(input.result)] : []
        }
      }
    }),
    result: ({ state, succeed }) => [succeed(state)]
  },
  on: { served: { go: ({ input }) => ({ state: input.ok ? input.result : 0 }) } }
})
const adv3 = (listed: boolean, die: boolean) => silently(Effect.gen(function* () {
  const st = { dieAfterA: false, dead: false }
  const { store } = storeOf(listed, { lose: (k) => { if (st.dead) return true; if (st.dieAfterA && k.startsWith("adv111a3/")) { st.dead = true; return false } return false } })
  const env = () => ShemProvider.host(a3).pipe(Layer.provide(sum3), Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    yield* Effect.provide(Effect.flatMap(Actor.client(A3)(), (c) => c.go.trigger()), ctx)
    yield* Effect.sleep(30)
    st.dieAfterA = die
    yield* Effect.sleep(150)
  }))
  assert.equal(st.dead, die, "the control: the process died after A's sending turn was saved")
  st.dead = false; st.dieAfterA = false
  const served = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const c = yield* Effect.provide(Actor.client(A3)(), ctx)
    yield* Effect.provide(c.result(), ctx)
    yield* Effect.sleep(400)
    return yield* Effect.provide(c.result(), ctx)
  }))
  assert.equal(served, 7, "after a restart, the function call whose received elements were lost never answered")
}))

// ---------------------------------------------------------------- ADV111-4 (noted under decision 297, fixed as cheap)
// A submission whose client record the store refused failed (its Effect died), but the record stayed in memory: the
// next record saved held it, and a restart applied the invocation its caller had heard fail. `LocalSystem.open`
// (internal/local.ts) now forgets a submission whose record is refused.
const T4 = Actor.define("adv111t4", { methods: { add: { argument: { by: Schema.Number } }, total: { result: Schema.Number } } })
const t4 = Actor.implement(T4)({
  state: Schema.Number, init: () => 0,
  methods: { add: ({ state, argument }) => ({ state: state + argument.by }), total: ({ state, succeed }) => [succeed(state)] }
})
const adv4 = silently(Effect.gen(function* () {
  const m = new Map<string, string>()
  const st: { refuseClients: boolean; clients: string | undefined } = { refuseClients: false, clients: undefined }
  const store: ShemProvider.Store["Service"] = {
    save: (k: string, v: string) => { m.set(k, v) }, load: (k: string) => m.get(k), ids: () => [...m.keys()], remove: (k: string) => { m.delete(k) },
    saveClients: (j: string) => { if (st.refuseClients) { st.refuseClients = false; throw new Error("the store is busy") } st.clients = j },
    loadClients: () => st.clients
  }
  const env = () => ShemProvider.host(t4).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  const failedSubmit = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const c = yield* Effect.provide(Actor.client(T4)(), ctx)
    st.refuseClients = true
    const e = yield* Effect.exit(Effect.provide(c.add.submit({ by: 5 }), ctx))
    yield* Effect.provide(c.add.submit({ by: 1 }), ctx)
    yield* Effect.sleep(50)
    return Exit.isFailure(e)
  }))
  const total = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const c = yield* Effect.provide(Actor.client(T4)(), ctx)
    yield* Effect.sleep(200)
    return yield* Effect.provide(c.total(), ctx)
  }))
  assert.equal(failedSubmit, true, "the control: the submission whose record the store refused failed")
  assert.equal(total, 1, "after a restart, the submission its caller heard fail was applied")
}))

await Effect.runPromise(Effect.gen(function* () {
    yield* check("ADV111-1 an acknowledged trigger whose turn the store refused survives a restart (store listing its ids)", adv1(true))
    yield* check("ADV111-1 an acknowledged trigger whose turn the store refused survives a restart (store not listing its ids)", adv1(false))
    yield* check("ADV111-2 the control: the elements A sends its request reach it with no restart", adv2(true, false))
    yield* check("ADV111-2 elements A sent in a turn saved just before the process ended reach its callee (store listing its ids)", adv2(true, true))
    yield* check("ADV111-2 elements A sent in a turn saved just before the process ended reach its callee (store not listing its ids)", adv2(false, true))
    yield* check("ADV111-3 the control: the elements A sends its function call reach it with no restart", adv3(true, false))
    yield* check("ADV111-3 elements A sent a function call in a turn saved just before the process ended reach the re-run call (store listing its ids)", adv3(true, true))
    yield* check("ADV111-3 elements A sent a function call in a turn saved just before the process ended reach the re-run call (store not listing its ids)", adv3(false, true))
    yield* check("ADV111-4 a submission whose record the store refused is not applied after a restart", adv4)
}))
if (failed) process.exit(1)
