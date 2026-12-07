/**
 * Property suite: what an implementation reads of its invocation, whatever context its Layer was built in (pass 128).
 * A function's Layer (`Fn.implement`) keeps the services it was built with, so its implementation can use them when
 * it is called. It kept every one, the idempotency key included: a Layer built inside a region with a key
 * (`Effect.provide(price)` under `Idempotency.withIdempotencyKey`) gave each call that key in place of the call's
 * own, so an implementation read another invocation's key ("in an implementation: const key = yield*
 * Effect.service(Idempotency.IdempotencyKey)", the guide's Idempotency keys), and `Policy.retry`'s attempts, each
 * with a key derived from the call's, all read it. `Fn.intercept` kept its context the same way.
 *
 * Dimensions (decision 289, every combination): the implementation (one value, a stream), how it is wrapped (as
 * `Fn.implement` makes it, intercepted by `Fn.intercept`, with a policy: a one-value function's only), how it is
 * called (its client, under `Policy.retry`: one value only, `trigger`: one value only, `Http.handler` with an
 * `Idempotency-Key` header, a hosted actor's request), and the context its Layers are built in (no key, another
 * key). The callee fails its first attempt under `Policy.retry`, so a second attempt is made.
 *
 * The oracle: the implementation reads its invocation's key: the call's own (through its client and over HTTP),
 * each attempt's derived key under `Policy.retry` (the first the call's own; never two alike), and never the key its
 * Layer was built under.
 *
 * Environment: `SHEM_PROPERTY_SEED`.
 */
import { Cause, Effect, Exit, Layer, Logger, Schedule, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Child, Fn, Http, Idempotency, Policy, ShemProvider } from "../../src/shem/index.js"
import type { Failure } from "./common.js"
import { fail, finish } from "./common.js"
import { combinations, Coverage, dimension, shapePass } from "./shapes.js"

const IMPLS = ["one value", "stream"] as const
const WRAPS = ["as implemented", "intercepted", "with a policy"] as const
const PATHS = ["client", "Policy.retry", "trigger", "Http.handler", "an actor's request"] as const
const BUILDS = ["no key", "another key"] as const
interface Case { readonly impl: typeof IMPLS[number]; readonly wrap: typeof WRAPS[number]; readonly path: typeof PATHS[number]; readonly build: typeof BUILDS[number] }

const BUILD_KEY = "built-under-this-key"
const CALL_KEY = "the-call-s-own-key"
let made = 0

const runCase = (cs: Case): Effect.Effect<Failure | undefined> => Effect.suspend(() => {
  const name = `bctx${made++}`
  const seen: Array<string | undefined> = []
  const stream = cs.impl === "stream"
  const F = (stream ? Fn.define(name, { yields: Schema.String, error: Schema.String }) : Fn.define(name, { result: Schema.String, error: Schema.String })) as Fn.Fn<any>
  // (it fails its first attempt under `Policy.retry`, so a second, with a derived key, is made)
  const read = Effect.flatMap(Effect.service(Idempotency.IdempotencyKey), (k) => {
    seen.push(k)
    return cs.path === "Policy.retry" && seen.length === 1 ? Effect.fail("again") : Effect.succeed(String(k))
  })
  const run = (): unknown => stream ? Ch.fromEffect(read) : read
  const implemented = cs.wrap === "with a policy" ? (Fn.implement as any)(F)(run, { timeout: "10 seconds" }) : (Fn.implement as any)(F)(run)
  const impl = (cs.wrap === "intercepted" ? (Fn.intercept as any)(F, (_a: unknown, next: unknown) => next)(implemented) : implemented) as Layer.Layer<never>
  const call = (c: any): Effect.Effect<unknown, unknown> => stream ? Ch.runDrain(c()) : c()
  let program: Effect.Effect<unknown, unknown, never>
  if (cs.path === "an actor's request") {
    const A = Actor.define(`${name}a`, { methods: { go: {} } }) as any
    const a = (Actor.implement as any)(A)({ methods: { go: Child.invocation(A.methods.go, {
      children: { f: Child.one(F) },
      on: { start: ({ client }: any) => [client(F)()], done: { f: ({ succeed }: any) => [succeed()] } } }) } })
    const env = (ShemProvider.host as any)(a).pipe(Layer.provide(impl), Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<never>
    program = Effect.flatMap((Actor.client as any)(A)() as Effect.Effect<any>, (c) => c.go().pipe(Idempotency.withIdempotencyKey(CALL_KEY))).pipe(Effect.provide(env)) as Effect.Effect<unknown, unknown, never>
  } else if (cs.path === "Http.handler") {
    program = Effect.flatMap((Http.handler as any)(F) as Effect.Effect<Http.Handler>, (h) => Effect.promise(async () => {
      const r = await h(new Request(`http://shem/fn/${name}`, { method: "POST", headers: { "idempotency-key": CALL_KEY } }))
      return r.text()
    })).pipe(Effect.provide(Layer.merge(impl, ShemProvider.memory) as Layer.Layer<never>)) as Effect.Effect<unknown, unknown, never>
  } else {
    const c = Fn.client(F) as Effect.Effect<any>
    program = Effect.flatMap(c, (client) =>
      cs.path === "client" ? call(client).pipe(Idempotency.withIdempotencyKey(CALL_KEY))
      : cs.path === "Policy.retry" ? call(client).pipe(Policy.retry(Schedule.recurs(2)), Idempotency.withIdempotencyKey(CALL_KEY))
      : Effect.andThen(client.trigger().pipe(Idempotency.withIdempotencyKey(CALL_KEY)), Effect.repeat(Effect.sleep("5 millis"), { until: () => seen.length > 0, times: 400 }))
    ).pipe(Effect.provide(impl)) as Effect.Effect<unknown, unknown, never>
  }
  const built = cs.build === "another key" ? program.pipe(Idempotency.withIdempotencyKey(BUILD_KEY)) : program
  return Effect.gen(function* () {
    const exit = yield* Effect.exit(Effect.timeout(built.pipe(Effect.provide(Logger.layer([]))), "3 seconds"))
    if (Exit.isFailure(exit)) return fail(`the call failed: ${String(Cause.squash(exit.cause)).split("\n")[0]}`)
    if (seen.length === 0) return fail("the implementation never ran")
    if (seen.includes(BUILD_KEY)) return fail(`the implementation read ${JSON.stringify(seen)}: the key its Layer was built under, not its invocation's`)
    if ((cs.path === "client" || cs.path === "Http.handler") && !(seen.length === 1 && seen[0] === CALL_KEY))
      return fail(`the implementation read ${JSON.stringify(seen)}, not the call's own key`)
    if (cs.path === "Policy.retry" && !(seen.length === 2 && seen[0] === CALL_KEY && typeof seen[1] === "string" && seen[1] !== CALL_KEY))
      return fail(`the attempts read ${JSON.stringify(seen)}, not the call's key and then a key derived from it`)
    if (seen.some((k) => typeof k !== "string" || k === "")) return fail(`the implementation read ${JSON.stringify(seen)}: an invocation without a key`)
    return undefined
  }).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`the case failed: ${String(Cause.squash(cause)).split("\n")[0]}`))))
})

finish(Effect.gen(function* () {
  const dims = [dimension("impl", IMPLS), dimension("wrap", WRAPS), dimension("path", PATHS), dimension("build", BUILDS)]
  const cov = new Coverage("build-context", dims)
  // (a policy, `Policy.retry` and `trigger` take one-value functions only)
  const rows = combinations(dims).filter((row) => !(row["impl"] === "stream" && (row["wrap"] === "with a policy" || row["path"] === "Policy.retry" || row["path"] === "trigger")))
  yield* shapePass("build-context: an implementation reads its invocation's idempotency key, whatever key its Layer was built under, however it is wrapped and called", cov, rows,
    (row): Case => ({ impl: row["impl"] as Case["impl"], wrap: row["wrap"] as Case["wrap"], path: row["path"] as Case["path"], build: row["build"] as Case["build"] }),
    runCase, (x) => `${x.impl} / ${x.wrap} / ${x.path} / built with ${x.build}`)
  cov.report()
}))
