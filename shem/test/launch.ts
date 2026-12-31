// Launching actors from Effect code, with two "codebases" sharing one
// provider. Codebase A implements Price and the counter and factory actors.
// Codebase B implements the shop actor and holds only the definitions of
// Price and Counter: it calls Price and creates counters type-safely, the
// provider routing them to A. The registry is the untyped
// view of what the provider offers. The expected type errors at the end
// must fail for the reasons given.
import assert from "node:assert/strict"
import { Context, Effect, Layer, Schema, Exit, Option, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, ShemProvider, Call, Method } from "../src/shem/index.js"

const ok = (name: string) => console.log(`ok - ${name}`)

// ---- Shared definitions (what both codebases import).
const Price = Fn.define("price", { description: "Price an item", argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unknown item") })
const Counter = Actor.define("counter", {
  description: "Counts",
  make: { start: Schema.Number },             // named fields
  methods: {
    next: { result: Schema.Number },                 // no argument: next()
    add: { argument: { by: Schema.Number } },        // void result: fire and forget suits it
    value: { result: Schema.Number }
  }
})
const Factory = Actor.define("factory", { methods: { spawn: { argument: Schema.Number, result: Schema.Number } } })   // a singleton: no constructor

// ---- Codebase A: implements Price, Counter, Factory.
const price = Fn.implement(Price)(({ item }) => (item === "tea" ? Effect.succeed(3) : Effect.fail("unknown item" as const)))
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument }) => ({ state: state + argument.by }),
    value: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
const factory = Actor.implement(Factory)({
  methods: {
    spawn: Method.implement(Factory.methods.spawn)({
      state: Schema.Number,
      calls: { make: Call.one(Actor.create(Counter)), next: Call.one(Counter.methods.next) },
      on: {
        start: ({ argument, request }) => ({ state: argument, do: [request.make({ start: argument })] }),
        response: {
          make: ({ response, request }) => (Exit.isSuccess(response) ? [request.next(undefined, response.value)] : []),
          next: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)]
        }
      }
    })
  }
})
const codebaseA = Layer.mergeAll(ShemProvider.host(counter, factory), ShemProvider.register(Price)).pipe(Layer.provide(price))

// ---- Codebase B: implements the shop and a streaming Llm; Price and Counter only as definitions.
const Llm = Fn.define("llm", { argument: Schema.String, emits: Schema.String, result: Schema.Number })
const Shop = Actor.define("shop", {
  description: "Quotes prices",
  methods: {
    quote: { description: "Quote an item", argument: Schema.String, result: Schema.String },
    write: { argument: Schema.String, emits: Schema.String, result: Schema.Number }
  }
})
const shop = Actor.implement(Shop)({
  methods: {
    quote: Method.implement(Shop.methods.quote)({
      state: Schema.String,
      calls: { price: Call.one(Price) },
      on: {
        start: ({ argument, request }) => ({ state: argument, do: [request.price({ item: argument })] }),
        response: { price: ({ state, response, succeed }) => [succeed(Exit.isSuccess(response) ? `${state}: ${response.value}` : Exit.hasFails(response) ? `${state}: ${Option.getOrThrow(Exit.findErrorOption(response))}` : "?")] }
      }
    }),
    write: Method.implement(Shop.methods.write)({
      state: Schema.String,
      calls: { gen: Call.one(Llm) },
      on: {
        start: ({ argument, request }) => ({ state: argument, do: [request.gen(argument)] }),
        emitted: { gen: ({ element, emit }) => [emit(element)] },
        response: { gen: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] }
      }
    })
  }
})
const llm = Fn.implement(Llm)((prompt) => Ch.fromIterable((function* () { for (const w of prompt.split(" ")) yield w.toUpperCase(); return prompt.split(" ").length })()))
const elsewhere = ShemProvider.remote({ functions: [Price], actors: [Counter] })
const codebaseB = Layer.mergeAll(ShemProvider.host(shop), elsewhere).pipe(Layer.provideMerge(Layer.mergeAll(llm, elsewhere)))

// ---- One provider under both.
// A is built before B, so B's remote definitions resolve against what A hosts.
const env = codebaseB.pipe(Layer.provideMerge(codebaseA), Layer.provideMerge(ShemProvider.memory))

const program = Effect.gen(function* () {
  // L1. B's shop calls Price, implemented in A, through the provider.
  const s = Actor.client(Shop)()
  assert.equal(yield* s.quote("tea"), "tea: 3")
  assert.equal(yield* Actor.messageClient(Shop)(s)(Actor.messages(Shop).quote("gold")), "gold: unknown item")
  ok("L1 a function implemented elsewhere, called type-safely from its definition")

  // L2. Streams: a local streaming function relayed by a streaming method.
  const tokens: string[] = []
  const n = yield* (Ch.runForEach(s.write("hello shem world") as never, (t: string) => Effect.sync(() => { tokens.push(t) })) as Effect.Effect<number>)
  assert.deepEqual([tokens, n], [["HELLO", "SHEM", "WORLD"], 3])
  ok("L2 a streaming function relayed as a streaming method")

  // L3. B creates counters (implemented in A) from the definition alone.
  const a = yield* Actor.create(Counter)({ start: 10 })
  const b = yield* Actor.create(Counter)({ start: 10 })
  assert.notDeepEqual(Actor.idOf(a), Actor.idOf(b))
  assert.deepEqual([yield* a.next(), yield* a.next(), yield* b.next()], [11, 12, 11])
  const same = Actor.client(Counter)({ start: 0 }), again = Actor.client(Counter)({ start: 0 })
  assert.deepEqual([yield* same.next(), yield* again.next()], [1, 2])
  ok("L3 create and client (by argument) from the definition; named-field constructors")

  // L4. Inside A, an actor creates actors by request; a singleton needs no argument.
  const f = Actor.client(Factory)()
  assert.equal(yield* f.spawn(100), 101)
  ok("L4 actors create actors by request")

  // L5. Fire and forget: trigger now, triggerAt later; functions too.
  /** Poll until the counter shows `n` (triggers deliver concurrently). */
  const until = (n: number) => Effect.gen(function* () {
    for (let i = 0; i < 400; i++) { if ((yield* a.value()) === n) return n; yield* Effect.sleep(2) }
    return yield* a.value()
  })
  yield* a.add.triggerAt(new Date(Date.now() + 60), { by: 100 })
  yield* a.add.trigger({ by: 5 })
  assert.equal(yield* until(17), 17)          // the trigger arrived, the triggerAt not yet
  assert.equal(yield* until(117), 117)        // then the triggerAt
  const p = Fn.client(Price)
  assert.equal(yield* p({ item: "tea" }), 3)
  ok("L5 trigger and triggerAt on methods; function clients")

  // L6. The registry: the untyped view of what the provider offers.
  const registry = yield* ShemProvider.registry
  assert.deepEqual(registry.functions.map((e) => [e.name, e.description]), [["price", "Price an item"]])
  assert.deepEqual(registry.actors.map((e) => e.name).sort(), ["counter", "factory", "shop"])
  assert.deepEqual(registry.actors.find((e) => e.name === "shop")!.methods.map((m) => [m.name, Object.keys(m.streams)]), [["quote", []], ["write", ["emits"]]])
  assert.equal(yield* registry.call("price", { item: "tea" }), 3)
  assert.deepEqual(yield* Effect.flip(registry.call("price", { item: "gold" })), { _tag: "Failure", error: "unknown item" })
  assert.equal((yield* Effect.flip(registry.call("price", 5)))._tag, "Invalid")
  assert.equal(yield* registry.invoke("counter", { start: 5 }, "next", null), 6)
  assert.equal(yield* registry.invoke("shop", null, "quote", "tea"), "tea: 3")
  assert.equal((yield* Effect.flip(registry.invoke("shop", null, "write", "x")))._tag, "Unsupported")
  ok("L6 registry: reflected entries and dynamic JSON calls")
})

// L7. A provider backs a definition implemented elsewhere, or fails trying:
//     nothing hosted, or an implementation built from a different definition.
const resolution = Effect.gen(function* () {
  const missing = yield* Effect.flip(Layer.build(ShemProvider.remote({ actors: [Counter] }).pipe(Layer.provide(ShemProvider.memory))).pipe(Effect.scoped))
  assert.deepEqual([missing._tag, missing.name, missing.reason, missing.ran], ["Unavailable", "counter", { _tag: "NotHosted" }, false])
  const CounterV2 = Actor.define("counter", { make: { start: Schema.String }, methods: { next: { result: Schema.Number } } })
  const drift = yield* Effect.flip(Layer.build(ShemProvider.remote({ actors: [CounterV2] }).pipe(Layer.provide(ShemProvider.host(counter)), Layer.provide(ShemProvider.memory))).pipe(Effect.scoped))
  assert.deepEqual([drift._tag, drift.reason, drift.why], ["Unavailable", { _tag: "DefinitionDiffers" }, "the implementation's definition differs"])
  const noFn = yield* Effect.flip(Layer.build(ShemProvider.remote({ functions: [Price] }).pipe(Layer.provide(ShemProvider.memory))).pipe(Effect.scoped))
  assert.deepEqual(noFn.reason, { _tag: "NotRegistered" })
  ok("L7 remote definitions are resolved against the provider, or the Layer fails")

  // L8. Two definitions that agree on the encoded form: values cross as JSON,
  //     decoded by each side's own Schemas.
  const Shout = Fn.define("shout", { argument: { s: Schema.String }, result: Schema.String })
  const shout = Fn.implement(Shout)(({ s }) => Effect.succeed(`${s.toUpperCase()}!`))
  const ShoutN = Fn.define("shout", { argument: { s: Schema.NumberFromString }, result: Schema.String })
  const answer = yield* Effect.gen(function* () { return yield* Fn.client(ShoutN)({ s: 5 }) }).pipe(
    Effect.provide(ShemProvider.remote({ functions: [ShoutN] }).pipe(Layer.provideMerge(ShemProvider.register(Shout).pipe(Layer.provide(shout))), Layer.provideMerge(ShemProvider.memory))))
  assert.equal(answer, "5!")
  ok("L8 a remote call crosses as JSON: each side decodes with its own definition")
})

// L9. A store's swap (Store.swap) keeps its laws, on the memory store and on SQLite (two connections to one file):
//     atomic (of two swaps from one expected, one wins), all or nothing, exact (absence a value of its own), read back.
const swapLaws = Effect.gen(function* () {
  const { mkdtempSync, rmSync } = yield* Effect.promise(() => import("node:fs"))
  const { tmpdir } = yield* Effect.promise(() => import("node:os"))
  const { join } = yield* Effect.promise(() => import("node:path"))
  const dir = mkdtempSync(join(tmpdir(), "shem-swap-"))
  const file = join(dir, "s.db")
  // (each built in a scope of its own, left open: the stores are used past it, and a store closes with its scope)
  const storeOf = (l: Layer.Layer<ShemProvider.Store>) => Effect.flatMap(Scope.make(), (scope) => Effect.map(Layer.buildWithScope(l, scope), (ctx) => Context.get(ctx, ShemProvider.Store)))
  const pairs: ReadonlyArray<readonly [string, ShemProvider.Store["Service"], ShemProvider.Store["Service"]]> = [
    ["memory", ...((s) => [s, s] as const)(yield* storeOf(ShemProvider.memoryStore))],
    ["sqlite", yield* storeOf(ShemProvider.sqliteStore(file)), yield* storeOf(ShemProvider.sqliteStore(file))]
  ]
  for (const [name, a, b] of pairs) {
    const swap = (s: typeof a, e: string | undefined, n: string | undefined) => s.swap!("k", e, n)
    assert.equal(yield* swap(a, "x", "y"), false, `${name}: absent is not "x"`)
    assert.equal(a.load("k"), undefined, `${name}: a false swap changes nothing`)
    assert.equal(yield* swap(a, undefined, "v1"), true, `${name}: created when absent`)
    assert.equal(yield* swap(b, undefined, "v2"), false, `${name}: created only when absent, from either connection`)
    assert.equal(b.load("k"), "v1", `${name}: read back from the other connection`)
    // (two swaps from the same expected: one wins)
    const won = [yield* swap(a, "v1", "a"), yield* swap(b, "v1", "b")]
    assert.deepEqual(won, [true, false], `${name}: of two swaps from one expected, one answers true`)
    assert.equal(a.load("k"), "a")
    assert.equal(yield* swap(b, "v1", undefined), false, `${name}: removed only when it is expected`)
    assert.equal(yield* swap(b, "a", undefined), true, `${name}: removed`)
    assert.equal(a.load("k"), undefined, `${name}: absent again`)
    assert.equal(yield* swap(a, undefined, undefined), true, `${name}: absent compared with absent`)
  }
  // (the file's folder goes with the check: a file leaves nothing behind, test/run-file.mjs)
  rmSync(dir, { recursive: true, force: true })
  ok("L9 a store's swap is atomic, all or nothing, exact, and read back, on memory and SQLite")
})
Effect.runPromise(program.pipe(Effect.provide(env)).pipe(Effect.andThen(resolution), Effect.andThen(swapLaws))).catch((e) => { console.error(e); process.exit(1) })

// ---- Totality, at compile time (type-only; never run).
export const typeOnly = () => {
  // @ts-expect-error the shop needs Fn.Available<"price"> and Fn.Available<"llm">
  Effect.runPromise(Actor.client(Shop)().pipe(Effect.provide(ShemProvider.host(shop).pipe(Layer.provideMerge(ShemProvider.memory)))))
  // @ts-expect-error the factory creates counters: Actor.Available<"counter"> is required
  Effect.runPromise(Actor.client(Factory)().pipe(Effect.provide(ShemProvider.host(factory).pipe(Layer.provideMerge(ShemProvider.memory)))))
  // @ts-expect-error counters are neither hosted here nor declared remote
  Effect.runPromise(Actor.create(Counter)({ start: 0 }).pipe(Effect.provide(ShemProvider.memory)))
  // @ts-expect-error remote definitions need a provider
  Effect.runPromise(Actor.create(Counter)({ start: 0 }).pipe(Effect.provide(ShemProvider.remote({ actors: [Counter] }))))
  // @ts-expect-error price succeeds with a number
  Fn.implement(Price)(() => Effect.succeed("three"))
  // @ts-expect-error price fails only with "unknown item"
  Fn.implement(Price)(() => Effect.fail("closed" as const))
  // @ts-expect-error registering needs the function available
  Effect.runPromise(Layer.launch(ShemProvider.register(Price)).pipe(Effect.provide(ShemProvider.memory)))
  // @ts-expect-error a counter's constructor argument is { start: number }
  Actor.create(Counter)({ begin: 1 })
  // @ts-expect-error next takes no argument
  Actor.client(Counter)({ start: 0 }).next(1)
  // @ts-expect-error streaming methods cannot be triggered
  Actor.client(Shop)().write.trigger("x")
  // @ts-expect-error a misspelled key in a definition is an error, not ignored
  Actor.define("typo", { methods: { m: { reslt: Schema.Number } } })
  // @ts-expect-error price takes { item }
  Effect.sync(() => Fn.client(Price)("tea"))
}
