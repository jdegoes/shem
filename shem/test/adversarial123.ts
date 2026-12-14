/**
 * Adversarial checks, pass 123: parity for the Cluster finding (shem-cluster/test/adversarial123.ts). On Effect Cluster
 * an actor whose runner stopped after it saved a turn and before that turn's sends reached the cluster sent them again
 * only when something else reached it: a triggered request it sent was lost, and a receipt it answered waited for
 * ever. On SQLite, which the guide's "hosting an actor type resumes its pending work" describes, both arrive: the
 * provider stops (its Layer's scope closes) right after the sender's turn is saved, a new provider over the same store
 * hosts the types, and the sender is never used again. Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero. ADV123-2: the same for a call triggered at a time (`triggerAt(at)`), which Cluster answered before saving it.
 */
import { Effect, Exit, Layer, Schema, Scope } from "effect"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Call, Invocation, ShemProvider } from "../src/shem/index.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: () => Promise<void>) => body().then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })

const Note = Actor.define("adv123note", { make: { r: Schema.String }, methods: { note: { argument: { n: Schema.Number } }, get: { result: Schema.Number } } })
const note = Actor.implement(Note)({
  state: Schema.Number, methods: { note: ({ state, argument }) => ({ state: state + argument.n }), get: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) }
})
const Poker = Actor.define("adv123poker", { make: { r: Schema.String }, methods: { poke: { argument: { n: Schema.Number } } } })
const poker = Actor.implement(Poker)({
  calls: { note: Call.one(Note.methods.note) },
  methods: { poke: ({ argument, request, trigger }) => [trigger.note({ n: argument.n }, Actor.idFor(Note)({ r: "n" }))] }
})
const Counter = Actor.define("adv123counter", { make: { r: Schema.String }, methods: { add: { argument: { by: Schema.Number }, result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number, methods: { add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }) },
  on: { start: () => ({ state: 0 }) }
})

/** Two providers over one SQLite store, one after the other: `first` on the first, which then stops; `then` on the next. */
const twice = <A, B>(first: Effect.Effect<A, unknown, any>, then: (a: A) => Effect.Effect<B, unknown, any>) => Effect.runPromise(Effect.gen(function* () {
  const dir = tempDir(join(tmpdir(), "shem-adv123-"))
  const storeScope = yield* Scope.make()
  const store = yield* Layer.buildWithScope(ShemProvider.sqliteStore(join(dir, "shem.db")), storeScope)
  const env = ShemProvider.host(note, poker, counter).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeedContext(store)))
  const run = <X>(e: Effect.Effect<X, unknown, any>) => Effect.gen(function* () {
    const scope = yield* Scope.make()
    const ctx = yield* Layer.buildWithScope(env as unknown as Layer.Layer<never>, scope)
    const x = yield* Effect.exit(Effect.provide(e, ctx) as Effect.Effect<X, unknown>)
    yield* Scope.close(scope, Exit.void)
    return yield* x
  })
  const a = yield* run(first)
  const b = yield* run(then(a))
  yield* Scope.close(storeScope, Exit.void)
  rmSync(dir, { recursive: true, force: true })
  return b
}) as Effect.Effect<B, unknown>)

await check("ADV123-1 SQLite: a triggered request a triggered actor sent arrives after its provider stops, the sender never used again", async () => {
  const held = await twice(
    Actor.client(Poker)({ r: "p" }).poke.trigger({ n: 7 }),
    () => Effect.gen(function* () {
      let n = -1
      for (let i = 0; i < 20 && n !== 7; i++) { yield* Effect.sleep("50 millis"); n = yield* Actor.client(Note)({ r: "n" }).get() }
      return n
    }))
  if (held !== 7) throw new Error(`the note holds ${held}`)
})

await check("ADV123-1 SQLite: a receipt ends after its provider stops right after submit answers", async () => {
  const ended = await twice(
    Actor.client(Counter)({ r: "s" }).add.submit({ by: 5 }),
    (receipt) => Effect.timeout(Effect.flatMap(Invocation.attach(Counter)(receipt), (call) => call), "5 seconds"))
  if (ended !== 5) throw new Error(`the receipt ended with ${ended}`)
})

await check("ADV123-2 SQLite: a call triggered at a time acknowledged right before its provider stops is applied after", async () => {
  const held = await twice(
    Actor.client(Note)({ r: "sched" }).note.triggerAt(new Date(Date.now() + 300), { n: 3 }),
    () => Effect.gen(function* () {
      let n = -1
      for (let i = 0; i < 40 && n !== 3; i++) { yield* Effect.sleep("50 millis"); n = yield* Actor.client(Note)({ r: "sched" }).get() }
      return n
    }))
  if (held !== 3) throw new Error(`the note holds ${held}`)
})

if (failed) process.exitCode = 1
