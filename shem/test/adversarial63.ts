/**
 * Adversarial regressions, pass 63: each check is a bug an adversarial read
 * found (it failed before its fix; decision 245). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, ShemProvider, Workspace } from "../src/shem/index.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV63-1
// "Every implementation follows the same rules" (the guide), and decision 195/ADV13-4: writing the workspace itself
// (`/`, `""`, `.`) is a defect. WorkspaceMemory's `writeFile` (WorkspaceMemory.ts) refuses it only when `test -d
// /workspace` succeeds, but `/workspace` is made only by `ready` (exec and list), never by write or upload. On a fresh
// workspace, the first write of "/" runs `mkdir -p /` and then writes a FILE at /workspace: the write succeeds, `read`
// of "/" answers its text, and the workspace is broken for good (every exec answers `cd: /workspace: Not a directory`,
// every listing is empty). `Workspace.files` and WorkspaceLocal refuse the write (a defect); ADV13-4 wrote a file
// first, so /workspace existed.
const adv1 = check("ADV63-1 WorkspaceMemory: writing the workspace itself on a fresh workspace is refused, and the shell still works", Effect.gen(function* () {
  const run = (impl: Layer.Layer<any, never, any>) => Effect.gen(function* () {
    const w = yield* Actor.create(Workspace.Workspace)({ name: "w" })
    const root = yield* Effect.exit(w.write({ path: "/", content: "x" }))   // the first thing done: /workspace not yet made
    const up = yield* Effect.exit(w.upload({ files: { "": "y" } }))
    const read = yield* Effect.exit(w.read({ path: "." }))
    return `write /: ${root._tag}; upload "": ${up._tag}; read .: ${read._tag}`
  }).pipe(Effect.provide(impl.pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<string>
  const files = yield* run(ShemProvider.host(Workspace.files))
  const memory = yield* run(ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer)))
  assert.equal(memory, files)
  // and the in-memory workspace's shell still runs in its directory
  const exec = yield* Effect.gen(function* () {
    const w = yield* Actor.create(Workspace.Workspace)({ name: "w2" })
    yield* Effect.exit(w.write({ path: "/", content: "x" }))
    return yield* w.exec({ command: "echo ok" })
  }).pipe(Effect.provide(ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer), Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<{ stdout: string; code: number }>
  assert.deepEqual({ stdout: exec.stdout, code: exec.code }, { stdout: "ok\n", code: 0 })
}) as never)

// ---------------------------------------------------------------- ADV63-2
// Decision 245: a union definition's constructor call gives a void member the others' constructor (it takes any, as
// its `Schema.Void` does). The upsert keyed it as `upsert:null`, another actor than the `upsert:` named with none.
const CV63 = Actor.define("cv63r", { methods: { go: { result: Schema.Number } } })
const DA63 = Actor.define("da63r", { make: { a: Schema.Number }, methods: { go: { result: Schema.Number } } })
const adv2 = check("ADV63-2 Actor.upsert: a void constructor given a value keys as one given none", Effect.sync(() => {
  const pick = (c: boolean) => c ? CV63 : DA63
  const given = Actor.upsert(pick(true))({ a: 1 })
  const none = Actor.upsert(CV63)()
  assert.equal(given.key, none.key)
}))

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
