/**
 * Adversarial regressions, pass 2: each check is a bug an adversarial read
 * found (it failed before its fix; decision 184). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Model, ShemProvider, Workspace, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV2-1
// A provider that goes (a restart in one process, as the durability tests
// do) stops its timers, but not the function calls it started: when one
// answers, the old system delivers it to its stale host and saves that
// host's snapshot over the new provider's.
let gate: (() => void) | undefined
let slowCalls = 0
const Slow = Fn.define("slow1", { result: Schema.Number })
const slow = Fn.implement(Slow)(() => {
  const n = ++slowCalls
  return n === 1 ? Effect.as(Effect.callback<void>((resume) => { gate = () => resume(Effect.void) }), 1) : Effect.succeed(1)
})
const Acc = Actor.define("acc", { methods: { go: {}, add: { argument: { by: Schema.Number } }, get: { result: Schema.Number } } })
const acc = Actor.implement(Acc)({
  state: Schema.Number, calls: { slow: Call.one(Slow) },
  on: { start: () => ({ state: 0 }), response: { slow: ({ state, response }) => ({ state: state + (Exit.isSuccess(response) ? response.value : 0) }) } },
  methods: {
    go: ({ request }) => [request.slow()],
    add: ({ state, argument }) => ({ state: state + argument.by }),
    get: ({ state, succeed }) => [succeed(state)]
  }
})
const adv21 = check("ADV2-1 a provider that went does not overwrite the store when a call it started answers", Effect.gen(function* () {
  const saved = new Map<string, string>()
  let clients: string | undefined
  const store = Layer.succeed(ShemProvider.Store, {
    save: (id: string, snap: string) => Effect.sync(() => { saved.set(id, snap) }), load: (id: string) => saved.get(id), ids: () => [...saved.keys()],
    saveClients: (json: string) => Effect.sync(() => { clients = json }), loadClients: () => clients
  })
  const boot = () => ShemProvider.host(acc).pipe(Layer.provide(slow), Layer.provideMerge(ShemProvider.persistent), Layer.provide(store))
  // process 1: the call to `slow` is in flight when the provider goes
  yield* Effect.gen(function* () {
    yield* Actor.client(Acc)().go()
    yield* Effect.sleep("20 millis")
  }).pipe(Effect.provide(boot()))
  // process 2: recovery re-sends the call (it answers at once); then more work
  yield* Effect.gen(function* () {
    const c = Actor.client(Acc)()
    yield* Effect.sleep("20 millis")
    yield* c.add({ by: 10 })
    assert.equal(yield* c.get(), 11)
  }).pipe(Effect.provide(boot()))
  // the first process's call answers now
  gate?.()
  yield* Effect.sleep("30 millis")
  // process 3
  const v = yield* Effect.gen(function* () { return yield* Actor.client(Acc)().get() }).pipe(Effect.provide(boot()))
  assert.equal(v, 11, "the store holds the state of the provider that went")
}))

// ---------------------------------------------------------------- ADV2-2
// The memory provider now delivers a created actor's `init` inside its
// creator's turn: a creation whose Start creates the next one recurses on
// the stack, where it used to queue.
let reached = false
const Link = Actor.define("link", { make: { n: Schema.Number }, methods: { n: { result: Schema.Number } } })
const LinkC: any = Actor.create(Link)
const link = Actor.implement(Link)({
  state: Schema.Number,
  calls: { next: Call.one(LinkC) } as any,
  on: { start: ({ argument, request }: any) => { if (argument.n === 0) reached = true; return { state: argument.n, do: argument.n > 0 ? [request.next({ n: argument.n - 1 })] : [] } } } as any,
  methods: { n: ({ state, succeed }: any) => [succeed(state)] }
} as any)
const adv22 = check("ADV2-2 a chain of 2000 actors, each created by the one before, is created", Effect.gen(function* () {
  const exit = yield* Effect.exit(Actor.create(Link)({ n: 2000 }))
  yield* Effect.sleep("50 millis")
  assert.ok(Exit.isSuccess(exit), `the first creation failed: ${Exit.isFailure(exit) ? String(exit.cause).slice(0, 200) : ""}`)
  assert.ok(reached, "the last actor of the chain was never created")
}).pipe(Effect.provide((ShemProvider.host(link as any) as any).pipe(Layer.provideMerge(ShemProvider.memory))) as any))

// ---------------------------------------------------------------- ADV2-3
// `Child.modes`: one mode at a time. Entering two request modes in one turn
// leaves both requests running.
const log: Array<string> = []
const Hang = Fn.define("hang2", { argument: { tag: Schema.String } })
const hang = Fn.implement(Hang)(({ tag }) => Effect.andThen(Effect.sync(() => { log.push(`started ${tag}`) }), Effect.never)
  .pipe(Effect.onInterrupt(() => Effect.sync(() => { log.push(`interrupted ${tag}`) }))))
const Moody = Actor.define("moody", { methods: { run: { result: Schema.Number } } })
const moody = Actor.implement(Moody)({
  methods: {
    run: Method.implement(Moody.methods.run)({
      modes: { a: Hang, b: Hang },
      on: { start: ({ enter }) => [enter("a", { tag: "a" }), enter("b", { tag: "b" })] }
    })
  }
})
const adv23 = check("ADV2-3 entering a second mode in the same turn leaves only that mode's request running", Effect.gen(function* () {
  const c = Actor.client(Moody)()
  yield* Effect.forkChild(c.run())
  yield* Effect.sleep("50 millis")
  const started = log.filter((l) => l.startsWith("started ")).map((l) => l.slice(8))
  const stopped = log.filter((l) => l.startsWith("interrupted ")).map((l) => l.slice(12))
  assert.deepEqual(started.filter((t) => !stopped.includes(t)), ["b"], `running: ${JSON.stringify(log)}`)
}).pipe(Effect.provide(ShemProvider.host(moody).pipe(Layer.provideMerge(hang), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV2-4
// `Workspace.files` keeps files in a plain object: a path named like an
// Object.prototype member reads that member.
const adv24 = check("ADV2-4 Workspace.files: reading a missing file named \"constructor\" fails with not found", Effect.gen(function* () {
  const ws = yield* Actor.create(Workspace.Workspace)({ name: "w" })
  const exit = yield* Effect.exit(ws.read({ path: "constructor" }))
  assert.ok(Exit.isFailure(exit) && Exit.findErrorOption(exit)._tag === "Some", `read: ${String(exit)}`)
  const edited = yield* Effect.exit(ws.edit({ path: "toString", old: "a", new: "b" }))
  assert.ok(Exit.isFailure(edited) && Exit.findErrorOption(edited)._tag === "Some", `edit: ${String(edited)}`)
}).pipe(Effect.provide(ShemProvider.host(Workspace.files).pipe(Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV2-5
// What a created actor (or one created on first use)'s Start requests waits in the memory
// provider's queue: `create` and `ensure` start the actor but never drain
// the queue, so its first requests go out only when some unrelated call
// drains it.
let noted = 0
const Note = Fn.define("note5", {})
const note = Fn.implement(Note)(() => Effect.sync(() => { noted++ }))
const Starter = Actor.define("starter5", { make: { x: Schema.Number }, methods: { ping: {} } })
const starter = Actor.implement(Starter)({
  calls: { n: Call.one(Note) },
  on: { start: ({ request }) => [request.n()] },
  methods: { ping: () => [] }
})
const adv25 = check("ADV2-5 a created actor's Start requests go out without another call", Effect.gen(function* () {
  yield* Actor.create(Starter)({ x: 1 })
  yield* Effect.sleep("50 millis")
  assert.equal(noted, 1, "the function the created actor's Start called never ran")
}).pipe(Effect.provide(ShemProvider.host(starter).pipe(Layer.provide(note), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV2-6
// `steer` "joins the next model step". Steering given during a prompt's last
// step (which no step took) is cleared when that prompt ends, so it never
// joins any step.
const firstStepOfTwo: Array<ReadonlyArray<Model.Entry>> = []
let inFirst: (() => void) | undefined
const model6 = Model.scripted((a) => {
  const prompt = a.messages.filter((m) => m.role === "user" && !m.text.startsWith("[steering]")).at(-1)
  if (prompt && prompt.role === "user" && prompt.text === "one")
    return Effect.as(Effect.andThen(Effect.sync(() => inFirst?.()), Effect.sleep("40 millis")), { text: "first" })
  firstStepOfTwo.push(a.messages)
  return { text: "second" }
})
const adv26 = check("ADV2-6 steering no step took joins the next prompt's first step", Effect.gen(function* () {
  const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
  const ctx = yield* Effect.context<Actor.ClientRequirements<typeof Harness.Harness>>()
  inFirst = () => { inFirst = undefined; Effect.runFork(Effect.provide(h.steer.trigger({ text: "be brief" }), ctx)) }
  yield* Ch.runDrain(h.prompt({ text: "one" }))
  yield* Ch.runDrain(h.prompt({ text: "two" }))
  const steering = (firstStepOfTwo[0] ?? []).filter((m) => m.role === "user" && m.text === "[steering] be brief")
  assert.equal(steering.length, 1, `the next prompt's first step: ${JSON.stringify(firstStepOfTwo[0])}`)
}).pipe(Effect.provide(ShemProvider.host(Harness.loop()).pipe(Layer.provide(model6), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV2-7
// The memory provider delivers a created actor's `init` inside its creator's
// turn, so a created actor whose `on.start` throws throws inside the creator's
// turn: the creator's turn stops half done, its creation never completes,
// and its invocation never ends (when the init was queued, the throw was
// the created actor's own defect).
const Fragile = Actor.define("fragile7", { make: { start: Schema.Number }, methods: { get: { result: Schema.Number } } })
const fragile = Actor.implement(Fragile)({
  state: Schema.Number,
  methods: { get: ({ state, succeed }) => [succeed(state)] },
  on: { start: ({ argument }) => { if (argument.start < 0) throw new Error("negative start"); return { state: argument.start } } }
})
const Maker7 = Actor.define("maker7", { methods: { make: { result: Schema.String } } })
const maker7 = Actor.implement(Maker7)({
  methods: {
    make: Method.implement(Maker7.methods.make)({
      calls: { c: Call.one(Actor.create(Fragile)) },
      on: {
        start: ({ request }) => [request.c({ start: -1 })],
        response: { c: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? "created" : "not created")] }
      }
    })
  }
})
const adv27 = check("ADV2-7 a created actor whose start throws does not stop its creator's invocation", Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Actor.client(Maker7)().make(), "500 millis"))
  assert.ok(Exit.isSuccess(exit) || Exit.hasInterrupts(exit) && !String(exit).includes("Timeout"), `the creator's invocation: ${String(exit).slice(0, 300)}`)
}).pipe(Effect.provide(ShemProvider.host(maker7, fragile).pipe(Layer.provideMerge(ShemProvider.memory)))))

Effect.runPromise(Effect.gen(function* () {
  yield* adv21
  yield* adv22
  yield* adv23
  yield* adv24
  yield* adv25
  yield* adv26
  yield* adv27
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
