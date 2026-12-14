// Durability: actor state is snapshotted (each node's state through its
// Schema) after every turn into a Store; a new provider over the same store
// (a restart) restores actors on first use. In memory and in SQLite.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Harness, Model, ShemProvider, Workspace } from "../src/shem/index.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"
import { tempDir } from "./temp.js"

const ok = (name: string) => console.log(`ok - ${name}`)

const Counter = Actor.define("counter", { make: { start: Schema.Number }, methods: { add: { argument: { by: Schema.Number }, result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: { add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }) },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
// A non-JSON constructor and state (Dates) survive the wire, the store and a restart.
const Stamp = Actor.define("stamp", { make: { at: Schema.Date }, methods: { bump: { result: Schema.Date } } })
const stamp = Actor.implement(Stamp)({
  state: Schema.Date,
  methods: { bump: ({ state, succeed }) => { const next = new Date(state.getTime() + 1000); return { state: next, do: [succeed(next)] } } },
  on: { start: ({ argument: { at } }) => ({ state: at }) }
})
const model = Model.scripted((a) => ({ text: `seen ${a.messages.length}` }))
const app = Layer.mergeAll(
  ShemProvider.host(counter),
  ShemProvider.host(stamp),
  ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer)),
  ShemProvider.host(Harness.loop()).pipe(Layer.provide(model))
)
/** One "process": a fresh provider over the given store. */
const boot = (store: Layer.Layer<ShemProvider.Store>) => app.pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(store))

const scenario = (label: string, store: Layer.Layer<ShemProvider.Store>) => Effect.gen(function* () {
  // Run 1: build up state.
  const ids = yield* Effect.gen(function* () {
    const c = Actor.client(Counter)({ start: 0 })
    yield* c.add({ by: 5 })
    const st = Actor.client(Stamp)({ at: new Date(5000) })
    assert.equal((yield* st.bump()).getTime(), 6000)
    const ws = yield* Actor.create(Workspace.Workspace)({ name: "w" })
    const h = yield* Actor.create(Harness.Harness)({ instructions: "Answer.", workspace: Actor.idOf(ws) })
    yield* Ch.runDrain(h.prompt({ text: "hello" }))
    // (due after the restart: set last, so that the rest of this run, slow on a loaded machine, does not pass its time)
    const due = Date.now() + 400
    yield* c.add.triggerAt(new Date(due), { by: 100 })
    return { harness: Actor.idOf(h), due }
  }).pipe(Effect.provide(boot(store)))

  // Run 2: a new provider (a restart); the actors come back from the store.
  yield* Effect.gen(function* () {
    const c = Actor.client(Counter)({ start: 0 })
    const first = yield* c.add({ by: 1 })
    // (the control, judged only while it is not yet due: a loaded machine can take past its time to restart)
    if (Date.now() < ids.due) assert.equal(first, 6)
    else assert.ok(first === 6 || first === 106, `the counter after the restart: ${first}`)
    const st = Actor.client(Stamp)({ at: new Date(5000) })
    const bumped = yield* st.bump()
    assert.ok(bumped instanceof Date && bumped.getTime() === 7000)
    const h = Actor.fromId(Harness.Harness)(ids.harness)
    const history = yield* h.history()
    assert.deepEqual(history.map((e) => e.role), ["user", "assistant"])
    yield* Ch.runDrain(h.prompt({ text: "again" }))
    assert.equal((yield* h.history()).length, 4)
    // the timer set before the restart fires in the new process
    let v = 0
    for (const until = Date.now() + 10_000; v !== 106 && Date.now() < until;) { yield* Effect.sleep(10); v = yield* c.add({ by: 0 }) }
    assert.equal(v, 106, "the timer set before the restart did not fire in 10 s")
  }).pipe(Effect.provide(boot(store)))
  ok(`${label}: actors (a counter, a harness's conversation) and timers survive a restart`)
})

// One store instance shared by both runs (memory), or a SQLite file.
const shared = <A>(l: Layer.Layer<A>) => Effect.map(Layer.build(l), (ctx) => Layer.succeedContext(ctx))
const program = Effect.scoped(Effect.gen(function* () {
  yield* scenario("D1 memory store", yield* shared(ShemProvider.memoryStore))
  const file = join(tempDir(join(tmpdir(), "shem-")), "shem.db")
  yield* scenario("D2 SQLite store", ShemProvider.sqliteStore(file))
}))
Effect.runPromise(program).catch((e) => { console.error(e); process.exit(1) })
