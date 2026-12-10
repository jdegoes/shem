/**
 * Adversarial regressions, pass 34, on Effect Cluster (the Cluster checks of
 * code/shem/test/adversarial34.ts): each check is a bug an adversarial read
 * found (it failed before its fix; decision 216). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Option, Schema } from "effect"
import { TestRunner } from "effect/cluster"
import * as ShemCluster from "../src/shem-cluster.js"
import { Actor, Fn, Http, ShemProvider } from "shem"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const built = (f: () => unknown): string => { try { f(); return "built" } catch (e) { return `threw: ${String(e).slice(0, 90)}` } }

// ---------------------------------------------------------------- ADV34-4
// An actor for an argument that cannot start (its `on.start` throws, or its first state does not encode: decision 212,
// "the actor does not start, and its callers hear interruption, on every provider"). On Effect Cluster the
// call is answered interrupted (ClusterProvider `start` returns the argument id; the entity's `absent` answers
// the invocation `Interrupt`), Cloudflare's Worker answers 409 (shem-cloudflare/test/adversarial30.mjs CF1,
// "answered interrupted (409), as on memory"), and `TestRuntime`'s message client hears the interruption
// (decision 211). On memory (and SQLite) `provider.start` throws instead (launch.ts `start`: `if
// (!sys.ensure(id)) throw new Error("no actor ...")`, inside `Effect.sync`): the typed client's call dies (its
// `spawn` dies before any invocation), and `Http.handler`, reading the failed start as an unknown actor,
// answers 404 `{"error":"no such actor"}`, not 409.
const Thr4 = Actor.define("thr344", { methods: { get: { result: Schema.Number } } })
const thr4 = Actor.implement(Thr4)({ state: Schema.Number, methods: { get: ({ succeed }) => [succeed(1)] },
  on: { start: () => ({ state: ((): number => { throw new Error("no") })() }) } })
const kind4 = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? "succeeded" : Exit.hasInterrupts(e) ? "interrupted" : Exit.hasDies(e) ? "died" : "failed"
const call4 = Effect.map(Effect.exit(Effect.timeout(Actor.client(Thr4)().get(), "2 seconds")), kind4)
const adv344 = check("ADV34-4 memory: an actor for an argument that cannot start is answered interrupted (409 over Http.handler), as on Cluster, Cloudflare and TestRuntime, not a die or a 404", Effect.gen(function* () {
  const onMemory = yield* Effect.gen(function* () {
    const client = yield* call4
    const handle = yield* (Http.handler(Thr4) as unknown as Effect.Effect<Http.Handler>)
    const r = yield* Effect.promise(() => handle(new Request(`http://shem/thr344/${encodeURIComponent("arg:")}/get`, { method: "POST" })))
    return { client, http: { status: r.status, body: yield* Effect.promise(() => r.text()) } }
  }).pipe(Effect.provide(ShemProvider.host(thr4).pipe(Layer.provideMerge(ShemProvider.memory))))
  const onCluster = yield* (call4.pipe(Effect.provide(ShemProvider.host(thr4).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore)))) as Effect.Effect<string>)
  assert.deepEqual({ onCluster, onMemory }, { onCluster: "interrupted", onMemory: { client: "interrupted", http: { status: 409, body: JSON.stringify({ interrupted: true }) } } })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv344
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
