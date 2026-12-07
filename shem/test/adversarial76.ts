/**
 * Adversarial regressions, pass 76: each check is a bug an adversarial read
 * found (each failed before its fix; decision 259). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Child, Fn, ShemProvider, TestRuntime } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV76-1
// A stopping turn may end invocations (decision 258). The engine's `remove` (internal/engine.ts) applies a stopping
// `succeedFor` of an invocation held by an ancestor (here the invocation the stopping request belongs to, through
// `scope.caller`) only as a `return` op: unlike `structural`'s End (which ends that invocation, `end(c, ...)`), it
// never removes the invocation's node. Its caller hears 7, but the invocation stays in the tree, open in `serving`,
// with its children, for good.
const Hang = Actor.define("hang76", { methods: { hang: { argument: { n: Schema.Number }, result: Schema.Number } } })
const hang = Actor.implement(Hang)({ methods: { hang: Child.invocation(Hang.methods.hang, { on: { start: ({ state, succeed }) => state.n === 0 ? [succeed(0)] : [] } }) } })
const Z = Actor.define("z76", { methods: { go: { result: Schema.Number }, open: { result: Schema.Number } } })
const z = Actor.implement(Z)({
  methods: {
    go: Child.invocation(Z.methods.go, {
      provides: ({ caller }) => ({ caller }),
      children: {
        a: Child.one(Child.request(Hang.methods.hang, {
          uses: { caller: Fn.incoming(Z.methods.go) },
          // replaced by a later call: my last turn answers the invocation I belong to
          on: { stopping: ({ scope, succeedFor }) => [succeedFor(scope.caller, 7)] }
        }))
        ,
        b: Child.one(Hang.methods.hang)
      },
      on: {
        start: ({ call }) => [call("a", { n: 1 }, Actor.upsert(Hang)()), call("b", { n: 0 }, Actor.upsert(Hang)())],
        // b is done: a is not needed any more
        done: { b: ({ children, interrupt }) => children.a ? [interrupt(children.a)] : [] }
      }
    }),
    open: ({ serving, succeed }) => [succeed(Object.keys(serving.go).length)]
  }
})
const adv1 = check("ADV76-1 a stopping turn's succeedFor of an enclosing invocation ends it (TestRuntime and memory)", Effect.gen(function* () {
  const rt = new TestRuntime().register(z).register(hang)
  const zid = Actor.upsert(Z)()
  const h = rt.invoke(zid, Z.methods.go, undefined as never); rt.run()
  const rtEnd = rt.inbox.filter((l) => l.startsWith(h.id))
  const rtOpen = yield* ((rt.messageClient(Z as never, zid as never) as any)({ _tag: "open", argument: undefined }) as Effect.Effect<number>)
  const memory = yield* Effect.gen(function* () {
    const c = yield* Actor.client(Z)()
    const r = yield* c.go()
    yield* Effect.sleep("50 millis")
    return { r, open: yield* c.open() }
  }).pipe(Effect.provide(ShemProvider.host(z).pipe(Layer.provideMerge(ShemProvider.host(hang)), Layer.provideMerge(ShemProvider.memory))))
  assert.deepEqual({ rtEnd, rtOpen, memory, defects: rt.defects }, { rtEnd: [`${h.id} = 7`], rtOpen: 0, memory: { r: 7, open: 0 }, defects: [] })
}) as never)

// ---------------------------------------------------------------- ADV76-2
// A request whose linked child ended gets a stopping turn (cause "child"); its `succeed` there is its own end. The
// engine's `remove` drops an own End of a node that is not an invocation, and `end` reports to the parent the exit
// it computed before the stopping turn (`INTERRUPT` for a reason that is not an exit): the parent hears interrupted.
const Y = Actor.define("y76", { methods: { go: { result: Schema.Number } } })
const y = Actor.implement(Y)({
  methods: {
    go: Child.invocation(Y.methods.go, {
      children: {
        r: Child.one(Child.request(Hang.methods.hang, {
          children: { l: Child.linked(Hang.methods.hang) },
          startWith: { l: () => ({ argument: { n: 0 }, to: Actor.upsert(Hang)() }) },
          // my linked child ended, so I end: my last turn gives my parent my result
          on: { stopping: ({ input, succeed }) => input.cause.kind === "child" ? [succeed(5)] : [] }
        }))
      },
      on: {
        start: ({ call }) => [call("r", { n: 1 }, Actor.upsert(Hang)())],
        done: { r: ({ input, succeed }) => [succeed(input.ok ? input.result : -1)] }
      }
    })
  }
})
const adv2 = check("ADV76-2 a request's stopping turn (its linked child ended) ends it with succeed (TestRuntime and memory)", Effect.gen(function* () {
  const rt = new TestRuntime().register(y).register(hang)
  const h = rt.invoke(Actor.upsert(Y)(), Y.methods.go, undefined as never); rt.run()
  const rtEnd = rt.inbox.filter((l) => l.startsWith(h.id)).map((l) => l.slice(h.id.length + 1))
  const memory = yield* Effect.gen(function* () {
    const c = yield* Actor.client(Y)()
    return yield* c.go()
  }).pipe(Effect.provide(ShemProvider.host(y).pipe(Layer.provideMerge(ShemProvider.host(hang)), Layer.provideMerge(ShemProvider.memory))))
  assert.deepEqual({ rtEnd, memory, defects: rt.defects }, { rtEnd: ["= 5"], memory: 5, defects: [] })
}) as never)

// ---------------------------------------------------------------- ADV76-3
// The same root as ADV76-2, for an invocation (the decision 258 fix): its stopping `succeed(-1)` reaches its caller,
// but the actor's `served` hears the invocation end interrupted (`end` reacts with its precomputed `INTERRUPT`).
const X = Actor.define("x76", { methods: { go: { result: Schema.Number }, last: { result: Schema.String } } })
const x = Actor.implement(X)({
  state: Schema.String,
  init: () => "none",
  methods: {
    go: Child.invocation(X.methods.go, {
      children: { w: Child.linked(Hang.methods.hang) },
      startWith: { w: () => ({ argument: { n: 0 }, to: Actor.upsert(Hang)() }) },
      on: { stopping: ({ input, succeed }) => input.cause.kind === "child" ? [succeed(-1)] : [] }
    }),
    last: ({ state, succeed }) => [succeed(state)]
  },
  on: { served: { go: ({ input }) => ({ state: input.ok ? `= ${input.result}` : "not ok" }) } }
})
const adv3 = check("ADV76-3 the actor's served hears the end a stopping turn gave its invocation (TestRuntime and memory)", Effect.gen(function* () {
  const rt = new TestRuntime().register(x).register(hang)
  const xid = Actor.upsert(X)()
  const h = rt.invoke(xid, X.methods.go, undefined as never); rt.run()
  const rtEnd = rt.inbox.filter((l) => l.startsWith(h.id)).map((l) => l.slice(h.id.length + 1))
  const rtServed = yield* ((rt.messageClient(X as never, xid as never) as any)({ _tag: "last", argument: undefined }) as Effect.Effect<string>)
  const memory = yield* Effect.gen(function* () {
    const c = yield* Actor.client(X)()
    const r = yield* c.go()
    return { r, served: yield* c.last() }
  }).pipe(Effect.provide(ShemProvider.host(x).pipe(Layer.provideMerge(ShemProvider.host(hang)), Layer.provideMerge(ShemProvider.memory))))
  assert.deepEqual({ rtEnd, rtServed, memory }, { rtEnd: ["= -1"], rtServed: "= -1", memory: { r: -1, served: "= -1" } })
}) as never)

// ---------------------------------------------------------------- ADV76-4
// A crash removes what it belonged to and interrupts every open invocation in it (decision 167); a linked child's
// end ends its parent. When a linked child's opening turn crashes under a root-level request `r`, the host's
// `crashed` (internal/host.ts) and TestRuntime's find no target (an `Opened` input is not under an invocation, and
// not at the root, which begins without it, decision 178): `r` stays in the tree never started, and its request to
// `held76` stays open forever (were its callee to end, `end` would tell the parent nothing: `!wasStarted`).
const Held = Actor.define("held76", { methods: { hold: { argument: { n: Schema.Number } }, open: { result: Schema.Number } } })
const held = Actor.implement(Held)({ methods: { hold: Child.invocation(Held.methods.hold, {}), open: ({ serving, succeed }) => [succeed(Object.keys(serving.hold).length)] } })
const W = Actor.define("w76", { methods: { go: {} } })
const w = Actor.implement(W)({
  children: {
    r: Child.one(Child.request(Held.methods.hold, {
      children: { l: Child.linked(Child.request(Held.methods.hold, { on: { start: () => { throw new Error("boom") } } })) },
      startWith: { l: () => ({ argument: { n: 1 }, to: Actor.upsert(Held)() }) }
    }))
  },
  methods: { go: ({ call }) => [call("r", { n: 0 }, Actor.upsert(Held)())] }
})
const adv4 = check("ADV76-4 a root child whose linked child's start crashed does not stay, half begun, holding its request (TestRuntime and memory)", Effect.gen(function* () {
  const rt = new TestRuntime().register(w).register(held)
  const wid = Actor.upsert(W)()
  rt.invoke(wid, W.methods.go, undefined as never); rt.run()
  const rtPaths = rt.paths(wid)
  const rtOpen = yield* ((rt.messageClient(Held as never, Actor.upsert(Held)() as never) as any)({ _tag: "open", argument: undefined }) as Effect.Effect<number>)
  const memory = yield* Effect.gen(function* () {
    yield* (yield* Actor.client(W)()).go()
    yield* Effect.sleep("200 millis")
    return yield* (yield* Actor.client(Held)()).open()
  }).pipe(Effect.provide(ShemProvider.host(w).pipe(Layer.provideMerge(ShemProvider.host(held)), Layer.provideMerge(ShemProvider.memory))))
  assert.deepEqual({ rtPaths, rtOpen, memory }, { rtPaths: [], rtOpen: 0, memory: 0 })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
  yield* adv3
  yield* adv4
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
