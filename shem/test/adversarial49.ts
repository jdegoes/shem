/**
 * Adversarial regressions, pass 49: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Fiber, Layer, Schema, Scope } from "effect"
import { Actor, Fn, ShemProvider, TestRuntime, Timer, Workspace, Call, Method } from "../src/shem/index.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"
import * as WorkspaceLocal from "../src/shem/WorkspaceLocal.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "8 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const onMemory = (app: Layer.Layer<any, any, any>, store: Layer.Layer<any>) =>
  app.pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(store)) as Layer.Layer<any>

// ---------------------------------------------------------------- ADV49-1
// "Effect programs (clients, `create`, `trigger`, ...) run on the first two, the same program on either"
// (the guide, Providers). On memory, `Actor.create` and `trigger` deliver before they return (LocalSystem
// `create` / `open` drain the queue). On Cluster they only fork the delivery (ClusterProvider.ts `start` and
// `trigger` call `send`, whose `ordered` forks `run(... Deliver ...)`) and return at once; the first Deliver
// to an entity takes tens of milliseconds, so a program whose scope ends right after (a CLI command, a
// request handler) loses it: the trigger never runs, and the created id is recorded as created
// (`~created/...`) while its `init` never arrives, so after a restart every call to it ends interrupted
// ("no actor ...: never created").
const Made = Actor.define("adv49made", { make: { start: Schema.Number }, methods: { get: { result: Schema.Number }, inc: {} } })
const made = Actor.implement(Made)({ state: Schema.Number, methods: {
  get: ({ state, succeed }) => [succeed(state)],
  inc: ({ state }) => ({ state: state + 1 }) },
  on: { start: ({ argument: { start } }) => ({ state: start }) } })
const adv1 = check("ADV49-1 Cluster: a creation and a trigger made just before the provider's scope ends are delivered, as on memory (memory half; the Cluster half is in code/shem-cluster)", Effect.gen(function* () {
  const run = (env: (store: Layer.Layer<any>) => Layer.Layer<any>) => Effect.scoped(Effect.gen(function* () {
    const sctx = yield* Layer.build(ShemProvider.memoryStore)
    const store = Layer.succeedContext(sctx) as Layer.Layer<any>
    const id = yield* (Effect.gen(function* () {
      const c = yield* Actor.create(Made)({ start: 7 })
      yield* c.inc.trigger()
      return Actor.idOf(c)
    }).pipe(Effect.provide(env(store))) as Effect.Effect<any>)
    const after = yield* (Effect.exit(Effect.gen(function* () {
      return yield* Actor.fromId(Made)(id).get()
    }).pipe(Effect.timeout("3 seconds"))).pipe(Effect.provide(env(store))) as Effect.Effect<Exit.Exit<number, unknown>>)
    return Exit.isSuccess(after) ? after.value : "interrupted"
  }))
  const memory = yield* run((s) => onMemory(ShemProvider.host(made), s))
  assert.deepEqual({ memory }, { memory: 8 })
}) as never, "15 seconds")

// ---------------------------------------------------------------- ADV49-2
// "A provider lives as long as its Layer's scope: when that ends, its running calls are interrupted" (the
// guide, Providers). On memory a call from Effect code still waiting is interrupted at once (LocalSystem
// `stop` ends its listeners). On Cluster the caller waits in its `ShemCall` entity's `Await`
// (ClusterProvider.ts, `Await` is `Rpc.fork(Deferred.await(waiting))`), a request not annotated
// `ClusterSchema.InterruptOnTermination`, so Sharding's shutdown waits `entityTerminationTimeout` (15 s) for it
// before giving up: closing the provider's scope blocks for 15 seconds whenever a call is in flight.
const Slow = Fn.define("adv49.slow", { result: Schema.Number })
const slow = Fn.implement(Slow)(() => Effect.as(Effect.sleep("2 seconds"), 1))
const Boss = Actor.define("adv49boss", { methods: { go: { result: Schema.Number } } })
const boss = Actor.implement(Boss)({ methods: { go: Method.implement(Boss.methods.go)({
  calls: { s: Call.one(Slow) },
  on: { start: ({ request }) => [request.s(undefined)], response: { s: ({ response, succeed, interrupt, caller }) => [Exit.isSuccess(response) ? succeed(response.value) : interrupt(caller)] } }
}) } })
const adv2 = check("ADV49-2 Cluster: ending the provider's scope with a call in flight interrupts the call at once (not after 15 seconds), as on memory (memory half; the Cluster half is in code/shem-cluster)", Effect.gen(function* () {
  const run = (env: Layer.Layer<any>) => Effect.gen(function* () {
    const scope = yield* Scope.make()
    const ctx = yield* Layer.buildWithScope(env, scope)
    const caller = yield* Effect.forkDetach(Effect.gen(function* () { return yield* Actor.client(Boss)().go() }).pipe(Effect.provideContext(ctx)) as Effect.Effect<number, unknown>)
    yield* Effect.sleep("300 millis")   // the call is waiting on the slow function
    const t0 = Date.now()
    const closed = yield* Effect.exit(Effect.timeout(Scope.close(scope, Exit.void), "3 seconds"))
    const took = Date.now() - t0
    const exit = yield* Fiber.await(caller).pipe(Effect.timeout("1 second"), Effect.exit)
    return { closedWithin3s: Exit.isSuccess(closed), callerInterrupted: Exit.isSuccess(exit) && Exit.isFailure(exit.value) && Exit.hasInterrupts(exit.value), took: took < 3000 ? "fast" : `${took} ms` }
  })
  const app = ShemProvider.host(boss).pipe(Layer.provide(slow))
  const memory = yield* run(app.pipe(Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<any>)
  const want = { closedWithin3s: true, callerInterrupted: true, took: "fast" }
  assert.deepEqual({ memory }, { memory: want })
}) as never, "25 seconds")

// ---------------------------------------------------------------- ADV49-3, ADV49-4
// "Every implementation follows the same rules" (the guide, Workspaces and tools).
// 3: a path that leaves the workspace is a defect. `Workspace.files` (`norm`) and WorkspaceLocal (its directory is
//    a digest) refuse `../workspace/z`; WorkspaceMemory resolves it against its own home, `/workspace`
//    (WorkspaceMemory.ts `at`: `posix.resolve(HOME, path)`, checked only after resolving), so it lands back
//    inside and is written: which paths leave depends on the adapter's private directory name.
// 4: an upload holding a file under a file (`{ "r/s", "r" }`) is refused by all three (decision 230), but the
//    sandbox adapters write its files one by one (`Effect.forEach(... writeFile)`), so the files before the
//    refused one stay written, while `Workspace.files` (`placed`, before any write) keeps none: after the same
//    refused upload, `read("r/s")` answers the text on the sandboxes and "not found" on `Workspace.files`.
const wsRun = (impl: Layer.Layer<any, never, any>, ops: (w: any) => Effect.Effect<Array<string>, never, never>) => Effect.gen(function* () {
  const w = yield* Actor.create(Workspace.Workspace)({ name: "w" })
  return yield* ops(w)
}).pipe(Effect.provide(impl.pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<Array<string>>
const show = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? `ok ${JSON.stringify(e.value)}` : Exit.hasInterrupts(e) ? "interrupted" : "failed"
const three = (ops: (w: any) => Effect.Effect<Array<string>, never, never>) => Effect.gen(function* () {
  const root = mkdtempSync(join(tmpdir(), "shem-adv49-"))
  return {
    files: yield* wsRun(ShemProvider.host(Workspace.files), ops),
    memory: yield* wsRun(ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer)), ops),
    local: yield* wsRun(ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceLocal.layer(root))), ops)
  }
})
const adv3 = check("ADV49-3 WorkspaceMemory refuses a path that leaves the workspace and comes back (../workspace/z), as Workspace.files and WorkspaceLocal do", Effect.gen(function* () {
  const r = yield* three((w) => Effect.gen(function* () {
    return [
      `write ../workspace/z: ${show(yield* Effect.exit(w.write({ path: "../workspace/z", content: "Z" })))}`,
      `read z: ${show(yield* Effect.exit(w.read({ path: "z" })))}`,
      `list: ${show(yield* Effect.exit(w.list({ path: "" })))}`
    ]
  }) as never)
  assert.deepEqual(r.memory, r.files)
  assert.deepEqual(r.local, r.files)
}) as never)
const adv4 = check("ADV49-4 an upload refused for a file under a file leaves the same files on every workspace implementation", Effect.gen(function* () {
  const r = yield* three((w) => Effect.gen(function* () {
    return [
      `upload r/s, r: ${show(yield* Effect.exit(w.upload({ files: { "r/s": "S", "r": "R" } })))}`,
      `read r/s: ${show(yield* Effect.exit(w.read({ path: "r/s" })))}`,
      `upload t, t/u: ${show(yield* Effect.exit(w.upload({ files: { "t": "T", "t/u": "U" } })))}`,
      `read t: ${show(yield* Effect.exit(w.read({ path: "t" })))}`,
      `list: ${show(yield* Effect.exit(w.list({ path: "" })))}`
    ]
  }) as never)
  assert.deepEqual(r.memory, r.files)
  assert.deepEqual(r.local, r.files)
}) as never)

// ---------------------------------------------------------------- ADV49-5 (from the type pass, decision 231)
// TestRuntime as a provider: a second, different implementation of a registered actor type is refused (the
// same one again is one), and so is providing Shem's own definitions (the runtime answers them itself).
const Reg5 = Actor.define("reg495", { methods: { go: { result: Schema.Number } } })
const regA = Actor.implement(Reg5)({ methods: { go: ({ succeed }) => [succeed(1)] } })
const regB = Actor.implement(Reg5)({ methods: { go: ({ succeed }) => [succeed(2)] } })
const adv5 = check("ADV49-5 TestRuntime refuses a second implementation of an actor type, and providing Shem's own definitions", Effect.sync(() => {
  const refused = (f: () => unknown) => { try { f(); return false } catch { return true } }
  const rt = () => new TestRuntime()
  assert.deepEqual({
    other: refused(() => rt().register(regA).register(regB)),
    same: refused(() => rt().register(regA).register(regA)),
    sleep: refused(() => rt().provide(Timer.Sleep as never, (() => ({ ok: true, result: undefined })) as never)),
    create: refused(() => rt().provide(Actor.create(Reg5) as never, (() => ({ ok: true, result: undefined })) as never))
  }, { other: true, same: false, sleep: true, create: true })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
  yield* adv3
  yield* adv4
  yield* adv5
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
