/**
 * Adversarial regressions, pass 48: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider, Timer, Workspace, Call } from "../src/shem/index.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "8 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV48-1
// "Every implementation follows the same rules" (the guide, Workspaces and tools). The sandbox adapters refuse,
// as a filesystem does, a file under a file and a file over a directory (WorkspaceMemory `writeFile`, as
// WorkspaceLocal; decision 194): the write is a defect and its caller is interrupted. `Workspace.files` keeps its
// files as a flat record keyed by normalized path (Workspace.ts `write`, `upload`: `fileKey` checks only the
// root), so it writes `a/b` under the file `a`, and `d` over the directory `d/` (after `d/e`): both succeed, and
// `read("d")` answers a file the sandboxes call a directory ("not found").
const adv1 = check("ADV48-1 Workspace.files refuses a file under a file and a file over a directory, as the sandbox adapters do", Effect.gen(function* () {
  const run = (impl: Layer.Layer<any, never, any>) => Effect.gen(function* () {
    const w = yield* Actor.create(Workspace.Workspace)({ name: "w" })
    const out: Array<string> = []
    out.push(`write a: ${(yield* Effect.exit(w.write({ path: "a", content: "A" })))._tag}`)
    out.push(`write a/b: ${(yield* Effect.exit(w.write({ path: "a/b", content: "B" })))._tag}`)
    out.push(`write d/e: ${(yield* Effect.exit(w.write({ path: "d/e", content: "E" })))._tag}`)
    out.push(`write d: ${(yield* Effect.exit(w.write({ path: "d", content: "D" })))._tag}`)
    out.push(`upload x, x/y: ${(yield* Effect.exit(w.upload({ files: { "x": "X", "x/y": "Y" } })))._tag}`)
    const read = yield* Effect.exit(w.read({ path: "d" }))
    out.push(`read d: ${Exit.isSuccess(read) ? JSON.stringify(read.value) : "failed"}`)
    return out.join("; ")
  }).pipe(Effect.provide(impl.pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<string>
  const memory = yield* run(ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer)))
  const files = yield* run(ShemProvider.host(Workspace.files))
  assert.equal(files, memory)
}) as never)

// ---------------------------------------------------------------- ADV48-2
// "A provider lives as long as its Layer's scope: when that ends, its running calls are interrupted and it
// writes nothing more to its store" (the guide, Providers). Decision 220 made memory and SQLite interrupt the
// function calls still running (LocalSystem `stop` interrupts each port), and made Cluster write nothing more,
// but Cluster's finalizer (ClusterProvider.ts, `provider`: `Effect.addFinalizer(... stopped = true)`) only sets
// the flag: each call runs on a fiber forked with `Effect.runForkWith(services)` (`run`, in `send`'s "function"
// case), detached from the provider's scope and kept in `calls`, which nothing interrupts. So a function an actor
// called keeps running, and completes its side effect, after its provider is gone.
// (judged on states, not times: the scope ends once the call has started, and the call, a minute long, can only end
// by its interruption; under load the scope's end took longer than a 300 ms call, which then ended first)
const slowLog: Array<string> = []
const Slow = Fn.define("adv48.slow", {})
const slow = Fn.implement(Slow)(() => Effect.sync(() => { slowLog.push("started") }).pipe(
  Effect.andThen(Effect.sleep("60 seconds")),
  Effect.andThen(Effect.sync(() => { slowLog.push("done") })),
  Effect.onInterrupt(() => Effect.sync(() => { slowLog.push("interrupted") }))))
/** Waits until `ok()` holds, for at most 3 s. */
const until = (ok: () => boolean) => Effect.gen(function* () {
  const end = Date.now() + 3000
  while (!ok() && Date.now() < end) yield* Effect.sleep("10 millis")
})
const Boss = Actor.define("adv48boss", { methods: { go: {} } })
const boss = Actor.implement(Boss)({ calls: { s: Call.one(Slow) }, methods: { go: ({ request }) => [request.s(undefined)] } })
const adv2 = check("ADV48-2 Cluster: a function call still running when the provider's scope ends is interrupted, as on memory (memory half; the Cluster half is in code/shem-cluster)", Effect.gen(function* () {
  const run = (env: Layer.Layer<any, never, never>) => Effect.gen(function* () {
    slowLog.length = 0
    yield* (Effect.gen(function* () {
      const c = Actor.client(Boss)()
      yield* c.go.trigger()
      yield* until(() => slowLog.includes("started"))   // the call is running when the scope ends
    }).pipe(Effect.provide(env)) as Effect.Effect<void>)
    yield* until(() => slowLog.length > 1)
    return [...slowLog]
  })
  const app = ShemProvider.host(boss).pipe(Layer.provide(slow))
  const memory = yield* run(app.pipe(Layer.provideMerge(ShemProvider.memory)) as never)
  assert.deepEqual({ memory }, { memory: ["started", "interrupted"] })
}) as never)

// ---------------------------------------------------------------- ADV48-3, ADV48-4 (from the type pass, decision 230)
// Two `host` Layers of one actor type, by different implementations: one would never run, so the second is
// refused when built (the same implementation built twice still is one); and `Fn.implement` of Shem's own
// definitions (every host answers them itself) is refused, for a helper generic over its signature too.
const Twice3 = Actor.define("twice483", { methods: { go: { result: Schema.Number } } })
const twiceA = Actor.implement(Twice3)({ methods: { go: ({ succeed }) => [succeed(1)] } })
const twiceB = Actor.implement(Twice3)({ methods: { go: ({ succeed }) => [succeed(2)] } })
const adv3 = check("ADV48-3 two host Layers of one actor type, by different implementations, are refused when built", Effect.gen(function* () {
  const go = (l: Layer.Layer<any, never, ShemProvider.ShemProvider>) => Effect.exit(Effect.scoped(Layer.build(l.pipe(Layer.provide(ShemProvider.memory)) as never)))
  const two = yield* go(Layer.mergeAll(ShemProvider.host(twiceA), ShemProvider.host(twiceB)))
  const same = yield* go(Layer.mergeAll(ShemProvider.host(twiceA), ShemProvider.host(twiceA)))
  assert.deepEqual({ two: two._tag, same: same._tag }, { two: "Failure", same: "Success" })
}) as never)
const adv4 = check("ADV48-4 Fn.implement of Shem's own definitions (Timer.Sleep, a creation) is refused", Effect.sync(() => {
  const refused = (f: () => unknown) => { try { f(); return false } catch { return true } }
  const generic = (d: Fn.Fn<any>) => Fn.implement(d)
  assert.deepEqual([refused(() => generic(Timer.Sleep)), refused(() => generic(Actor.create(Twice3)))], [true, true])
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
  yield* adv3
  yield* adv4
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
