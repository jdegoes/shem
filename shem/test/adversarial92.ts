/**
 * Adversarial regressions, pass 92: each check is a bug an adversarial read
 * found (each failed before its fix). Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, ShemProvider, TestRuntime, Workspace } from "../src/shem/index.js"
import * as Core from "../src/shem/core.js"
import * as WorkspaceLocal from "../src/shem/WorkspaceLocal.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "30 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const root = mkdtempSync(join(tmpdir(), "shem-adv92-"))
const onMemory = ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceMemory.layer), Layer.provideMerge(ShemProvider.memory))
const onLocal = (dir: string) => ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceLocal.layer(join(root, dir))), Layer.provideMerge(ShemProvider.memory))

// ---------------------------------------------------------------- ADV92-1
// Decision 274 made WorkspaceLocal's `write` atomic: it creates a temporary file in the target's directory and renames
// it over the target (WorkspaceLocal.ts, `write`). Creating a file, and renaming over one, need write permission on
// the DIRECTORY, which writing an existing file never did: a writable file in a read-only directory (`chmod a-w dir`,
// the usual way to stop files being added or removed while they are still edited) can no longer be written or edited.
// `writeFile(tmp)` fails with EACCES, the sandbox function dies, and the caller hears interruption. Before 274, and on
// WorkspaceMemory (the control), the write lands.
const adv1 = (env: Layer.Layer<any, never, never>) => Effect.gen(function* () {
  const ws = yield* Actor.client(Workspace.Workspace)({ name: `ro-${Date.now()}` })
  assert.equal((yield* ws.exec({ command: "mkdir src && printf old > src/f.txt && chmod 644 src/f.txt && chmod 555 src" })).code, 0)
  const wrote = yield* Effect.exit(ws.write({ path: "src/f.txt", content: "new" }))
  const edited = yield* Effect.exit(ws.edit({ path: "src/f.txt", old: "new", new: "newer" }))
  yield* ws.exec({ command: "chmod 755 src" })   // (so the temporary directory can be removed)
  assert.ok(Exit.isSuccess(wrote), `writing a writable file in a read-only directory failed: ${Exit.isFailure(wrote) ? String(wrote.cause).split("\n")[0] : ""}`)
  assert.ok(Exit.isSuccess(edited), `editing it failed: ${Exit.isFailure(edited) ? String(edited.cause).split("\n")[0] : ""}`)
  assert.equal(yield* ws.read({ path: "src/f.txt" }), "newer")
}).pipe(Effect.provide(env), Effect.scoped) as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV92-2
// A foundation node's decisions are logged as their Schema's JSON (`schemaCodec`, node.ts) and replayed from it
// (TestRuntime's `replay`, engine.ts `ev` ops). Decision 274 made `Core.invocation`/`Core.request` refuse a state
// whose values cannot cross JSON exactly (`checkJson`), but not such a decision: a decision Schema holding a union of
// null, undefined and a record takes `{ v: { $undefined: true } }`, whose JSON reads back as `{ v: undefined }`, so a
// replay evolves another state than the run did. Here TestRuntime's replay of such a node differs from its state;
// the node must be refused when built, as a state like it is.
const Bad = Schema.Union([Schema.Null, Schema.Undefined, Schema.Record(Schema.String, Schema.Unknown)])
const Holder = Actor.define("holder92", { methods: { go: { result: Schema.Number } } })
const adv2 = Effect.sync(() => {
  let node: unknown
  try {
    node = Core.invocation(Holder.methods.go, {
      state: Schema.String, init: () => "none",
      decision: Schema.Struct({ v: Bad }),
      decide: ({ input }: { input: { _tag: string } }) => input._tag === "Start" ? { v: { $undefined: true } } : undefined,
      evolve: (_s: string, d: { v: unknown }) => d.v === undefined ? "undefined" : `kept ${JSON.stringify(d.v)}`
    } as never)
  } catch (e) {
    assert.match(String(e), /the decision/)
    return   // refused: fixed
  }
  const rt = new TestRuntime().register(Actor.implement(Holder)({ methods: { go: node as never } }))
  const id = Actor.upsert(Holder)()
  rt.invoke(id, Holder.methods.go, undefined); rt.run()
  assert.ok(isDeepStrictEqual(rt.state(id), rt.replay(id)), `a decision that cannot cross JSON was taken, and its replay differs: state ${JSON.stringify(rt.state(id))}, replay ${JSON.stringify(rt.replay(id))}`)
})

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV92-1 (control) WorkspaceMemory: a writable file in a read-only directory is written and edited", adv1(onMemory))
  yield* check("ADV92-1 WorkspaceLocal: a writable file in a read-only directory is written and edited (an atomic write needs the directory)", adv1(onLocal("ws1")))
  yield* check("ADV92-2 Core.invocation refuses a decision Schema whose values cannot cross JSON (its replay garbled them)", adv2)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
