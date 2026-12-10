/**
 * Adversarial regressions, pass 26: each check is a bug an adversarial read
 * found (it failed before its fix; decision 208). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, ShemProvider, TestRuntime, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV26-1
// A root start that throws when the actor has a linked child: the start runs
// in the linked child's `Opened` turn (engine `start` -> parent ready ->
// `start([])`). The host (`ActorHost.crashed`) marks the actor started anyway
// ("so does one whose start runs in a linked child's opening turn"), so its
// one-turn methods are served. TestRuntime's `crashed` handles only `Began`;
// for an `Opened` at the root it returns, the root stays `started: false`,
// and every one-turn method is ignored by `react` (defect "did not end its
// invocation", interrupted).
// Since decision 373 an actor's first state is worked out from its `on.start` when it is created, so a start that
// throws refuses the creation (decision 212), linked child or not; the check is that memory and TestRuntime agree.
const Echo1 = Fn.define("echo261", { argument: Schema.Number, result: Schema.Number })
const Linked1 = Actor.define("linked261", { methods: { ok: { result: Schema.Number } } })
const linked1 = Actor.implement(Linked1)({
  state: Schema.Number, calls: { e: Call.linked(Echo1) },
  startWith: { e: () => 1 },
  on: { start: () => { throw new Error("bang") } },
  methods: { ok: ({ state, succeed }) => [succeed(state)] }
})
const adv261 = check("ADV26-1 TestRuntime: an actor with a linked child whose start throws is refused (its one-turn methods are not answered), as on memory", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Linked1)()
    return yield* Effect.exit(Effect.timeout(c.ok(), "1 second"))
  }).pipe(Effect.provide(ShemProvider.host(linked1).pipe(Layer.provide(Fn.implement(Echo1)((n) => Effect.succeed(n))), Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(linked1).provide(Echo1, (n) => ({ ok: true, result: n }))
  const h = rt.invoke(Actor.idFor(Linked1)(), Linked1.methods.ok, undefined); rt.run()
  assert.ok(Exit.isFailure(onMemory) && Exit.hasInterrupts(onMemory), `memory: ${String(onMemory)}`)
  assert.deepEqual(rt.inbox, [`${h.id} interrupted`])
}) as never)

// ---------------------------------------------------------------- ADV26-2
// A request node whose start throws, called at the actor's root (from a
// one-turn method): its `Opened` turn crashes. The host ends the request at
// its callee (`crashed`: `input._tag === "Opened" && handle ===
// input.handle.id` -> `{ t: "end", toCaller: false }`). TestRuntime's
// `crashed` finds no target for an `Opened` at the root and returns: the
// callee's invocation (already begun) stays open for ever.
const Svc2 = Actor.define("svc262", { methods: { hold: { result: Schema.Number }, count: { result: Schema.Number } } })
const svc2 = Actor.implement(Svc2)({
  methods: {
    hold: Method.implement(Svc2.methods.hold)({}),
    count: ({ serving, succeed }) => [succeed(Object.keys(serving.hold).length)]
  }
})
const Caller2 = Actor.define("caller262", { methods: { go: {} } })
const caller2 = Actor.implement(Caller2)({
  calls: { p: Call.one(Call.handled(Svc2.methods.hold, { on: { start: () => { throw new Error("bang") } } })) },
  methods: { go: ({ request }) => [request.p(undefined, Actor.idFor(Svc2)())] }
})
const adv262 = check("ADV26-2 TestRuntime: a request whose opening turn crashes at the actor's root is ended at its callee, as on memory", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Caller2)()
    yield* c.go()
    yield* Effect.sleep("100 millis")
    const s = Actor.client(Svc2)()
    return yield* Effect.timeout(s.count(), "1 second")
  }).pipe(Effect.provide(ShemProvider.host(caller2).pipe(Layer.provideMerge(ShemProvider.host(svc2)), Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(caller2).register(svc2)
  rt.invoke(Actor.idFor(Caller2)(), Caller2.methods.go, undefined); rt.run()
  const h = rt.invoke(Actor.idFor(Svc2)(), Svc2.methods.count, undefined); rt.run()
  assert.deepEqual({ memory: onMemory, count: rt.inbox.find((l) => l.startsWith(h.id)) }, { memory: 0, count: `${h.id} = 0` })
}) as never)

// ---------------------------------------------------------------- ADV26-3
// A self-call (an actor's invocation requesting one of its own methods)
// uses one handle for both ends: the caller's outgoing request and the
// callee's incoming invocation. Interrupting the calling invocation must end
// the callee's invocation (its subtree's open invocations are interrupted),
// but neither side does:
// - ActorHost.endOn (host.ts) looks in `incoming` first, so the caller's
//   end of its request is taken as the callee ending its own invocation:
//   `incoming` is deleted, an Interrupt goes to the caller (whose node is
//   gone), and the `hold` node stays in the tree for ever.
// - TestRuntime.endFrom takes any end on the route from the actor as the
//   callee's (`same(from, r.callee)`), with the same result.
const Self3 = Actor.define("self263", { methods: { go: {}, hold: {}, count: { result: Schema.Number } } })
const self3 = Actor.implement(Self3)({
  methods: {
    go: Method.implement(Self3.methods.go)({
      calls: { p: Call.one(Self3.methods.hold) },
      on: { start: ({ request, self }) => [request.p(undefined, self as never)] }
    }),
    hold: Method.implement(Self3.methods.hold)({}),
    count: ({ serving, succeed }) => [succeed(Object.keys(serving.hold).length)]
  }
})
const adv263 = check("ADV26-3 memory (ActorHost) and TestRuntime: interrupting an invocation that called its own actor's method ends that self-call at the callee", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Self3)()
    const f = yield* Effect.forkChild(c.go())
    yield* Effect.sleep("100 millis")
    const before = yield* Effect.timeout(c.count(), "1 second")
    yield* Fiber.interrupt(f)
    yield* Effect.sleep("100 millis")
    return [before, yield* Effect.timeout(c.count(), "1 second")]
  }).pipe(Effect.provide(ShemProvider.host(self3).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(self3)
  const id = Actor.idFor(Self3)()
  const g = rt.invoke(id, Self3.methods.go, undefined); rt.run()
  const b = rt.invoke(id, Self3.methods.count, undefined); rt.run()
  rt.interrupt(g); rt.run()
  const a = rt.invoke(id, Self3.methods.count, undefined); rt.run()
  assert.deepEqual({ memory: onMemory, inbox: rt.inbox.filter((l) => !l.startsWith(g.id)) }, { memory: [1, 0], inbox: [`${b.id} = 1`, `${a.id} = 0`] })
}) as never)

// ---------------------------------------------------------------- ADV26-4
// Results do not travel through their Schemas in TestRuntime: `endFrom`
// passes an `End` effect's exit (and a stand-in's result) as the handler
// made it. A provider encodes it (`ActorHost.endOn`: `mapExit(...,
// encodeWith)`) and the caller decodes it, so a Struct result drops keys
// its Schema does not declare; TestRuntime hands the caller the extra key.
const User4 = Schema.Struct({ name: Schema.String })
const Users4 = Actor.define("users264", { methods: { get: { result: User4 } } })
const row4 = { name: "ann", password: "hunter2" }
const users4 = Actor.implement(Users4)({ methods: { get: ({ succeed }) => [succeed(row4)] } })
const adv264 = check("ADV26-4 TestRuntime: a method's result reaches its caller through its Schema (an undeclared key is dropped), as on memory", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Users4)()
    return yield* Effect.timeout(c.get(), "1 second")
  }).pipe(Effect.provide(ShemProvider.host(users4).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(users4)
  const h = rt.invoke(Actor.idFor(Users4)(), Users4.methods.get, undefined); rt.run()
  assert.deepEqual({ memory: onMemory, inbox: rt.inbox }, { memory: { name: "ann" }, inbox: [`${h.id} = {"name":"ann"}`] })
}) as never)

// ---------------------------------------------------------------- ADV26-5
// Likewise a client's elements: `Runtime.send` (and `messageClient`'s port)
// delivers the value as given; a provider decodes what a method receives
// (`ActorHost.receive`: `decodeWith(method.schemas.receives, ...)`).
const Sink5 = Actor.define("sink265", { methods: { put: { receives: Schema.Struct({ n: Schema.Number }), result: Schema.String } } })
const sink5 = Actor.implement(Sink5)({
  methods: { put: Method.implement(Sink5.methods.put)({ on: { received: ({ element, succeed }) => [succeed(Object.keys(element).join(","))] } }) }
})
const adv265 = check("ADV26-5 TestRuntime: an element a client sends reaches the method through its Schema (an undeclared key is dropped), as on memory", Effect.gen(function* () {
  const el = { n: 1, extra: true }
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Sink5)()
    const pull = yield* Ch.toPull(Ch.pipeTo(Ch.fromIterable([el]), c.put() as never))
    return yield* Effect.timeout(Effect.flip(Effect.forever(pull)), "1 second")
  }).pipe(Effect.scoped, Effect.provide(ShemProvider.host(sink5).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(sink5)
  const h = rt.invoke(Actor.idFor(Sink5)(), Sink5.methods.put, undefined); rt.run()
  rt.send(h, el); rt.run()
  assert.deepEqual({ memory: String((onMemory as { value?: unknown }).value ?? onMemory), inbox: rt.inbox }, { memory: "n", inbox: [`${h.id} = "n"`] })
}) as never)

// ---------------------------------------------------------------- ADV26-6
// A self-call's elements: the method yields on its incoming handle, which is
// the same handle as the caller's outgoing one (the host derives it from the
// request, and the callee serves it under that id). `ActorHost.elementOn`
// looks in `outgoing` first, so the callee's `emit` is sent as an element
// *to the callee* (`toCaller: false`), where its own invocation receives it
// (or, ended in the same turn, drops it): the calling node's `yielded`
// never runs. Every provider uses ActorHost; TestRuntime delivers them.
const Self6 = Actor.define("self266", { methods: { nums: { yields: Schema.Number, result: Schema.Number }, go: { result: Schema.Array(Schema.Number) } } })
const self6 = Actor.implement(Self6)({
  methods: {
    nums: Method.implement(Self6.methods.nums)({ on: { start: ({ emit, succeed }) => [emit(1), emit(2), succeed(3)] } }),
    go: Method.implement(Self6.methods.go)({
      state: Schema.Array(Schema.Number), calls: { p: Call.one(Self6.methods.nums) },
      on: {
        start: ({ argument, request, self }) => { const state = (() => [])(); return { state, do: [request.p(undefined, self as never)] } },
        emitted: { p: ({ state, element }) => ({ state: [...state, element], do: [] }) },
        response: { p: ({ state, response, succeed }) => [succeed([...state, Exit.isSuccess(response) ? response.value : -1])] }
      }
    })
  }
})
const adv266 = check("ADV26-6 memory (ActorHost): a method an actor calls on itself yields its elements to the calling node", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Self6)()
    return yield* Effect.timeout(c.go(), "1 second")
  }).pipe(Effect.provide(ShemProvider.host(self6).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(self6)
  const h = rt.invoke(Actor.idFor(Self6)(), Self6.methods.go, undefined); rt.run()
  assert.deepEqual({ memory: onMemory, inbox: rt.inbox }, { memory: [1, 2, 3], inbox: [`${h.id} = [1,2,3]`] })
}) as never)

// ---------------------------------------------------------------- ADV26-7
// TestRuntime only: on a self-call, an element the caller sends its callee
// (`send(callee, v)`) goes back to the caller. `sendFrom` takes `same(from,
// r.callee)` (true: both are this actor) as "from the callee", so it
// delivers the element to `r.callerPath`, the request node itself; the
// callee's `received` never runs and the call never ends. The host keys the
// send by handle (`elementOn` finds the `outgoing` entry first): memory
// answers 40.
const Self7 = Actor.define("self267", { methods: { echo: { receives: Schema.Number, result: Schema.Number }, go: { result: Schema.Number } } })
const self7 = Actor.implement(Self7)({
  methods: {
    echo: Method.implement(Self7.methods.echo)({ on: { received: ({ element, succeed }) => [succeed(element * 10)] } }),
    go: Method.implement(Self7.methods.go)({
      calls: { p: Call.one(Call.handled(Self7.methods.echo, { on: { start: ({ callee, send }) => [send(callee, 4)] } })) },
      on: {
        start: ({ request, self }) => [request.p(undefined, self as never)],
        response: { p: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] }
      }
    })
  }
})
const adv267 = check("ADV26-7 TestRuntime: an element a node sends on a self-call reaches the callee, as on memory", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const c = Actor.client(Self7)()
    return yield* Effect.timeout(c.go(), "1 second")
  }).pipe(Effect.provide(ShemProvider.host(self7).pipe(Layer.provideMerge(ShemProvider.memory))))
  const rt = new TestRuntime().register(self7)
  const h = rt.invoke(Actor.idFor(Self7)(), Self7.methods.go, undefined); rt.run()
  assert.deepEqual({ memory: onMemory, inbox: rt.inbox }, { memory: 40, inbox: [`${h.id} = 40`] })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv261
  yield* adv262
  yield* adv263
  yield* adv264
  yield* adv265
  yield* adv266
  yield* adv267
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
