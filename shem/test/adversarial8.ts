/**
 * Adversarial regressions, pass 8: each check is a bug an adversarial read
 * found (it failed before its fix; decision 190). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Child, Fn, Harness, Http, Idempotency, Model, ShemProvider, Timer } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 6).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV8-1
// "The same constructor argument names the same actor however its JSON was
// spelled" (Http.ts): ids that arrive from outside are respelled canonically
// (Http's path, `Actor.attach`, a harness's workspace and bindings, a method
// tool's `to`). An id that arrives inside an argument, decoded with
// `Actor.idSchema` (the README's way to pass ids in inputs), is not: an actor
// requesting a method through it (`client(id)`) addresses the key as spelled,
// and the memory provider starts a second actor for the same input.
const Counter1 = Actor.define("counter81", { make: { start: Schema.Number, tag: Schema.String }, methods: { add: {}, value: { result: Schema.Number } } })
const counter1 = Actor.implement(Counter1)({
  state: Schema.Number, init: ({ start }) => start,
  methods: {
    add: ({ state, succeed }) => ({ state: state + 1, do: [succeed()] }),
    value: ({ state, succeed }) => [succeed(state)]
  }
})
const Fwd1 = Actor.define("fwd81", { methods: { poke: { argument: { target: Actor.idSchema(Counter1) } } } })
const fwd1 = Actor.implement(Fwd1)({
  methods: {
    poke: Child.invocation(Fwd1.methods.poke, {
      state: Schema.Struct({ target: Actor.idSchema(Counter1) }), init: (a: { target: unknown }) => a,
      children: { add: Child.one(Counter1.methods.add) },
      on: {
        start: ({ state, client }: any) => [client(state.target).add()],
        done: { add: ({ succeed }: any) => [succeed()] }
      }
    } as never)
  }
} as never)
const adv81 = check("ADV8-1 an id passed in an argument reaches the actor its input names, however its key is spelled", Effect.gen(function* () {
  const handle = yield* Http.handler(Fwd1, Counter1)
  // the same input as { start: 0, tag: "x" }, its keys in another order
  const target = { actor: "counter81", key: `upsert:{"tag":"x","start":0}` }
  const r = yield* Effect.promise(() => handle(new Request(`http://shem/fwd81/${encodeURIComponent("upsert:")}/poke`, { method: "POST", body: JSON.stringify({ target }) })))
  assert.equal(r.status, 200, `poke answered ${r.status}`)
  const c = yield* Actor.client(Counter1)({ start: 0, tag: "x" })
  const v = yield* c.value()
  assert.equal(v, 1, `the counter for { start: 0, tag: "x" } holds ${v}: the add went to another actor (${JSON.stringify(target.key)})`)
}).pipe(Effect.provide(ShemProvider.host(counter1, fwd1 as never).pipe(Layer.provideMerge(ShemProvider.memory)))) as never)

// ---------------------------------------------------------------- ADV8-2
// "A node may end, or interrupt, a handle its ancestors hold" (decision 188),
// and a node ending its own caller "ends as itself (its parent hears it)"
// (decision 189). A node inside an invocation has no invocation of its own,
// so `succeedFor(h)` on its enclosing invocation's handle is how it ends that
// invocation. engine.ts `structural` (End) checks only the node itself; for a
// descendant, `holderOf` finds the invocation among the root's children and
// removes it as if the actor had removed it (`remove(c, { kind: "parent" })`):
// the caller gets the result, but the actor's `served` never runs.
const Svc2 = Actor.define("svc82", { methods: { work: { result: Schema.Number }, seen: { result: Schema.String } } })
const HandleArg2 = Schema.Struct({ h: Fn.incomingSchema(Svc2.methods.work) })
const svc2 = Actor.implement(Svc2)({
  state: Schema.String, init: () => "nothing",
  methods: {
    work: Child.invocation(Svc2.methods.work, {
      children: { m: Child.modes({ deciding: Child.mode({ argument: HandleArg2, state: HandleArg2, init: (a: { h: unknown }) => a,
        on: { start: ({ state, succeedFor }: any) => [succeedFor(state.h, 42)] } } as never) }) },
      on: { start: ({ caller, enter }: any) => [enter("m", "deciding", { h: caller })] }
    } as never),
    seen: (({ state, succeed }: any) => [succeed(state)]) as never
  },
  on: { served: { work: ({ input }: any) => ({ state: input.ok ? `served ${input.result}` : "served, not ok" }) } }
} as never)
const adv82 = check("ADV8-2 an invocation ended by a node inside it is served", Effect.gen(function* () {
  const c = yield* Actor.client(Svc2)()
  const exit = yield* Effect.exit(Effect.timeout(c.work(), "500 millis"))
  const seen = yield* (c as any).seen()
  assert.ok(Exit.isSuccess(exit) && exit.value === 42, `work answered ${String(exit)}`)
  assert.equal(seen, "served 42", `work answered 42, but served saw: ${seen}`)
}).pipe(Effect.provide(ShemProvider.host(svc2 as never).pipe(Layer.provideMerge(ShemProvider.memory)))) as never)

// ---------------------------------------------------------------- ADV8-3
// With a store, timers are durable (decision 163): local.ts saves pending
// timers as `JSON.stringify([...timers])`. A sleep of `Infinity` (allowed by
// `Timer.Sleep`'s `Schema.Number`; it never fires while the process runs, the
// wait loop stepping by MAX_WAIT) is saved with `at: null`, and the next
// process arms it at `null - Date.now()`: it fires at once.
const Waiter3 = Actor.define("waiter83", { methods: { woke: { result: Schema.Boolean } } })
const waiter3 = Actor.implement(Waiter3)({
  state: Schema.Boolean, init: () => false,
  children: { t: Child.one(Timer.Sleep) },
  on: { start: ({ client }) => [client(Timer.Sleep)({ millis: Infinity })], done: { t: () => ({ state: true }) } },
  methods: { woke: ({ state, succeed }) => [succeed(state)] }
})
const adv83 = check("ADV8-3 a sleep that never ends does not end after a restart", Effect.gen(function* () {
  const saved = new Map<string, string>()
  let clients: string | undefined
  const disk = Layer.succeed(ShemProvider.Store, {
    save: (id: string, snap: string) => { saved.set(id, snap) }, load: (id: string) => saved.get(id), ids: () => [...saved.keys()],
    saveClients: (json: string) => { clients = json }, loadClients: () => clients
  })
  const boot = () => ShemProvider.host(waiter3).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(disk))
  const before = yield* Effect.gen(function* () {
    const c = yield* Actor.client(Waiter3)()
    yield* Effect.sleep("50 millis")
    return yield* c.woke()
  }).pipe(Effect.provide(boot()))
  assert.equal(before, false, "the infinite sleep ended in the first process")
  const after = yield* Effect.gen(function* () {
    yield* Effect.sleep("50 millis")
    return yield* (yield* Actor.client(Waiter3)()).woke()
  }).pipe(Effect.provide(boot()))
  assert.equal(after, false, `the infinite sleep ended after the restart (timers stored: ${saved.get("~timers")})`)
}))

// ---------------------------------------------------------------- ADV8-4
// "Every invocation has an idempotency key: the caller's, or a fresh one"
// (spec §12; decision 183 fixed it for functions over HTTP). The ambient
// registry's `call` (registry.ts) runs the published implementation directly
// (`f.call(a)`), not through `fnClient`, so with no key in the caller's
// context the function runs with none.
const KeyOf4 = Fn.define("keyOf84", { result: Schema.NullOr(Schema.String) })
const keyOf4 = Fn.implement(KeyOf4)(() => Effect.map(Effect.service(Idempotency.IdempotencyKey), (k) => k ?? null))
const adv84 = check("ADV8-4 a function called through the ambient registry has an idempotency key", Effect.gen(function* () {
  const registry = yield* ShemProvider.ambient
  const key = yield* registry.call("keyOf84", null)
  assert.notEqual(key, null, "the implementation ran without an idempotency key")
}).pipe(Effect.provide(ShemProvider.publish(KeyOf4).pipe(Layer.provideMerge(keyOf4), Layer.provideMerge(ShemProvider.memory)))) as never)

// ---------------------------------------------------------------- ADV8-5
// The native harness keys each tool call's request by the model's tool call
// id (`call(slot, params, { key: call.id })`), and keys its context-file reads
// `ctx:<file>`. `onTool` routes any outcome whose key starts with `ctx:` to
// `onContext` (Harness.ts), so a tool call whose id the model spelled
// `ctx:...` is taken for a context file: its answer becomes "context", never a
// tool entry, and the model is asked again without it (here until the turn
// limit). Tool call ids are the model's to choose.
const Echo5 = Fn.define("echo85", { argument: { text: Schema.String }, result: Schema.String })
const echo5 = Fn.implement(Echo5)(({ text }) => Effect.succeed(text))
const model5 = (id: string) => Model.scripted((a) => a.messages.some((m) => m.role === "tool")
  ? { text: "done" }
  : { text: "", calls: [{ id, name: "echo85", params: { text: "hi" } }] })
const prompt5 = (id: string) => Effect.gen(function* () {
  const h = yield* Actor.create(Harness.Harness)({ instructions: "Echo.", workspace: null })
  return yield* Effect.exit(Ch.runDrain(h.prompt({ text: "go" })))
}).pipe(Effect.provide(ShemProvider.host(Harness.native({ tools: [Echo5], maxTurns: 3 })).pipe(
  Layer.provide(Layer.mergeAll(model5(id), echo5)), Layer.provideMerge(ShemProvider.memory))))
const adv85 = check("ADV8-5 a tool call is answered whatever id the model gives it", Effect.gen(function* () {
  const plain = yield* prompt5("call_1")
  assert.ok(Exit.isSuccess(plain), `with id call_1 the prompt ended ${String(plain)}`)
  const named = yield* prompt5("ctx:1")
  assert.ok(Exit.isSuccess(named), `with id ctx:1 the prompt ended ${String(named)}`)
}) as never)

// ---------------------------------------------------------------- ADV8-6
// "A client that goes away (cancels the stream, aborts the request)
// interrupts the invocation" (README, Events and HTTP). `Http.handler` adds
// its abort listener only after it has read the body and started the actor
// (`await request.text()`, `await ...provider.start`): a client that went
// away during those awaits (here: before the handler ran) has already fired
// `abort`, the listener never runs, and the invocation is never interrupted
// (the handler waits on it for ever). The Cloudflare Worker checks
// `signal.aborted` ("gone before it began").
const log6: Array<string> = []
const Svc6 = Actor.define("svc86", { methods: { wait: {} } })
const svc6 = Actor.implement(Svc6)({
  methods: { wait: Child.invocation(Svc6.methods.wait, {
    on: { start: () => { log6.push("started"); return [] }, stopping: () => { log6.push("stopped"); return [] } }
  } as never) }
} as never)
const adv86 = check("ADV8-6 an HTTP client that went away before its invocation started interrupts it", Effect.gen(function* () {
  const handle = yield* Http.handler(Svc6)
  const gone = new AbortController()
  const request = new Request(`http://shem/svc86/${encodeURIComponent("upsert:")}/wait`, { method: "POST", signal: gone.signal })
  gone.abort()
  const answered = yield* Effect.promise(() => Promise.race([handle(request).then((r) => r.status), new Promise<string>((r) => setTimeout(() => r("no answer"), 500))]))
  assert.ok(log6.includes("stopped"), `the invocation still runs (handler: ${answered}; log: ${JSON.stringify(log6)})`)
}).pipe(Effect.provide(ShemProvider.host(svc6 as never).pipe(Layer.provideMerge(ShemProvider.memory)))) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv81
  yield* adv82
  yield* adv83
  yield* adv84
  yield* adv85
  yield* adv86
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
