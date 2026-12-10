/**
 * Adversarial regressions, pass 4: each check is a bug an adversarial read
 * found (it failed before its fix; decision 186). Prints `ok - <name>` or `not ok - <name>`
 * per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Model, ShemProvider, Call } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV4-1
// Steering some prompt took is not given to later prompts (decision 185).
// `taken` moves only when a prompt ends, so a prompt that starts while the
// prompt that took the steering is still open reads it again from 0.
let steerNow: (() => void) | undefined
let aSecondStep: (() => void) | undefined
const stepsOfB: Array<ReadonlyArray<Model.Entry>> = []
const model1 = Model.scripted((a) => {
  const prompt = a.messages.filter((m) => m.role === "user" && !m.text.startsWith("[steering]")).at(-1)
  const text = prompt && prompt.role === "user" ? prompt.text : ""
  if (text === "A") {
    const step = a.messages.filter((m) => m.role === "assistant").length
    // A's first step: steering arrives while it runs; a tool call makes A take a second step
    if (step === 0) return Effect.as(Effect.andThen(Effect.sync(() => steerNow?.()), Effect.sleep("30 millis")), { text: "", calls: [{ id: "x", name: "nope", params: {} }] })
    // A's second step has taken the steering; B starts while it runs
    return Effect.as(Effect.andThen(Effect.sync(() => aSecondStep?.()), Effect.sleep("150 millis")), { text: "a" })
  }
  stepsOfB.push(a.messages)
  return { text: "b" }
})
const adv41 = check("ADV4-1 steering a prompt took does not join a prompt started after the take", Effect.gen(function* () {
  const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
  const ctx = yield* Effect.context<Actor.ClientRequirements<typeof Harness.Harness>>()
  steerNow = () => { steerNow = undefined; Effect.runFork(Effect.provide(h.steer.trigger({ text: "s1" }), ctx)) }
  let started!: () => void
  const secondTurn = new Promise<void>((r) => { started = r })
  aSecondStep = () => { aSecondStep = undefined; started() }
  const a = yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "A" })))
  yield* Effect.promise(() => secondTurn)
  yield* Ch.runDrain(h.prompt({ text: "B" }))
  const ra = (yield* Fiber.join(a)) as Harness.Reply
  assert.equal(ra.transcript.filter((e) => e.role === "user" && e.text === "[steering] s1").length, 1, "A took the steering")
  const seen = (stepsOfB[0] ?? []).filter((m) => m.role === "user" && m.text === "[steering] s1").length
  assert.equal(seen, 0, `B (started after A took s1) saw it ${seen} times: ${JSON.stringify(stepsOfB[0])}`)
}).pipe(Effect.provide(ShemProvider.host(Harness.loop()).pipe(Layer.provide(model1), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV4-2
// `Child.modes`: one mode at a time, the last entered. A request mode's
// `Opened` turn removes every other mode of its slot, including one entered
// after the request mode was (in a turn between: here the turn where another
// request, opened first, emits from its `start`), so the earlier mode wins.
const log2: Array<string> = []
const Hang2 = Fn.define("hang4", { argument: { tag: Schema.String } })
const hang2 = Fn.implement(Hang2)(({ tag }) => Effect.andThen(Effect.sync(() => { log2.push(`started ${tag}`) }), Effect.never)
  .pipe(Effect.onInterrupt(() => Effect.sync(() => { log2.push(`interrupted ${tag}`) }))))
const Machine = Actor.define("machine4", { methods: { go: {}, which: { result: Schema.String } } })
const machine = Actor.implement(Machine)({
  calls: { c: Call.one(Call.handled(Hang2, { emit: Schema.String, on: { start: ({ emit }) => [emit("ready")] } })) },
  modes: { a: Hang2, b: Schema.String },
  on: { emitted: { c: ({ enter }) => [enter("b", "data")] } },
  methods: {
    // c is opened first; its start emits, and the actor enters b (after a)
    go: ({ request, enter }) => [request.c({ tag: "c" }), enter("a", { tag: "a" })],
    which: ({ calls, mode, succeed }) => [succeed(mode?.mode ?? "none")]
  }
})
const adv42 = check("ADV4-2 a mode entered after a request mode, before it opens, is the mode", Effect.gen(function* () {
  const c = Actor.client(Machine)()
  yield* c.go()
  yield* Effect.sleep("30 millis")
  const mode = yield* c.which()
  const running = log2.filter((l) => l.startsWith("started ")).map((l) => l.slice(8)).filter((t) => !log2.includes(`interrupted ${t}`))
  assert.equal(mode, "b", `the active mode is ${mode}; requests running: ${JSON.stringify(running)}`)
  assert.deepEqual(running, ["c"], `requests running: ${JSON.stringify(running)}`)
}).pipe(Effect.provide(ShemProvider.host(machine).pipe(Layer.provideMerge(hang2), Layer.provideMerge(ShemProvider.memory)))))


// ---------------------------------------------------------------- ADV4-3
// The registry's dynamic `invoke` (for code without static types,
// such as an agent choosing a method by name) looks the method up as a
// property: a name Object has ("constructor", "toString") is found, and
// reading its Schemas throws, so the call dies instead of failing `Unknown`
// (Http.handler and Workspace.files already guard with `Object.hasOwn`).
const Plain3 = Actor.define("plain43", { methods: { get: { result: Schema.Number } } })
const plain3 = Actor.implement(Plain3)({ state: Schema.Number, methods: { get: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 7 }) } })
const adv43 = check("ADV4-3 registry invoke of a method named like an Object property fails Unknown", Effect.gen(function* () {
  const registry = yield* ShemProvider.registry
  assert.equal(yield* registry.invoke("plain43", null, "get", null), 7, "the registry works")
  for (const name of ["constructor", "toString"]) {
    const exit = yield* Effect.exit(registry.invoke("plain43", null, name, null))
    assert.ok(Exit.isFailure(exit) && String(exit.cause).includes("Unknown") && !String(exit.cause).includes("Die"), `${name}: ${String(exit)}`)
  }
}).pipe(Effect.provide(ShemProvider.host(plain3).pipe(Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV4-4
// A turn is atomic: an output that does not encode changes nothing, and its
// invocation ends as interrupted. A new state that does not encode through
// the state Schema (1.5 for a `Schema.Int`) is not checked by the turn: the
// turn commits (its caller hears success, the actor holds 1.5), and only
// saving the snapshot fails, after every wire, from then on. So the actor
// stops being durable: a restart brings back the state before that turn,
// and every later turn is lost with it (Golem, by contrast, drops the wire).
const Halver = Actor.define("halver44", { methods: { half: { result: Schema.Number }, bump: {}, get: { result: Schema.Number } } })
const halver = Actor.implement(Halver)({
  state: Schema.Int, methods: {
    half: ({ state, succeed }) => ({ state: state / 2, do: [succeed(state / 2)] }),
    bump: ({ state }) => ({ state: state + 10 }),
    get: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 3 }) }
})
const adv44 = check("ADV4-4 a turn whose new state does not encode changes nothing, and later turns stay durable", Effect.gen(function* () {
  const store = Layer.succeedContext(yield* Layer.build(ShemProvider.memoryStore))
  const boot = ShemProvider.host(halver).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(store))
  const before = yield* Effect.gen(function* () {
    const c = Actor.client(Halver)()
    const half = yield* Effect.exit(c.half())
    yield* c.bump()
    return { half, now: yield* c.get() }
  }).pipe(Effect.provide(boot))
  const after = yield* Actor.client(Halver)().get().pipe(Effect.provide(boot))
  assert.ok(Exit.isFailure(before.half) && after === before.now,
    `half (state 1.5 for an Int) answered ${String(before.half)}; the state was ${before.now} before the restart and ${after} after it`)
}).pipe(Effect.scoped))

Effect.runPromise(Effect.gen(function* () {
  yield* adv41
  yield* adv42
  yield* adv43
  yield* adv44
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
