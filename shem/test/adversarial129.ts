/**
 * Adversarial checks, pass 129 (run time, under decision 297). Decision 321 made `Fn.implement` and `Fn.intercept`
 * leave the idempotency key out of the context they provide inside each call. These check that every call path still
 * gives an implementation its invocation's key, on memory, on a persistent provider (memory store and SQLite) and
 * through `Http.provider` to an `Http.handler`: a call with no key (a fresh one, never another call's), a key the
 * caller sets, the keys `Policy.retry` derives (from the caller, and from an implementation's own policy), the key of
 * an actor's request (derived from its invocation's), and a function calling another (the inner call keeps the outer
 * invocation's key). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import { Effect, Layer, Logger, Schedule, Schema, Exit } from "effect"
import { Actor, Fn, Http, Idempotency, Policy, ShemProvider, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: () => Promise<void> | void) => Promise.resolve().then(body).then(
  () => console.log(`ok - ${name}`), (e) => { failed = true; console.log(`not ok - ${name}\n  ${String(e)}`) })
const expect = (where: string, got: unknown, want: unknown) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${where}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`) }

// the key each invocation read, by function
const seen: Record<string, Array<string>> = { inner: [], outer: [], flaky: [] }
const read = (who: string) => Effect.map(Effect.service(Idempotency.IdempotencyKey), (k) => { seen[who]!.push(String(k)); return String(k) })
const Inner = Fn.define("adv129inner", { result: Schema.String })
const Outer = Fn.define("adv129outer", { result: Schema.String })
const Flaky = Fn.define("adv129flaky", { result: Schema.String, error: Schema.Literal("again") })
const inner = Fn.implement(Inner)(() => read("inner"))
// (it calls Inner, and answers both keys)
const outer = Fn.implement(Outer)(() => Effect.gen(function* () {
  const mine = yield* read("outer")
  const theirs = yield* Fn.client(Inner)()
  return `${mine}|${theirs}`
}))
// (it fails its first two attempts of each invocation, under its own policy)
let tries = 0
const flaky = Fn.implement(Flaky)(() => Effect.flatMap(read("flaky"), (k) => ++tries % 3 !== 0 ? Effect.fail("again" as const) : Effect.succeed(k)), { retry: Schedule.recurs(5) })
const Asker = Actor.define("adv129asker", { methods: { go: { result: Schema.String } } })
const asker = Actor.implement(Asker)({
  methods: {
    go: Method.implement(Asker.methods.go)({
      calls: { f: Call.one(Inner) },
      on: { start: ({ request }) => [request.f()], response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] } }
    })
  }
})

const functions = Layer.mergeAll(inner, outer.pipe(Layer.provide(inner)), flaky)
const local = (platform: Layer.Layer<ShemProvider.ShemProvider>) =>
  ShemProvider.host(asker).pipe(Layer.provide(functions), Layer.provideMerge(functions), Layer.provideMerge(platform), Layer.provide(Logger.layer([])))
// (what every program here needs: the functions, the asker, and the provider)
type Requirements = Layer.Success<ReturnType<typeof local>>
const platforms: ReadonlyArray<readonly [string, () => Layer.Layer<Requirements, unknown>]> = [
  ["memory", () => local(ShemProvider.memory)],
  ["memory store", () => local(ShemProvider.persistent.pipe(Layer.provide(ShemProvider.memoryStore)))],
  ["SQLite", () => local(ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(":memory:"))))],
  ["Http.provider", () => Layer.unwrap(Effect.gen(function* () {
    const ctx = yield* Layer.build(local(ShemProvider.memory))
    const handle = yield* Effect.provide(Http.handler(Inner, Outer, Flaky, Asker), ctx)
    return ShemProvider.remote({ functions: [Inner, Outer, Flaky], actors: [Asker] }).pipe(
      Layer.provideMerge(Http.provider("http://shem.test/", { fetch: (input, init) => handle(new Request(input as string, init)) })))
  }))]
]
const reset = () => { for (const k of Object.keys(seen)) seen[k] = []; tries = 0 }
const run = <A>(env: Layer.Layer<Requirements, unknown>, program: Effect.Effect<A, unknown, Requirements>) =>
  Effect.runPromise(program.pipe(Effect.timeout("10 seconds"), Effect.provide(env)))

await check("ADV129-1 a call with no key: its implementation reads a key, a fresh one for each call", async () => {
  for (const [where, env] of platforms) {
    reset()
    await run(env(), Effect.gen(function* () { const c = Fn.client(Inner); yield* c(); yield* c() }))
    if (seen.inner!.length !== 2 || seen.inner!.some((k) => k === "undefined" || k === "") || seen.inner![0] === seen.inner![1])
      throw new Error(`${where}: the calls read ${JSON.stringify(seen.inner)}`)
  }
})

await check("ADV129-2 a key the caller sets reaches the implementation, and a function it calls keeps it", async () => {
  for (const [where, env] of platforms) {
    reset()
    const got = await run(env(), Effect.gen(function* () { return yield* Fn.client(Outer)().pipe(Idempotency.withIdempotencyKey("k-129")) }))
    expect(where, got, "k-129|k-129")
  }
})

await check("ADV129-3 Policy.retry from the caller: each attempt reads its own key, the first the caller's", async () => {
  for (const [where, env] of platforms) {
    reset()
    // (Flaky fails twice under its own policy, which retries; the caller's retry makes no second attempt then)
    const got = await run(env(), Effect.gen(function* () { return yield* Fn.client(Flaky)().pipe(Policy.retry(Schedule.recurs(2)), Idempotency.withIdempotencyKey("r-129")) }))
    if (seen.flaky!.length !== 3 || seen.flaky![0] !== "r-129" || new Set(seen.flaky).size !== 3 || got !== seen.flaky![2])
      throw new Error(`${where}: answered ${got}, the attempts read ${JSON.stringify(seen.flaky)}`)
  }
})

await check("ADV129-4 an actor's request: the function reads a key derived from the invocation's, another for another invocation key", async () => {
  for (const [where, env] of platforms) {
    reset()
    const got = await run(env(), Effect.gen(function* () {
      const c = Actor.client(Asker)()
      const a = yield* c.go().pipe(Idempotency.withIdempotencyKey("a-129"))
      const b = yield* c.go().pipe(Idempotency.withIdempotencyKey("b-129"))
      return [a, b]
    }))
    if (got[0] === got[1] || got.some((k) => ["a-129", "b-129", "undefined", "", "failed"].includes(k)))
      throw new Error(`${where}: the requests read ${JSON.stringify(got)}`)
  }
})

if (failed) process.exit(1)
