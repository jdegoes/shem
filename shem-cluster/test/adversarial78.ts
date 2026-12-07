/**
 * Adversarial regressions, pass 78, on Effect Cluster (the Cluster check of
 * code/shem/test/adversarial78.ts's ADV78-2): each check is a bug an adversarial read found (it failed before its
 * fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import { TestRunner } from "effect/cluster"
import { Actor, Child, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV78-2
// A stopping turn's `succeed` whose value its method's Schema refuses (1.5 for a `Schema.Int` result) is encoded by
// the host for the whole turn that removes the node (host.ts `plan` → `endOn`), outside what the engine's `remove`
// contains (decision 260): the root's `kill`, which interrupts the invocation, crashes and is undone, every time,
// and the invocation stays, its caller never answered. Cluster runs the same host.
const Stuck = Actor.define("adv78cstuck", { methods: { go: { result: Schema.Int }, kill: { result: Schema.Number } } })
const stuck = Actor.implement(Stuck)({
  methods: {
    go: Child.invocation(Stuck.methods.go, { on: { stopping: ({ succeed }: any) => [succeed(1.5)] } } as never),
    kill: ({ serving, interrupt, succeed }: any) => [...Object.values(serving.go).map((h: any) => interrupt(h)), succeed(Object.keys(serving.go).length)]
  }
} as never)
const adv2 = check("ADV78-2 Cluster: a stopping succeed whose value does not encode is that node's defect: the removal goes on", Effect.gen(function* () {
  const c: any = yield* Actor.client(Stuck)()
  const f = yield* Effect.forkChild(Effect.exit(c.go() as Effect.Effect<number>))
  yield* Effect.sleep("300 millis")
  const k1 = yield* Effect.exit(c.kill() as Effect.Effect<number>)
  const k2 = yield* Effect.exit(c.kill() as Effect.Effect<number>)
  const g = yield* Effect.exit(Effect.timeout(Fiber.join(f), "3 seconds"))
  const show = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? `= ${e.value}` : "interrupted"
  assert.deepEqual({ go: Exit.isSuccess(g) ? show(g.value) : "waiting", k1: show(k1), k2: show(k2) }, { go: "interrupted", k1: "= 1", k2: "= 0" })
}).pipe(Effect.provide(ShemProvider.host(stuck as never).pipe(Layer.provideMerge(ShemCluster.provider),
  Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore)))) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
