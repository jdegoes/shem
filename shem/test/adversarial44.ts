/**
 * Adversarial regressions, pass 44: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, TestRuntime, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "8 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV44-1
// A child given as a definition (`Call.one(D.methods.m)`) is a relay (node.ts `relay`): its decision is the
// element itself, and `decide` answers undefined for "no decision". So an element that is undefined (every
// element of a `emits: Schema.Void` stream, the `undefined` of an `UndefinedOr`) is never passed up: the
// parent's `yielded` handler never runs for it. Decision 225 refuses such a decision Schema in Core, but the
// relay is built from the callee's `emits` Schema by `make` directly, unchecked.
const Ticker = Actor.define("adv44ticker", { methods: { tick: { emits: Schema.Void, result: Schema.Number } } })
const ticker = Actor.implement(Ticker)({
  methods: { tick: Method.implement(Ticker.methods.tick)({ on: { start: ({ emit, succeed }: any) => [emit(undefined), emit(undefined), emit(undefined), succeed(3)] } } as never) }
} as never)
const Counter = Actor.define("adv44counter", { methods: { count: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  methods: {
    count: Method.implement(Counter.methods.count)({
      state: Schema.Number,
      calls: { t: Call.one(Ticker.methods.tick) },
      on: {
        start: ({ request }: any) => ({ state: 0, do: [request.t(undefined, Actor.idFor(Ticker)())] }),
        emitted: { t: ({ state }: any) => ({ state: state + 1 }) },
        response: { t: ({ state, succeed }: any) => [succeed(state)] }
      }
    } as never)
  }
} as never)
const adv1 = check("ADV44-1 a relayed void element reaches the parent's yielded handler (TestRuntime and memory)", Effect.gen(function* () {
  const rt = new TestRuntime().register(ticker as never).register(counter as never)
  const rtN = yield* ((rt.messageClient(Counter as never, Actor.idFor(Counter)() as never) as any)({ _tag: "count", argument: undefined }) as Effect.Effect<number>)
  const memN = yield* (Effect.gen(function* () {
    const c = Actor.client(Counter)()
    return yield* (c as any).count() as Effect.Effect<number>
  }).pipe(Effect.provide(ShemProvider.host(ticker as never, counter as never).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<number>)
  assert.deepEqual({ rt: rtN, mem: memN }, { rt: 3, mem: 3 })
}) as never)

// ---------------------------------------------------------------- ADV44-2
// A request whose requesting node is gone before the request opens is begun "not at all" (decision 225):
// TestRuntime checks the node (runtime.ts `open`, `there()`), and the host's `begin` means to ("the requesting
// node was removed meanwhile"), but it tests only `outgoing[handle]`, which a node's ordinary removal does not
// clear (the engine ends only the handles in the tree; a request not yet opened holds none). So on a provider
// an actor call made just before its requester went is still sent: the callee runs it, then hears it end.
const Hits = Actor.define("adv44hits", { methods: { hit: {}, count: { result: Schema.Number } } })
const hits = Actor.implement(Hits)({
  state: Schema.Number,
  methods: { hit: ({ state }: any) => ({ state: state + 1 }), count: ({ state, succeed }: any) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) }
} as never)
const Stop = Fn.define("adv44.stop", { argument: { who: Schema.String } })
const Gone = Actor.define("adv44gone", { methods: { go: {} } })
const gone = Actor.implement(Gone)({
  methods: {
    go: Method.implement(Gone.methods.go)({
      provides: ({ caller }: any) => ({ inv: caller }),
      calls: {
        a: Call.one(Call.handled(Stop as never, { uses: { inv: {} }, on: { start: ({ provided, interrupt }: any) => [interrupt(provided.inv)] } } as never)),
        h: Call.one(Hits.methods.hit)
      },
      on: { start: ({ request }: any) => [request.a({ who: "a" }), request.h(undefined, Actor.idFor(Hits)())] }
    } as never)
  }
} as never)
const adv2 = check("ADV44-2 a call whose requester is gone before it opens is not sent (memory as TestRuntime)", Effect.gen(function* () {
  const rt = new TestRuntime().register(hits as never).register(gone as never).provide(Stop as never, (() => ({ ok: true, result: undefined })) as never)
  yield* Effect.exit((rt.messageClient(Gone as never, Actor.idFor(Gone)() as never) as any)({ _tag: "go", argument: undefined }) as Effect.Effect<unknown, unknown>)
  rt.run()
  const rtN = yield* ((rt.messageClient(Hits as never, Actor.idFor(Hits)() as never) as any)({ _tag: "count", argument: undefined }) as Effect.Effect<number>)
  const stop = Fn.implement(Stop)(() => Effect.void)
  const memN = yield* (Effect.gen(function* () {
    yield* Effect.exit((Actor.client(Gone)() as any).go() as Effect.Effect<unknown, unknown>)
    yield* Effect.sleep("100 millis")
    return yield* (Actor.client(Hits)() as any).count() as Effect.Effect<number>
  }).pipe(Effect.provide(ShemProvider.host(hits as never, gone as never).pipe(Layer.provide(stop), Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<number>)
  assert.deepEqual({ rt: rtN, mem: memN }, { rt: 0, mem: 0 })
}) as never)

// ---------------------------------------------------------------- ADV44-3
// A triggered request (`.trigger()`) carries its argument as the value it is: the engine's `Trigger` keeps only
// the name (node.ts `requestFor`), and the host sends `o.request.argument` unencoded ("a triggered request has no
// child, so no Schema here", host.ts `plan`). The callee decodes it as JSON through its Schema, so an argument
// whose JSON form differs from its value (a Date, an Option, a number from a string) does not decode: a defect,
// and the call is dropped. TestRuntime runs it (its `Invoked` round-trips the message through the Schema).
const Notes = Actor.define("adv44notes", { methods: { note: { argument: { at: Schema.Date } }, seen: { result: Schema.Number } } })
const notes = Actor.implement(Notes)({
  state: Schema.Number,
  methods: { note: ({ state, argument }: any) => ({ state: state + argument.at.getTime() }), seen: ({ state, succeed }: any) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) }
} as never)
const Sender = Actor.define("adv44sender", { methods: { go: {} } })
const sender = Actor.implement(Sender)({
  calls: { note: Call.one(Notes.methods.note) },
  methods: { go: ({ request, trigger }: any) => [trigger.note({ at: new Date(7) }, Actor.idFor(Notes)())] }
} as never)
const adv3 = check("ADV44-3 a triggered call whose argument's JSON differs from its value runs (memory as TestRuntime)", Effect.gen(function* () {
  const rt = new TestRuntime().register(notes as never).register(sender as never)
  yield* ((rt.messageClient(Sender as never, Actor.idFor(Sender)() as never) as any)({ _tag: "go", argument: undefined }) as Effect.Effect<unknown>)
  rt.run()
  const rtN = yield* ((rt.messageClient(Notes as never, Actor.idFor(Notes)() as never) as any)({ _tag: "seen", argument: undefined }) as Effect.Effect<number>)
  const memN = yield* (Effect.gen(function* () {
    yield* (Actor.client(Sender)() as any).go() as Effect.Effect<unknown>
    yield* Effect.sleep("100 millis")
    return yield* (Actor.client(Notes)() as any).seen() as Effect.Effect<number>
  }).pipe(Effect.provide(ShemProvider.host(notes as never, sender as never).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<number>)
  assert.deepEqual({ rt: rtN, mem: memN }, { rt: 7, mem: 7 })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
  yield* adv3
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
