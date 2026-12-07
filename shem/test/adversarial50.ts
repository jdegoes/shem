/**
 * Adversarial regressions, pass 50: each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { Effect, Exit, Layer } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Harness, Model, ShemProvider, Workspace } from "../src/shem/index.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"
import * as WorkspaceLocal from "../src/shem/WorkspaceLocal.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "8 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const show = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? `ok ${JSON.stringify(e.value)}` : Exit.hasInterrupts(e) ? "interrupted" : "failed"
const wsRun = (impl: Layer.Layer<any, never, any>, ops: (w: any) => Effect.Effect<Array<string>, never, never>) => Effect.gen(function* () {
  const w = yield* Actor.create(Workspace.Workspace)({ name: "w" })
  return yield* ops(w)
}).pipe(Effect.provide(impl.pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<Array<string>>
const local = () => ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceLocal.layer(mkdtempSync(join(tmpdir(), "shem-adv50-")))))

// ---------------------------------------------------------------- ADV50-1
// "Every implementation follows the same rules" (the guide, Workspaces and tools); decision 231 made
// WorkspaceMemory refuse a `..` that climbs above the workspace's root "wherever it comes back", as
// `Workspace.files` (`norm`) does. WorkspaceLocal still resolves lexically (WorkspaceLocal.ts `inside`:
// `resolve(dir, path)`, then `within(dir, full)`), so `../<its directory's name>/z` lands back inside and is
// written and read; the directory's name is a digest of the key (`derive(workspace)`), which any command shows
// (`pwd`). `Workspace.files` refuses the same path.
const adv1 = check("ADV50-1 WorkspaceLocal refuses a path whose .. climbs above the workspace and comes back (../<its directory>/z), as Workspace.files does", Effect.gen(function* () {
  const ops = (p: string) => (w: any) => Effect.gen(function* () {
    return [
      `write: ${show(yield* Effect.exit(w.write({ path: p, content: "Z" })))}`,
      `read: ${show(yield* Effect.exit(w.read({ path: p })))}`,
      `list: ${show(yield* Effect.exit(w.list({ path: `${p}/..` })))}`
    ]
  })
  let path = ""
  const loc = yield* wsRun(local(), (w) => Effect.gen(function* () {
    path = `../${basename((yield* w.exec({ command: "pwd" })).stdout.trim())}/z`
    return yield* ops(path)(w)
  }) as never)
  const files = yield* wsRun(ShemProvider.host(Workspace.files), ops(path) as never)
  assert.deepEqual({ path, loc }, { path, loc: files })
}) as never)

// ---------------------------------------------------------------- ADV50-2
// Decision 231: "The sandbox adapters check an upload's paths before writing any, so a refused upload writes
// nothing". WorkspaceLocal's check (`uploadable`) asks `stat` whether each parent is a file; a parent that is a
// dangling symbolic link (inside the workspace, so `inside` accepts it) makes `stat` fail, so it passes as "no
// file there", and the upload writes its files one by one: `a` is written, then `mkdir(dirname("dang/x"))`
// fails (ENOENT) and the upload is refused, leaving `a` behind.
const adv2 = check("ADV50-2 WorkspaceLocal: an upload refused because a parent is a dangling link writes none of its files", Effect.gen(function* () {
  const r = yield* wsRun(local(), (w) => Effect.gen(function* () {
    yield* w.exec({ command: "ln -s nowhere dang" })
    return [
      `upload: ${show(yield* Effect.exit(w.upload({ files: { a: "A", "dang/x": "X" } })))}`,
      `read a: ${show(yield* Effect.exit(w.read({ path: "a" })))}`
    ]
  }) as never)
  // refused (it cannot be written), and nothing of it written
  assert.notEqual(r[0], "upload: ok undefined")
  assert.equal(r[1], "read a: failed")
}) as never)

// ---------------------------------------------------------------- ADV50-3
// `Harness.native`'s `contextFiles` are "read from the workspace into the system prompt" (the guide). Every
// file is read at once (Harness.ts `start`: one `ctx:<file>` request each) and `onContext` appends each as
// its answer arrives (`context: [...c.state.context, { file, text }]`), so the system prompt's order is the
// order the reads finished in: a slower read (a bigger file, a remote sandbox) moves its file after the
// others, and the same harness gets a different system prompt from run to run (and a different one on
// Workspace.files, whose reads answer in order).
const adv3 = check("ADV50-3 Harness.native puts its context files in the system prompt in the order listed, whichever read answers first", Effect.gen(function* () {
  const model = Model.scripted((a) => ({ text: a.system }))
  const slowRead = Fn.implement(Workspace.Sandbox.read)(({ path }) => Effect.as(Effect.sleep(path === "A.md" ? 200 : 0), `text of ${path}`))
  const env = Layer.mergeAll(
    ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(slowRead), Layer.provide(WorkspaceMemory.layer)),
    ShemProvider.host(Harness.native({ contextFiles: ["A.md", "B.md"] })).pipe(Layer.provide(model))
  ).pipe(Layer.provideMerge(ShemProvider.memory))
  const text = yield* (Effect.gen(function* () {
    const ws = yield* Actor.create(Workspace.Workspace)({ name: "w" })
    const h = yield* Actor.create(Harness.Harness)({ instructions: "I", workspace: Actor.idOf(ws) })
    return ((yield* Ch.runDrain(h.prompt({ text: "hi" }))) as Harness.Reply).text
  }).pipe(Effect.provide(env)) as Effect.Effect<string>)
  assert.equal(text, "I\n\n# A.md\n\ntext of A.md\n\n# B.md\n\ntext of B.md")
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
  yield* adv3
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
