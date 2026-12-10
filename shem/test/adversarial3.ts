/**
 * Adversarial regressions, pass 3: each check is a bug an adversarial read
 * found (it failed before its fix; decision 185). Prints `ok - <name>` or `not ok - <name>`
 * per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Http, Idempotency, Model, ShemProvider, Workspace, Call } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})
void Schema

// ---------------------------------------------------------------- ADV3-1
// Steering a prompt took survives when another open prompt, which took none
// of it, ends last: the trim counts only the last prompt's steering, so the
// steering prompt A took joins prompt C's first step a second time.
const stepsOfC: Array<ReadonlyArray<Model.Entry>> = []
let steerNow: (() => void) | undefined
const model1 = Model.scripted((a) => {
  const prompt = a.messages.filter((m) => m.role === "user" && !m.text.startsWith("[steering]")).at(-1)
  const text = prompt && prompt.role === "user" ? prompt.text : ""
  if (text === "B") return Effect.as(Effect.sleep("200 millis"), { text: "b" })
  if (text === "A") {
    const step = a.messages.filter((m) => m.role === "assistant").length
    // A's first step: steering arrives while it runs; it asks for a tool, so A takes a second step
    if (step === 0) return Effect.as(Effect.andThen(Effect.sync(() => steerNow?.()), Effect.sleep("30 millis")), { text: "", calls: [{ id: "x", name: "nope", params: {} }] })
    return { text: "a" }
  }
  stepsOfC.push(a.messages)
  return { text: "c" }
})
const adv31 = check("ADV3-1 steering one prompt took does not join a later prompt again", Effect.gen(function* () {
  const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
  const ctx = yield* Effect.context<Actor.ClientRequirements<typeof Harness.Harness>>()
  steerNow = () => { steerNow = undefined; Effect.runFork(Effect.provide(h.steer.trigger({ text: "s1" }), ctx)) }
  const b = yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "B" })))
  yield* Effect.sleep("10 millis")
  const a = (yield* Ch.runDrain(h.prompt({ text: "A" }))) as Harness.Reply
  assert.equal(a.transcript.filter((e) => e.role === "user" && e.text === "[steering] s1").length, 1, "A took the steering")
  yield* Fiber.join(b) // B ends last, having taken no steering
  yield* Ch.runDrain(h.prompt({ text: "C" }))
  const all = (stepsOfC[0] ?? []).filter((m) => m.role === "user" && m.text === "[steering] s1").length
  // once in the history (A's transcript); a second time means it joined C's step again
  assert.equal(all, 1, `C's first step saw the steering ${all} times: ${JSON.stringify(stepsOfC[0])}`)
}).pipe(Effect.provide(ShemProvider.host(Harness.loop()).pipe(Layer.provide(model1), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV3-2
// `Child.modes`: one mode at a time, the last entered. A request mode
// entered before a data mode in the same turn opens after the turn, and its
// `Opened` replaces the slot's other modes: the data mode entered last is
// removed and the request mode entered first runs.
const log2: Array<string> = []
const Hang2 = Fn.define("hang3", { argument: { tag: Schema.String } })
const hang2 = Fn.implement(Hang2)(({ tag }) => Effect.andThen(Effect.sync(() => { log2.push(`started ${tag}`) }), Effect.never)
  .pipe(Effect.onInterrupt(() => Effect.sync(() => { log2.push(`interrupted ${tag}`) }))))
const Machine = Actor.define("machine3", { methods: { go: {}, which: { result: Schema.String } } })
const machine = Actor.implement(Machine)({
  modes: { a: Hang2, b: Schema.String },
  methods: {
    go: ({ enter }) => [enter("a", { tag: "a" }), enter("b", "data")],
    which: ({ calls, mode, succeed }) => [succeed(mode?.mode ?? "none")]
  }
})
const adv32 = check("ADV3-2 a data mode entered after a request mode in the same turn is the mode", Effect.gen(function* () {
  const c = Actor.client(Machine)()
  yield* c.go()
  yield* Effect.sleep("30 millis")
  const mode = yield* c.which()
  const running = log2.filter((l) => l.startsWith("started ")).map((l) => l.slice(8)).filter((t) => !log2.includes(`interrupted ${t}`))
  assert.equal(mode, "b", `the active mode is ${mode}; requests running: ${JSON.stringify(running)}`)
  assert.deepEqual(running, [], `requests running: ${JSON.stringify(running)}`)
}).pipe(Effect.provide(ShemProvider.host(machine).pipe(Layer.provideMerge(hang2), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV3-3
// An id that names no actor (neither an argument key nor a created one) fails
// on the memory provider; on Effect Cluster the entity starts an actor at
// that key with no constructor argument, so the call succeeds.
const Plain = Actor.define("plain3", { methods: { get: { result: Schema.Number } } })
const plain = Actor.implement(Plain)({ state: Schema.Number, methods: { get: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 7 }) } })
const ghost = Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Actor.fromId(Plain)({ actor: "plain3", key: "bogus" }).get(), "1 second"))
  return exit
})
const adv33 = check("ADV3-3 Cluster: an id that names no actor fails, as on memory (memory half; the Cluster half is in code/shem-cluster)", Effect.gen(function* () {
  const onMemory = yield* (ghost.pipe(Effect.provide(ShemProvider.host(plain).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<Exit.Exit<number, unknown>>)
  assert.ok(Exit.isFailure(onMemory), `memory: ${String(onMemory)}`)
}))

// ---------------------------------------------------------------- ADV3-4
// An actor for an argument whose `on.start` throws: on memory it does not exist and its
// call fails; on Cluster the throw escapes the entity's
// handler and the caller waits for ever.
const Frag = Actor.define("frag4", { make: { start: Schema.Number }, methods: { get: { result: Schema.Number } } })
const frag = Actor.implement(Frag)({
  state: Schema.Number,
  methods: { get: ({ state, succeed }) => [succeed(state)] },
  on: { start: ({ argument }) => { if (argument.start < 0) throw new Error("negative start"); return { state: argument.start } } }
})
const fragCall = Effect.exit(Effect.timeout(Actor.client(Frag)({ start: -1 }).get(), "1 second"))
const adv34 = check("ADV3-4 Cluster: a call to an actor whose start throws fails, as on memory (memory half; the Cluster half is in code/shem-cluster)", Effect.gen(function* () {
  const onMemory = yield* (fragCall.pipe(Effect.provide(ShemProvider.host(frag).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<Exit.Exit<number, unknown>>)
  assert.ok(Exit.isFailure(onMemory) && !String(onMemory).includes("Timeout"), `memory: ${String(onMemory)}`)
}))

// ---------------------------------------------------------------- ADV3-5
// A one-turn method retried with the same idempotency key (an HTTP retry
// whose first answer was lost) makes its request again with the same key
// and the same handle. The second `Opened` replaces the first request (same
// slot, same key), and ending the first by its handle ends the second: the
// second request's call is interrupted, and its slot waits for ever.
let slowRuns = 0
const Slow5 = Fn.define("slow5", { result: Schema.Number })
const slow5 = Fn.implement(Slow5)(() => Effect.as(Effect.andThen(Effect.sync(() => { slowRuns++ }), Effect.sleep("40 millis")), 1))
const Kick = Actor.define("kick5", { methods: { go: {}, done: { result: Schema.Number }, busy: { result: Schema.Boolean } } })
const kick = Actor.implement(Kick)({
  state: Schema.Number, calls: { slow: Call.one(Slow5) },
  on: { start: () => ({ state: 0 }), response: { slow: ({ state }) => ({ state: state + 1 }) } },
  methods: {
    go: ({ request }) => [request.slow()],
    done: ({ state, succeed }) => [succeed(state)],
    busy: ({ calls, succeed }) => [succeed(calls.slow !== undefined)]
  }
})
const adv35 = check("ADV3-5 a one-turn method retried with the same key still finishes its request", Effect.gen(function* () {
  const c = Actor.client(Kick)()
  yield* Idempotency.withIdempotencyKey(c.go(), "same")
  yield* Effect.sleep("5 millis")
  yield* Idempotency.withIdempotencyKey(c.go(), "same")   // the retry
  yield* Effect.sleep("200 millis")
  const done = yield* c.done(), busy = yield* c.busy()
  assert.ok(done >= 1 && !busy, `requests done: ${done}; the slot still busy: ${busy}; the function ran ${slowRuns} times`)
}).pipe(Effect.provide(ShemProvider.host(kick).pipe(Layer.provide(slow5), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV3-6
// `compact` replaces the history with the summary when its model step
// answers. A prompt that ends while compaction runs adds its exchange to the
// history, and the summary (of the history before it) then overwrites it:
// the exchange is lost from the conversation.
const model6 = Model.scripted((a) => a.system.startsWith("Summarize")
  ? Effect.as(Effect.sleep("100 millis"), { text: "SUMMARY" })
  : { text: "answered" })
const adv36 = check("ADV3-6 a prompt that ends while compaction runs stays in the history", Effect.gen(function* () {
  const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
  yield* Ch.runDrain(h.prompt({ text: "before" }))
  const compacting = yield* Effect.forkChild(h.compact())
  yield* Effect.sleep("20 millis")
  yield* Ch.runDrain(h.prompt({ text: "during" }))
  yield* Fiber.join(compacting)
  const history = yield* h.history()
  assert.ok(history.some((e) => e.role === "user" && e.text === "during"), `the history after compaction: ${JSON.stringify(history)}`)
}).pipe(Effect.provide(ShemProvider.host(Harness.loop()).pipe(Layer.provide(model6), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV3-7
// Decision 182 respells a harness's tool bindings canonically, so they reach
// the actor `Actor.fromId` reaches; the harness's workspace id, constructor
// data too (it may come over HTTP), is used as spelled. Http respells the
// harness's own argument key, not the workspace key inside it: the harness
// writes to a second workspace actor at the non-canonical key.
const model7 = Model.scripted((a) => a.messages.some((m) => m.role === "tool")
  ? { text: "done" }
  : { text: "", calls: [{ id: "w1", name: "write", params: { path: "n.md", content: "hi" } }] })
const adv37 = check("ADV3-7 a harness's workspace id from outside reaches the workspace Actor.client reaches", Effect.gen(function* () {
  const handle = yield* Http.handler(Harness.Harness, Workspace.Workspace)
  const make = { instructions: "x", workspace: { actor: "workspace", key: 'arg:{ "name": "w7" }' } }
  const r = yield* Effect.promise(() => handle(new Request(`http://x/harness/${encodeURIComponent("arg:" + JSON.stringify(make))}/prompt`, { method: "POST", body: JSON.stringify({ text: "write it" }) })))
  const body = yield* Effect.promise(() => r.text())
  assert.ok(body.includes('"result"'), `the prompt: ${r.status} ${body}`)
  const ws = Actor.client(Workspace.Workspace)({ name: "w7" })
  const read = yield* Effect.exit(ws.read({ path: "n.md" }))
  assert.ok(Exit.isSuccess(read) && read.value === "hi", `the workspace Actor.client reaches: ${String(read)}`)
}).pipe(Effect.provide(Layer.mergeAll(ShemProvider.host(Harness.loop()).pipe(Layer.provide(model7)), ShemProvider.host(Workspace.files)).pipe(Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV3-8
// A triggered request has no child, so its argument is not encoded through a
// Schema: a method taking nothing got `undefined`, which the callee's void
// argument (null in JSON) did not decode, and the request was dropped.
const Tick = Actor.define("tick8", { methods: { kick: {}, tick: {}, count: { result: Schema.Number } } })
const tick = Actor.implement(Tick)({
  state: Schema.Number, calls: { selfTick: Call.one(Tick.methods.tick) }, methods: {
    kick: ({ request, trigger }) => [trigger.selfTick(undefined, Actor.idFor(Tick)())],
    tick: ({ state }) => ({ state: state + 1 }),
    count: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }) }
})
const adv38 = check("ADV3-8 a triggered request to a method that takes nothing arrives", Effect.gen(function* () {
  const c = Actor.client(Tick)()
  yield* c.kick()
  yield* Effect.sleep("50 millis")
  assert.equal(yield* c.count(), 1, "the triggered tick never arrived")
}).pipe(Effect.provide(ShemProvider.host(tick).pipe(Layer.provideMerge(ShemProvider.memory)))))

Effect.runPromise(Effect.gen(function* () {
  yield* adv31
  yield* adv32
  yield* adv33
  yield* adv34
  yield* adv35
  yield* adv36
  yield* adv37
  yield* adv38
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
