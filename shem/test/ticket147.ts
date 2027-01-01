/**
 * Ticket 147: an actor's function call cut by its caller's interruption is held by the system until it has ended.
 *
 * The cause of 147's two shapes (`properties/interrupts.ts`, workspaces through the Workspace actor on WorkspaceLocal:
 * an upload interrupted after its first step left part of its files; an edit interrupted at its last step changed the
 * file after the interruption settled): an invocation interrupted while it waits on a function call sends the call
 * its end, and the system (internal/local.ts, a function port) interrupted the call's fiber without waiting for it and
 * forgot the call at once. A WorkspaceLocal write is uninterruptible to its end (so a write is whole), so it went on
 * after the system held nothing about it: the property, waiting for the system to hold nothing and the files to
 * settle, read an upload mid-way and an edit before it landed. Now the port is kept until the call's fiber has ended,
 * so "nothing held" means nothing running.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero. Mutant (`node test/ticket147-mutants.mjs`):
 * the port forgotten at once, as before: T147-1, T147-2 and T147-3 fail.
 */
import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { Context, Deferred, Effect, Exit, Fiber, Layer, Logger } from "effect"
import { Actor, Fn, ShemProvider, Workspace } from "../src/shem/index.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"
import * as WorkspaceLocal from "../src/shem/WorkspaceLocal.js"
import { fnKey, SYSTEM, type FunctionService } from "../src/shem/internal/launch.js"
import { tempDir } from "./temp.js"
import { guardUnfinished } from "./unfinished.js"

guardUnfinished("ticket147")
process.on("exit", () => { if (waiting !== "") console.log(`not ok - ticket147: left waiting until ${waiting}`) })
let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.suspend(() => body))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 12).join("\n  ")}`) }
})
const quiet = Logger.layer([])
type Maps = Record<string, Map<unknown, unknown>>
const mapsOf = (ctx: Context.Context<never>) => (Context.get(ctx as never, ShemProvider.ShemProvider as never) as unknown as Record<symbol, Maps>)[SYSTEM]!
const portsOf = (ctx: Context.Context<never>) => mapsOf(ctx)["functionPorts"]!
/** What else the system holds about requests in flight (the interrupts property's list, less the function ports). */
const othersHeld = (ctx: Context.Context<never>) => {
  const m = mapsOf(ctx) as unknown as Record<string, Map<unknown, unknown> | Set<unknown> | Array<unknown> | undefined>
  return ["got", "emitted", "firing", "triggered", "blocked", "listeners", "queue", "pendingInit", "parked", "handles"]
    .filter((n) => { const x = m[n]; return x !== undefined && (Array.isArray(x) ? x.length : x.size) > 0 })
}
/** Polls `cond` every 5 ms until it holds. No bound of its own: a wait that never ends is a hang, which the runner's
 *  deadline for this suite catches (test/run.mjs, the manifest), and `guardUnfinished` names; `what` says which. */
let waiting = ""
const until = (what: string, cond: () => boolean) => Effect.gen(function* () {
  waiting = what
  while (!cond()) yield* Effect.sleep("5 millis")
  waiting = ""
})

// ---------------------------------------------------------------- T147-1
// An upload whose sandbox call is uninterruptible (as WorkspaceLocal's is), waiting on a latch: its caller interrupts
// the upload and is acknowledged; the call is still running, so the system still holds it; released, the call ends and
// the system lets it go.
const t1 = check("T147-1 an actor's function call cut by an interruption is held until its uninterruptible run has ended, then let go", Effect.scoped(Effect.gen(function* () {
  const latch = yield* Deferred.make<void>()
  let started = false, finished = false
  const upload = Fn.implement(Workspace.Sandbox.upload)(() => Effect.uninterruptible(Effect.gen(function* () {
    started = true
    yield* Deferred.await(latch)
    finished = true
  })))
  const ctx = yield* Layer.build(ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(upload), Layer.provide(WorkspaceMemory.layer),
    Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)) as unknown as Layer.Layer<never>)
  const ports = portsOf(ctx)
  const ws = Actor.client(Workspace.Workspace)({ name: "w147" }) as unknown as { upload: (a: unknown) => Effect.Effect<unknown, unknown, never> }
  const fiber = yield* Effect.forkChild(Effect.provide(ws.upload({ files: { "a.txt": "A" } }), ctx))
  yield* until("the upload's sandbox call started", () => started)
  yield* Fiber.interrupt(fiber)
  // (the interruption acknowledged; the system's work for it done: nothing else held about it)
  yield* until("the system's work for the interruption done", () => othersHeld(ctx).length === 0)
  assert.equal(finished, false, "the call ran on its latch: not finished")
  assert.equal(ports.size, 1, "the call still running is held by the system (it was forgotten at once: the cause of ticket 147)")
  yield* Deferred.succeed(latch, undefined)
  yield* until("the call let go once it ended", () => ports.size === 0)
  assert.equal(finished, true, "the call ran to its end")
})))

// ---------------------------------------------------------------- T147-2
// The property's shape, at the point that left part: an upload of many files through the Workspace actor on
// WorkspaceLocal, interrupted once its first file is in place. Once the system holds no function call, the workspace is
// as before or as after (WorkspaceLocal's write is whole, so after), never part, and stays so.
const t2 = check("T147-2 an upload through the Workspace actor on WorkspaceLocal, interrupted after its first file: once nothing is held, all of it or none", Effect.scoped(Effect.gen(function* () {
  const root = tempDir("shem-t147-")
  const ctx = yield* Layer.build(ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(WorkspaceLocal.layer(root)),
    Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)) as unknown as Layer.Layer<never>)
  const ports = portsOf(ctx)
  const ws = Actor.client(Workspace.Workspace)({ name: "w147b" }) as unknown as { upload: (a: unknown) => Effect.Effect<unknown, unknown, never> }
  const N = 60
  const files = Object.fromEntries(Array.from({ length: N }, (_, i) => [`u${i % 4}/f${i}.txt`, `new${i}:${"y".repeat(20_000)}`]))
  const inPlace = () => {
    const d = existsSync(root) ? readdirSync(root).map((x) => join(root, x))[0] : undefined
    if (d === undefined) return 0
    return Object.entries(files).filter(([p, v]) => { const f = join(d, p); return existsSync(f) && readFileSync(f, "utf8") === v }).length
  }
  const fiber = yield* Effect.forkChild(Effect.provide(ws.upload({ files }), ctx))
  yield* until("the upload's first file in place", () => inPlace() >= 1)
  yield* Fiber.interrupt(fiber)
  yield* until("the system holds no function call", () => ports.size === 0)
  const n = inPlace()
  assert.ok(n === 0 || n === N, `once nothing is held, ${n} of the upload's ${N} files are in place: part of it`)
  yield* Effect.sleep("200 millis")
  assert.equal(inPlace(), n, "the files changed after nothing was held")
})))

// ---------------------------------------------------------------- T147-3
// The second shape (ticket 146's f146l): an edit through the Workspace actor on WorkspaceLocal, interrupted while its
// call runs. The edit is WorkspaceLocal's own, run inside an uninterruptible call that first waits on a gate the test
// holds (ticket 468: a 20 MB write raced the check, so a fast disk finished it before the port was looked at, and the
// mutant passed). The gate opens only once the interruption's work is done, so the write is known to run after it;
// once nothing is held, the file is as before or after, and it does not change before the edit's run has ended.
const t3 = check("T147-3 an edit through the Workspace actor on WorkspaceLocal, interrupted while its write is held: once nothing is held, it does not change after", Effect.scoped(Effect.gen(function* () {
  const root = tempDir("shem-t147e-")
  const local = WorkspaceLocal.layer(root)
  const localEdit = Context.get(yield* Layer.build(local), fnKey(Workspace.Sandbox.edit.name) as never) as unknown as FunctionService
  const gate = yield* Deferred.make<void>()
  let started = false, ended = false
  const edit = Fn.implement(Workspace.Sandbox.edit)((a) => Effect.uninterruptible(Effect.gen(function* () {
    started = true
    yield* Deferred.await(gate)
    yield* (localEdit.run!(a) as Effect.Effect<void, "no match">)
  })).pipe(Effect.ensuring(Effect.sync(() => { ended = true }))))
  const ctx = yield* Layer.build(ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(edit), Layer.provide(local),
    Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)) as unknown as Layer.Layer<never>)
  const ports = portsOf(ctx)
  const ws = Actor.client(Workspace.Workspace)({ name: "w147c" }) as unknown as Record<"write" | "edit", (a: unknown) => Effect.Effect<unknown, unknown, never>>
  yield* Effect.provide(ws.write({ path: "e.txt", content: "OLD" }), ctx)
  const dir = () => readdirSync(root).map((x) => join(root, x))[0]!
  const text = () => readFileSync(join(dir(), "e.txt"), "utf8")
  const after = "n1:new"
  const fiber = yield* Effect.forkChild(Effect.provide(ws.edit({ path: "e.txt", old: "OLD", new: after }), ctx))
  yield* until("the edit's call started, held on its gate", () => started)
  yield* Fiber.interrupt(fiber)
  yield* until("the system's work for the interruption done", () => othersHeld(ctx).length === 0)
  assert.equal(text(), "OLD", "the edit, held on its gate, wrote nothing yet")
  // (the write let run: from here it runs after the interruption has settled)
  yield* Deferred.succeed(gate, undefined)
  yield* until("the system holds no function call", () => ports.size === 0)
  const now = text()
  assert.ok(now === "OLD" || now === after, `once nothing is held, the file is neither before nor after (${JSON.stringify(now)})`)
  yield* until("the edit's run ended", () => ended)
  assert.equal(text(), now, "the file changed after nothing was held: the edit ran on after its interruption settled")
})))

Effect.runPromise(Effect.gen(function* () {
  yield* t1
  yield* t2
  yield* t3
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
