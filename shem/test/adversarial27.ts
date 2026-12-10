/**
 * Adversarial regressions, pass 27: each check is a bug an adversarial read
 * found (it failed before its fix; decision 209). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, TestRuntime, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV27-1
// A self-call made at the actor's root (a one-turn method's `call` into a
// root slot) puts two root children under one handle: the request node
// `[p, ""]` and the callee's invocation node `[approve, h]`. A one-turn
// method answering the invocation it serves (`succeedFor(h, v)`, the
// guide's approval pattern) goes through the engine's `holderOf`, whose
// `childByHandle` returns the first root child holding `h`: the request
// node (created first, at `Opened`). The engine logs a `return` on the
// request's path and removes the request: the request is dropped with no
// `done`, and the approval stays open for ever.
const Appr1 = Actor.define("appr271", { methods: {
  approve: { result: Schema.Number },
  go: {},
  decide: { argument: Schema.Number },
  get: { result: Schema.Struct({ got: Schema.Number, open: Schema.Number }) }
} })
const appr1 = Actor.implement(Appr1)({
  state: Schema.Number, calls: { p: Call.one(Appr1.methods.approve) },
  on: { start: () => ({ state: 0 }), response: { p: ({ response }) => ({ state: Exit.isSuccess(response) ? response.value : -1, do: [] }) } },
  methods: {
    approve: Method.implement(Appr1.methods.approve)({}),
    go: ({ request, self }) => [request.p(undefined, self as never)],
    decide: ({ serving, argument, succeedFor }) => Object.values(serving.approve).map((h) => succeedFor(h, argument)),
    get: ({ state, serving, succeed }) => [succeed({ got: state, open: Object.keys(serving.approve).length })]
  }
})
const adv271 = check("ADV27-1 memory and TestRuntime: succeedFor on an invocation an actor serves to its own root-level request ends that invocation (its caller hears done)", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Appr1)()
    yield* c.go()
    yield* Effect.sleep("50 millis")
    yield* c.decide(42)
    yield* Effect.sleep("50 millis")
    return yield* Effect.timeout(c.get(), "1 second")
  }).pipe(Effect.provide(ShemProvider.host(appr1).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(appr1)
  const id = Actor.idFor(Appr1)()
  rt.invoke(id, Appr1.methods.go, undefined); rt.run()
  rt.invoke(id, Appr1.methods.decide, 42); rt.run()
  const g = rt.invoke(id, Appr1.methods.get, undefined); rt.run()
  assert.deepEqual({ memory: onMemory, rt: rt.inbox.find((l) => l.startsWith(g.id)) }, { memory: { got: 42, open: 0 }, rt: `${g.id} = {"got":42,"open":0}` })
}) as never)

// ---------------------------------------------------------------- ADV27-2
// TestRuntime only: an invocation that called its own actor's method, then
// crashes (a handler throws). `Runtime.crashed` ends the requests under the
// crashed invocation with `endFrom(me, { id }, Interrupt)`, no side named:
// `same(me, r.callee)` is true on a self-call, so the end goes to the
// caller's path (the node being removed), not to the callee. The callee's
// invocation stays open for ever. The host routes the same end by side
// (`del` -> End toCaller: false -> `endOn` -> `outgoing`): memory ends it.
const Echo2 = Fn.define("echo272", { argument: Schema.Number, result: Schema.Number })
const Self2 = Actor.define("self272", { methods: { go: {}, hold: {}, count: { result: Schema.Number } } })
const self2 = Actor.implement(Self2)({
  methods: {
    go: Method.implement(Self2.methods.go)({
      calls: { p: Call.one(Self2.methods.hold), q: Call.one(Echo2) },
      on: {
        start: ({ request, self }) => [request.p(undefined, self as never), request.q(1)],
        response: { q: () => { throw new Error("bang") } }
      }
    }),
    hold: Method.implement(Self2.methods.hold)({}),
    count: ({ serving, succeed }) => [succeed(Object.keys(serving.hold).length)]
  }
})
const adv272 = check("ADV27-2 TestRuntime: a crashed invocation's self-call is ended at its callee, as on memory", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Self2)()
    yield* Effect.forkChild(Effect.exit(c.go()))
    yield* Effect.sleep("100 millis")
    return yield* Effect.timeout(c.count(), "1 second")
  }).pipe(Effect.provide(ShemProvider.host(self2).pipe(Layer.provide(Fn.implement(Echo2)((n) => Effect.succeed(n))), Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(self2).provide(Echo2, (n) => ({ ok: true, result: n }))
  const id = Actor.idFor(Self2)()
  const g = rt.invoke(id, Self2.methods.go, undefined); rt.run()
  const c = rt.invoke(id, Self2.methods.count, undefined); rt.run()
  assert.deepEqual({ memory: onMemory, rt: rt.inbox.filter((l) => !l.startsWith(g.id)) }, { memory: 0, rt: [`${c.id} = 0`] })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv271
  yield* adv272
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
