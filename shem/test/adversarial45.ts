/**
 * Adversarial regressions, pass 45: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, ShemProvider, TestRuntime, Call, Mode } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "8 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV45-1
// A request is begun at its opening "and not at all if its node is gone by then" (decisions 225, 226). Both
// TestRuntime (runtime.ts `open`, `there()`) and the host (host.ts `process`) test only that SOME node is at the
// requesting path. A mode entered twice in one turn (`enter("m", "x", 1), enter("m", "x", 2)`) is removed and
// replaced at the same path ([m, x]); the first one's start made a request on a `many` slot (keyed by its
// handle, so the second's request does not supersede it). That request is still sent (its callee runs it), and
// its opening turn puts it under the second mode, which never made it.
const Hits = Actor.define("adv45hits", { methods: { hit: { argument: { n: Schema.Number } }, log: { result: Schema.Array(Schema.Number) } } })
const hits = Actor.implement(Hits)({
  state: Schema.Array(Schema.Number),
  methods: { hit: ({ state, argument }: any) => ({ state: [...state, argument.n] }), log: ({ state, succeed }: any) => [succeed(state)] },
  on: { start: () => ({ state: [] }) }
} as never)
const X = Mode.make({
  argument: Schema.Number, state: Schema.Number, calls: { r: Call.many(Hits.methods.hit) },
  on: { start: ({ argument, request }: any) => ({ state: argument, do: [request.r({ n: argument }, Actor.idFor(Hits)())] }) }
} as never)
const Twice = Actor.define("adv45twice", { methods: { go: {} } })
const twice = Actor.implement(Twice)({
  modes: { x: X } as never,
  methods: { go: ({ enter }: any) => [enter("x", 1), enter("x", 2)] }
} as never)
const adv1 = check("ADV45-1 a request made by a mode replaced in the same turn is not sent (TestRuntime and memory)", Effect.gen(function* () {
  const rt = new TestRuntime().register(hits as never).register(twice as never)
  yield* ((rt.messageClient(Twice as never, Actor.idFor(Twice)() as never) as any)({ _tag: "go", argument: undefined }) as Effect.Effect<unknown>)
  rt.run()
  const rtLog = yield* ((rt.messageClient(Hits as never, Actor.idFor(Hits)() as never) as any)({ _tag: "log", argument: undefined }) as Effect.Effect<ReadonlyArray<number>>)
  const memLog = yield* (Effect.gen(function* () {
    yield* (Actor.client(Twice)() as any).go() as Effect.Effect<unknown>
    yield* Effect.sleep("100 millis")
    return yield* (Actor.client(Hits)() as any).log() as Effect.Effect<ReadonlyArray<number>>
  }).pipe(Effect.provide(ShemProvider.host(hits as never, twice as never).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<ReadonlyArray<number>>)
  assert.deepEqual({ rt: rtLog, mem: memLog }, { rt: [2], mem: [2] })
}) as never)

// ---------------------------------------------------------------- ADV45-2, ADV45-3
// Pass 44 made a triggered request carry its argument as `JSON.parse(JSON.stringify(argument))` (host.ts
// `plan`), since it has no child Schema. But plain JSON is not the Schema's JSON: an `undefined` field
// (`Schema.UndefinedOr`, encoded as null) is dropped, so the callee's decode reports a missing key and the
// call is dropped (it runs on TestRuntime, which encodes the message through the
// callee's Schema); and a BigInt makes JSON.stringify throw, crashing the SENDER's turn (its own call ends
// interrupted, its other outputs lost), where TestRuntime runs it.
const Notes = Actor.define("adv45notes", {
  methods: { opt: { argument: { a: Schema.UndefinedOr(Schema.Number) } }, big: { argument: { n: Schema.BigInt } }, seen: { result: Schema.Array(Schema.String) } }
})
const notes = Actor.implement(Notes)({
  state: Schema.Array(Schema.String),
  methods: {
    opt: ({ state, argument }: any) => ({ state: [...state, `opt ${argument.a}`] }),
    big: ({ state, argument }: any) => ({ state: [...state, `big ${argument.n}`] }),
    seen: ({ state, succeed }: any) => [succeed(state)]
  },
  on: { start: () => ({ state: [] }) }
} as never)
const Sender = Actor.define("adv45sender", { methods: { opt: {}, big: {} } })
const sender = Actor.implement(Sender)({
  calls: { noteOpt: Call.one(Notes.methods.opt), noteBig: Call.one(Notes.methods.big) },
  methods: {
    opt: ({ request, trigger }: any) => [trigger.noteOpt({ a: undefined }, Actor.idFor(Notes)())],
    big: ({ request, trigger }: any) => [trigger.noteBig({ n: 5n }, Actor.idFor(Notes)())]
  }
} as never)
const triggered = (method: "opt" | "big") => Effect.gen(function* () {
  const rt = new TestRuntime().register(notes as never).register(sender as never)
  const rtGo = yield* Effect.exit((rt.messageClient(Sender as never, Actor.idFor(Sender)() as never) as any)({ _tag: method, argument: undefined }) as Effect.Effect<unknown>)
  rt.run()
  const rtSeen = yield* ((rt.messageClient(Notes as never, Actor.idFor(Notes)() as never) as any)({ _tag: "seen", argument: undefined }) as Effect.Effect<ReadonlyArray<string>>)
  const mem = yield* (Effect.gen(function* () {
    const go = yield* Effect.exit((Actor.client(Sender)() as any)[method]() as Effect.Effect<unknown>)
    yield* Effect.sleep("100 millis")
    return { go: go._tag, seen: yield* (Actor.client(Notes)() as any).seen() as Effect.Effect<ReadonlyArray<string>> }
  }).pipe(Effect.provide(ShemProvider.host(notes as never, sender as never).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<{ go: string; seen: ReadonlyArray<string> }>)
  return { rt: { go: rtGo._tag, seen: rtSeen }, mem }
})
const adv2 = check("ADV45-2 a triggered call with an undefined field runs on memory, as on TestRuntime", Effect.gen(function* () {
  const r = yield* triggered("opt")
  assert.deepEqual(r, { rt: { go: "Success", seen: ["opt undefined"] }, mem: { go: "Success", seen: ["opt undefined"] } })
}) as never)
const adv3 = check("ADV45-3 a triggered call with a BigInt argument runs on memory, as on TestRuntime, and does not crash its sender's turn", Effect.gen(function* () {
  const r = yield* triggered("big")
  assert.deepEqual(r, { rt: { go: "Success", seen: ["big 5"] }, mem: { go: "Success", seen: ["big 5"] } })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
  yield* adv3
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
