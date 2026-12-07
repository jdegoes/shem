/**
 * Robustness: what happens at the edges (crashing handlers, values that do
 * not encode as they are, far-off timers, keys spelled differently, HTTP
 * clients that go away). Each case was a defect found by a cold read.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import type * as Pull from "effect/Pull"
import { Actor, Child, Fn, Harness, Http, Idempotency, Model, ShemProvider, Timer, Workspace } from "shem"
import { canonicalKey } from "shem/provider"

const ok = (name: string) => console.log(`ok - ${name}`)
const DAY = 24 * 3600 * 1000

const Boom = Actor.define("boom", { methods: { go: { result: Schema.Number }, poke: {}, ok: { result: Schema.Number } } })
const boom = Actor.implement(Boom)({
  methods: {
    go: () => { throw new Error("handler bug") },
    poke: () => { throw new Error("poke bug") },
    ok: ({ succeed }) => [succeed(7)]
  }
})
const Front = Actor.define("front", { methods: { relay: { result: Schema.Number } } })
const front = Actor.implement(Front)({
  methods: {
    relay: Child.invocation(Front.methods.relay, {
      children: { go: Child.one(Boom.methods.go) },
      on: {
        start: ({ client }) => [client(Actor.upsert(Boom)()).go()],
        done: { go: ({ input, succeed }) => [succeed(input.ok ? input.result : input.interrupted ? -1 : -2)] }
      }
    })
  }
})
const Cnt = Actor.define("cnt", {
  make: { start: Schema.Number },
  methods: { add: { argument: { by: Schema.Number } }, get: { result: Schema.Number }, feed: { receives: Schema.String, result: Schema.Number } }
})
const cnt = Actor.implement(Cnt)({
  state: Schema.Number,
  init: ({ start }) => start,
  methods: {
    add: ({ state, argument }) => ({ state: state + argument.by }),
    get: ({ state, succeed }) => [succeed(state)],
    feed: Child.invocation(Cnt.methods.feed, {
      state: Schema.Number, init: () => 0,
      on: { received: ({ state, input, succeed }) => input.value === "." ? [succeed(state)] : { state: state + 1 } }
    })
  }
})
const Rec = Actor.define("rec", { make: Schema.Record(Schema.String, Schema.Number), methods: { id: { result: Schema.String } } })
const rec = Actor.implement(Rec)({ methods: { id: ({ self, succeed }) => [succeed(self.key)] } })
const T = Actor.define("t", { methods: { tick: { yields: Schema.Number }, wait: { result: Schema.Number }, open: { result: Schema.Number } } })
const t = Actor.implement(T)({
  methods: {
    tick: Child.invocation(T.methods.tick, { on: { start: ({ emit }) => [emit(1)] } }),   // never ends
    wait: Child.invocation(T.methods.wait, {}),                                           // never ends
    open: ({ serving, succeed }) => [succeed(Object.keys(serving.tick).length + Object.keys(serving.wait).length)]
  }
})
const Note = Fn.define("note", { argument: { text: Schema.String } })
const noted: Array<string> = []
const noteImpl = Fn.implement(Note)(() => Effect.map(Effect.service(Idempotency.IdempotencyKey), (k) => { noted.push(k ?? "none") }))
const Quitter = Actor.define("quitter", { methods: { quit: { result: Schema.Number }, ok: { result: Schema.Number } } })
const quitter = Actor.implement(Quitter)({
  methods: { quit: ({ caller, interrupt }) => [interrupt(caller)], ok: ({ succeed }) => [succeed(1)] }
})
// An actor that starts itself: its own `on.start` runs when it is created (a recurring schedule)
const SelfTicker = Actor.define("selfticker", { make: { every: Schema.Number }, methods: { ticks: { result: Schema.Number } } })
const selfTicker = Actor.implement(SelfTicker)({
  state: Schema.Struct({ every: Schema.Number, ticks: Schema.Number }),
  init: ({ every }) => ({ every, ticks: 0 }),
  children: { wait: Child.one(Timer.Sleep) },
  on: {
    start: ({ state, client }) => [client(Timer.Sleep)({ millis: state.every })],
    done: { wait: ({ state, client }) => ({ state: { ...state, ticks: state.ticks + 1 }, do: [client(Timer.Sleep)({ millis: state.every })] }) }
  },
  methods: { ticks: ({ state, succeed }) => [succeed(state.ticks)] }
})
// ...and its linked children open with it
const Watched = Actor.define("watched", { methods: { kids: { result: Schema.Array(Schema.String) } } })
const watched = Actor.implement(Watched)({
  children: { t: Child.linked(Timer.Sleep) },
  startWith: { t: () => ({ millis: 60_000 }) },
  methods: { kids: ({ children, succeed }) => [succeed(Object.keys(children).filter((k) => (children as Record<string, unknown>)[k] !== undefined))] }
})
const Payer = Actor.define("payer", { methods: { pay: { result: Schema.Number } } })
const payer = Actor.implement(Payer)({
  methods: {
    pay: Child.invocation(Payer.methods.pay, {
      children: { note: Child.one(Note) },
      on: { start: ({ client }) => [client(Note)({ text: "pay" })], done: { note: ({ succeed }) => [succeed(1)] } }
    })
  }
})
const Half = Fn.define("half", { argument: { n: Schema.Int }, result: Schema.Number })
const half = Fn.implement(Half)(({ n }) => Effect.succeed(n / 2))
const Sum = Fn.define("sum", { receives: Schema.Number, result: Schema.Number })
const Look = Fn.define("look", { argument: { item: Schema.String }, result: { at: Schema.Date } })
const look = Fn.implement(Look)(() => Effect.succeed({ at: new Date(0) }))
let seen: unknown
const When = Fn.define("when", { argument: { at: Schema.Date }, result: Schema.Number })
const when = Fn.implement(When)(({ at }) => Effect.succeed(at.getTime()))
let failedEntry: unknown
const model = Model.scripted((a) => {
  const last = a.messages[a.messages.length - 1]!
  const first = a.messages.find((m) => m.role === "user")
  if (last.role === "user") {
    if (first?.role === "user" && first.text === "bad") return { text: "", calls: [{ id: "1", name: "look", params: {} }] }
    if (first?.role === "user" && first.text === "date") return { text: "", calls: [{ id: "1", name: "when", params: { at: new Date(5).toISOString() } }] }
    return { text: "", calls: [{ id: "1", name: "look", params: { item: "x" } }] }
  }
  if (last.role === "tool") { seen = last.result; failedEntry = last.failed }
  return { text: "ok" }
})

const within = <A, E, R>(e: Effect.Effect<A, E, R>, ms = 500) => Effect.exit(Effect.timeout(e, `${ms} millis`))

const program = Effect.gen(function* () {
  // X1. A handler that throws is a defect: its invocation ends as interrupted, the actor lives on.
  const b = yield* Actor.client(Boom)()
  const crashed = yield* within(b.go())
  assert.ok(Exit.isFailure(crashed) && Exit.hasInterrupts(crashed), "interrupted, not a Die")
  assert.equal(yield* b.ok(), 7)
  // ...an actor requesting it hears `interrupted`; fire-and-forget and timers stay quiet
  assert.equal(yield* (yield* Actor.client(Front)()).relay(), -1)
  assert.ok(Exit.isSuccess(yield* Effect.exit(b.poke.trigger())))
  yield* b.poke.schedule(new Date(Date.now() + 20))
  yield* Effect.sleep("60 millis")
  assert.equal(yield* b.ok(), 7)
  ok("X1 a handler that throws ends its invocation as interrupted; callers, triggers and timers survive it")

  // X2. A tool's result reaches the transcript encoded by its Schema (a Date as a string).
  const h = yield* Actor.create(Harness.Harness)({ instructions: "", workspace: null })
  const reply = yield* Effect.exit(Ch.runDrain(h.prompt({ text: "go" })))
  assert.ok(Exit.isSuccess(reply))
  assert.deepEqual(seen, { at: new Date(0).toISOString() })
  ok("X2 a tool's result is encoded by its Schema for the model")

  // X3. A timer a month away does not fire now.
  const k = yield* Actor.client(Cnt)({ start: 0 })
  yield* k.add.schedule(new Date(Date.now() + 30 * DAY), { by: 100 })
  yield* Effect.sleep("50 millis")
  assert.equal(yield* k.get(), 0)
  ok("X3 a timer beyond setTimeout's range waits")

  // X4. The same constructor argument names the same actor, however it is spelled.
  const r1 = yield* (yield* Actor.client(Rec)({ a: 1, b: 2 })).id()
  const r2 = yield* (yield* Actor.client(Rec)({ b: 2, a: 1 })).id()
  assert.equal(r1, r2)
  const handle = yield* Http.handler(Cnt, T)
  const post = (path: string, body?: unknown, signal?: AbortSignal) => Effect.promise(async () => {
    const r = await handle(new Request(`http://x${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body), ...(signal ? { signal } : {}) }))
    return `${r.status} ${await r.text()}`
  })
  yield* k.add({ by: 41 })
  assert.equal(yield* post(`/cnt/${encodeURIComponent('upsert:{ "start": 0.0e0 }')}/get`), "200 41")
  assert.match(yield* post(`/cnt/${encodeURIComponent('upsert:{"start":"zero"}')}/get`), /^400/)
  ok("X4 upsert ids are canonical: equal arguments, one actor (also over HTTP)")

  // X5. HTTP: a receiving method and a body for a method without an argument are refused.
  const key = encodeURIComponent(Actor.idOf(k).key)
  assert.match(yield* post(`/cnt/${key}/feed`), /^400/)
  assert.match(yield* post(`/cnt/${key}/get`, {}), /^400/)
  ok("X5 HTTP refuses what it cannot carry: elements to send, an argument where none is taken")

  // X6. HTTP: a client that goes away interrupts its invocation.
  const r = yield* Effect.promise(() => handle(new Request("http://x/t/upsert%3A/tick", { method: "POST" })))
  const reader = r.body!.getReader()
  yield* Effect.promise(() => reader.read())
  yield* Effect.promise(() => reader.cancel())
  const ac = new AbortController()
  const pending = Effect.runFork(post("/t/upsert%3A/wait", undefined, ac.signal))
  yield* Effect.sleep("20 millis")
  ac.abort()
  yield* Effect.sleep("50 millis")
  assert.equal(yield* (yield* Actor.client(T)()).open(), 0)
  void pending
  ok("X6 HTTP: a cancelled stream or an aborted request interrupts the invocation")

  // X7. Calls check their argument against the definition, and the caller sends no end of input.
  const halve = yield* Fn.client(Half)
  const bad = yield* Effect.exit(halve({ n: 1.5 }))
  assert.ok(Exit.isFailure(bad) && !Exit.hasInterrupts(bad), "a defect")
  const sum = yield* Fn.client(Sum)
  const finite = yield* within(Ch.runDrain(Ch.pipeTo(Ch.fromIterable([1, 2, 3]), sum())), 100)
  assert.ok(Exit.isFailure(finite), "still waiting: the input's end is not sent")
  ok("X7 a call's argument is checked when it runs; a caller sends no end of input")

  // X8. Fire and forget keeps the caller's idempotency key.
  const note = yield* Fn.client(Note)
  yield* note.trigger({ text: "hi" }).pipe(Idempotency.withIdempotencyKey("note-1"))
  yield* Effect.sleep("20 millis")
  assert.deepEqual(noted, ["note-1"])
  ok("X8 a triggered function call keeps the caller's idempotency key")

  // X9. The model's tool params are decoded by the tool's Schema: wrong ones are a failed tool entry, a Date arrives as one.
  const h2 = yield* Actor.create(Harness.Harness)({ instructions: "", workspace: null })
  assert.ok(Exit.isSuccess(yield* Effect.exit(Ch.runDrain(h2.prompt({ text: "bad" })))))
  assert.equal(failedEntry, true)
  assert.match(String(seen), /invalid arguments for look/)
  const h3 = yield* Actor.create(Harness.Harness)({ instructions: "", workspace: null })
  assert.ok(Exit.isSuccess(yield* Effect.exit(Ch.runDrain(h3.prompt({ text: "date" })))))
  assert.equal(seen, 5)
  ok("X9 a tool call with wrong params tells the model; params decode by the tool's Schema")

  // X10. Ids from elsewhere are respelled (attach too), and keys that are not keys are refused.
  const spelled = yield* Actor.attach(Cnt)({ actor: "cnt", key: 'upsert:{ "start": 0.0e0 }' })
  assert.equal(yield* spelled.get(), 41)
  const bare = yield* Effect.exit(Actor.attach(Cnt)({ actor: "cnt", key: "upsert:" }))
  assert.ok(Exit.isFailure(bare) && !Exit.hasInterrupts(bare), "a defect: Cnt takes a constructor argument")
  assert.match(yield* post("/cnt/upsert%3A/get"), /^400/)
  assert.match(yield* post("/cnt/%E0%A4%A/get"), /^400/)
  // a key for an actor type served elsewhere (no definition at hand) is respelled from its JSON alone
  assert.equal(canonicalKey('upsert:{ "b": 1, "a": 2.0 }'), 'upsert:{"a":2,"b":1}')
  assert.equal(canonicalKey("upsert:"), "upsert:")
  ok("X10 attach respells upsert keys; a key or path that does not decode is refused")

  // X11. A call retried with the same key makes the same keys downstream (so callees can deduplicate).
  noted.length = 0
  const pay = yield* Actor.client(Payer)()
  yield* pay.pay().pipe(Idempotency.withIdempotencyKey("order-9"))
  yield* (yield* Actor.client(Cnt)({ start: 1 })).get()             // other turns in between
  yield* pay.pay().pipe(Idempotency.withIdempotencyKey("order-9"))
  yield* pay.pay().pipe(Idempotency.withIdempotencyKey("order-10"))
  assert.equal(noted.length, 3)
  assert.equal(noted[0], noted[1])
  assert.notEqual(noted[0], noted[2])
  ok("X11 the same key, retried, derives the same keys downstream")

  // X12. A harness tool name means one tool: a clash with a workspace method is refused at once.
  const ReadFn = Fn.define("read", { argument: { url: Schema.String }, result: Schema.String })
  assert.throws(() => Harness.native({ tools: [ReadFn] }), /tool name "read" used twice/)
  Harness.native({ tools: [ReadFn], workspaceTools: { exclude: ["read"] } })
  ok("X12 a harness refuses two tools of one name, and says how to resolve it")

  // X13. An interceptor keeps the rest of its Layer, runs the implementation only when
  // asked, and may call it with an argument of its own (redaction).
  let halved = 0
  const counted = Fn.implement(Half)(({ n }) => Effect.sync(() => { halved++; return n / 2 }))
  const both = Layer.mergeAll(counted, noteImpl)
  const cached = Fn.intercept(Half, ({ n }, next, call) => n === 0 ? Effect.succeed(0) : n === 99 ? call({ n: 2 }) : next)(both)
  const [zero, redacted, plain] = yield* Effect.gen(function* () {
    const h = yield* Fn.client(Half)
    const nt = yield* Fn.client(Note)
    yield* nt({ text: "still here" })                                  // the Layer's other function survives
    return [yield* h({ n: 0 }), yield* h({ n: 99 }), yield* h({ n: 8 })]
  }).pipe(Effect.provide(cached))
  assert.deepEqual([zero, redacted, plain, halved], [0, 1, 4, 2])
  ok("X13 an interceptor keeps its Layer's other functions, runs the implementation lazily, can rewrite the argument")

  // X14. An invocation, one-turn or not, may interrupt its own caller: it ends as interrupted.
  const q = yield* Actor.client(Quitter)()
  const quit = yield* Effect.exit(q.quit())
  assert.ok(Exit.isFailure(quit) && Exit.hasInterrupts(quit))
  assert.equal(yield* q.ok(), 1)
  ok("X14 a one-turn method that interrupts its caller ends it as interrupted")

  // X15. A new actor begins: its linked children open and its own `on.start` runs (once, not on restore).
  const st = yield* Actor.create(SelfTicker)({ every: 10 })
  yield* Effect.sleep(80)
  assert.ok((yield* st.ticks()) >= 3, "the actor's own start began its schedule")
  assert.deepEqual(yield* (yield* Actor.client(Watched)()).kids(), ["t"])
  ok("X15 a new actor begins: its own on.start runs and its linked children open")

  // X16. Tools: a duplicate behind a spread is refused at construction; streaming tools are refused;
  //      a method tool's actor key is respelled canonically.
  const Read = Fn.define("read", { argument: { url: Schema.String }, result: Schema.String })
  const wsTools = Actor.tools(Workspace.Workspace)(Actor.upsert(Workspace.Workspace)({ name: "w" }))
  assert.throws(() => Fn.toolkit(Read, ...wsTools), /"read" used twice/)
  assert.throws(() => Harness.native({ tools: [Sum] as never }), /streaming/)
  assert.equal(Actor.tool(Rec.methods.id, { to: { actor: "rec", key: 'upsert:{"b":2,"a":1}' } as never }).to?.key, 'upsert:{"a":1,"b":2}')
  ok("X16 tools: duplicates behind a spread and streaming tools are refused; keys are respelled")
})

// reads its input forever: the end of what a caller pipes in never reaches it
const sumImpl = Fn.implement(Sum)(() => Ch.fromTransform((input: Pull.Pull<number, unknown, unknown>) => Effect.succeed(Effect.forever(input) as Pull.Pull<never, never, number>)))
const env = Layer.mergeAll(
  ShemProvider.host(boom), ShemProvider.host(front), ShemProvider.host(payer), ShemProvider.host(quitter), ShemProvider.host(selfTicker), ShemProvider.host(watched), ShemProvider.host(cnt), ShemProvider.host(rec), ShemProvider.host(t),
  ShemProvider.host(Harness.native({ tools: [Look, When] })).pipe(Layer.provide(Layer.mergeAll(model, look, when)))
).pipe(Layer.provideMerge(Layer.mergeAll(half, sumImpl, noteImpl)), Layer.provideMerge(ShemProvider.memory))
Effect.runPromise(program.pipe(Effect.provide(env))).catch((e) => { console.error(e); process.exit(1) })
