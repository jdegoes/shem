/**
 * Adversarial checks, pass 129, on Effect Cluster (run time, under decision 297). Decision 321 made `Fn.implement` and
 * `Fn.intercept` leave the idempotency key out of the context they provide inside each call. These check that the
 * key paths through Cluster still give an implementation its invocation's key: a published function called through
 * `ShemProvider.remote` with no key (a fresh one each call), with the caller's key (and a function it calls keeps it),
 * under `Policy.retry` from the caller and from the implementation's own policy (each attempt its own key), and an
 * actor's request (a key derived from its invocation's, another for another invocation).
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import { Cause, Effect, Exit, Layer, Logger, Schedule, Schema } from "effect"
import { TestRunner } from "effect/cluster"
import { Actor, Child, Fn, Idempotency, Policy, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = <R>(name: string, body: Effect.Effect<void, unknown, R>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "20 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(Cause.squash(exit.cause)).split("\n").slice(0, 8).join("\n  ")}`) }
})
const fail = (why: string) => Effect.fail(new Error(why))

const seen: Record<string, Array<string>> = { inner: [], flaky: [] }
const read = (who: string) => Effect.map(Effect.service(Idempotency.IdempotencyKey), (k) => { seen[who]!.push(String(k)); return String(k) })
const Inner = Fn.define("adv129cinner", { result: Schema.String })
const Outer = Fn.define("adv129couter", { result: Schema.String })
const Flaky = Fn.define("adv129cflaky", { result: Schema.String, error: Schema.Literal("again") })
const inner = Fn.implement(Inner)(() => read("inner"))
const outer = Fn.implement(Outer)(() => Effect.gen(function* () {
  const mine = String(yield* Effect.service(Idempotency.IdempotencyKey))
  return `${mine}|${yield* (yield* Fn.client(Inner))()}`
}))
let tries = 0
const flaky = Fn.implement(Flaky)(() => Effect.flatMap(read("flaky"), (k) => ++tries % 3 !== 0 ? Effect.fail("again" as const) : Effect.succeed(k)), { retry: Schedule.recurs(5) })
const Asker = Actor.define("adv129casker", { methods: { go: { result: Schema.String } } })
const asker = Actor.implement(Asker)({
  methods: {
    go: Child.invocation(Asker.methods.go, {
      children: { f: Child.one(Inner) },
      on: { start: ({ client }) => [client(Inner)()], done: { f: ({ input, succeed }) => [succeed(input.ok ? input.result : "failed")] } }
    })
  }
})

const published = Layer.mergeAll(ShemProvider.publish(Inner), ShemProvider.publish(Outer), ShemProvider.publish(Flaky)).pipe(
  Layer.provide(Layer.mergeAll(inner, outer.pipe(Layer.provide(inner)), flaky)))
const env = Layer.mergeAll(
  ShemProvider.remote({ functions: [Inner, Outer, Flaky] }),
  ShemProvider.host(asker).pipe(Layer.provide(ShemProvider.remote({ functions: [Inner] })))
).pipe(Layer.provideMerge(published), Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore), Layer.provide(Logger.layer([])))

const program = Effect.gen(function* () {
  yield* check("ADV129C-1 a published function called with no key reads a fresh key, another each call", Effect.gen(function* () {
    seen.inner = []
    const c = yield* Fn.client(Inner)
    yield* c(); yield* c()
    if (seen.inner!.length !== 2 || seen.inner!.some((k) => k === "undefined" || k === "") || seen.inner![0] === seen.inner![1]) yield* fail(`the calls read ${JSON.stringify(seen.inner)}`)
  }))
  yield* check("ADV129C-2 the caller's key reaches a published function, and a function it calls keeps it", Effect.gen(function* () {
    const got = yield* (yield* Fn.client(Outer))().pipe(Idempotency.withIdempotencyKey("k-129"))
    if (got !== "k-129|k-129") yield* fail(`answered ${got}`)
  }))
  yield* check("ADV129C-3 Policy.retry from the caller over the implementation's own: each attempt reads its own key, the first the caller's", Effect.gen(function* () {
    seen.flaky = []; tries = 0
    const got = yield* (yield* Fn.client(Flaky))().pipe(Policy.retry(Schedule.recurs(2)), Idempotency.withIdempotencyKey("r-129"))
    if (seen.flaky!.length !== 3 || seen.flaky![0] !== "r-129" || new Set(seen.flaky).size !== 3 || got !== seen.flaky![2]) yield* fail(`answered ${got}, the attempts read ${JSON.stringify(seen.flaky)}`)
  }))
  yield* check("ADV129C-4 an actor's request reads a key derived from its invocation's, another for another invocation", Effect.gen(function* () {
    const c = yield* Actor.client(Asker)()
    const a = yield* c.go().pipe(Idempotency.withIdempotencyKey("a-129"))
    const b = yield* c.go().pipe(Idempotency.withIdempotencyKey("b-129"))
    if (a === b || [a, b].some((k) => ["a-129", "b-129", "undefined", "", "failed"].includes(k))) yield* fail(`the requests read ${JSON.stringify([a, b])}`)
  }))
})

Effect.runPromise(program.pipe(Effect.provide(env))).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
