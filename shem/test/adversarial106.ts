/**
 * Adversarial regressions, pass 106: each check is a bug found by the shape-covering generators of decision 289
 * (`test/properties/delivery.ts`, the rollback property of `test/properties/workspace.ts`) or re-reading pass 105's
 * fixes (decision 288), and each fails before its fix.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Effect, Exit, Fiber, Layer, Logger, Schema } from "effect"
import { Actor, Fn, Http, ShemProvider, TestRuntime, Workspace, Call } from "../src/shem/index.js"
import { derive } from "../src/shem/Idempotency.js"
import * as WorkspaceLocal from "../src/shem/WorkspaceLocal.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"
import { tempDir } from "./temp.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("adversarial106")

// ---------------------------------------------------------------- a child process for ADV106-4 (a file size limit)
// (run as `ADV106_CHILD=<json> node adversarial106.js` under `ulimit -f`: one sandbox write or upload of a large text,
// then it prints whether it succeeded)
if (process.env.ADV106_CHILD !== undefined) {
  const { root, workspace, op, path } = JSON.parse(process.env.ADV106_CHILD) as { root: string; workspace: string; op: "write" | "upload"; path: string }
  const big = "N".repeat(100_000)
  Effect.runPromise(Effect.provide(Effect.gen(function* () {
    const f = Fn.client(op === "write" ? Workspace.Sandbox.write : Workspace.Sandbox.upload as never) as unknown as (a: unknown) => Effect.Effect<unknown, unknown>
    const r = yield* Effect.exit(f(op === "write" ? { workspace, path, content: big } : { workspace, files: { [path]: big } }))
    process.stdout.write(JSON.stringify({ ok: Exit.isSuccess(r) }))
  }), Layer.merge(WorkspaceLocal.layer(root), Logger.layer([])) as never) as Effect.Effect<void>).then(() => process.exit(0), (e) => { console.error(e); process.exit(2) })
} else main()

function main() {
let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
const root = tempDir(join(tmpdir(), "shem-adv106-"))
const localEnv = (name: string) => ShemProvider.host(Workspace.sandboxed).pipe(
  Layer.provide(WorkspaceLocal.layer(join(root, name))), Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet))
/** A workspace's directory under the adapter's root (made by a first listing). */
const dirOf = (name: string) => join(root, name, readdirSync(join(root, name))[0]!)

// ---------------------------------------------------------------- ADV106-1
// A turn that makes a request and then triggers one to the same actor (`do: [call("req", a, id),
// request(id).mark(b).trigger()]`). Pass 106 made the triggered one go out after the request; decision 293 dropped
// order between messages, so the oracle is now delivery: on TestRuntime and memory, each is applied once, none lost.
const Rcv = Actor.define("adv106rcv", { make: { r: Schema.String }, methods: {
  mark: { argument: { label: Schema.String } }, log: { result: Schema.Array(Schema.String) } } })
const rcv = Actor.implement(Rcv)({
  state: Schema.Array(Schema.String), methods: { mark: ({ state, argument }) => ({ state: [...state, argument.label] }), log: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: [] }) }
})
const Snd = Actor.define("adv106snd", { make: { r: Schema.String }, methods: { go: {} } })
const snd = Actor.implement(Snd)({
  calls: { req: Call.many(Rcv.methods.mark), mark: Call.one(Rcv.methods.mark) },
  methods: {
    go: ({ self, request, trigger }) => {
      const to = Actor.idFor(Rcv)({ r: JSON.parse(self.key.replace(/^arg:/, "")).r as string })
      return [request.req({ label: "first: a request" }, to), trigger.mark({ label: "second: triggered" }, to)]
    }
  }
})
const adv1 = Effect.gen(function* () {
  // the reference: TestRuntime
  const rt = new TestRuntime().register(rcv).register(snd)
  rt.invoke(Actor.idFor(Snd)({ r: "t" }), Snd.methods.go, undefined as never)
  rt.run()
  const f = Effect.runFork(Actor.methodClient(Rcv)(rt.messageClient(Rcv, Actor.idFor(Rcv)({ r: "t" }))).log())
  rt.run()
  const onRuntime = yield* Fiber.join(f)
  const onMemory = yield* Effect.provide(Effect.gen(function* () {
    yield* Actor.client(Snd)({ r: "m" }).go()
    yield* Effect.sleep("100 millis")
    return yield* Actor.client(Rcv)({ r: "m" }).log()
  }), ShemProvider.host(rcv, snd).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)))
  assert.deepEqual({ onRuntime: [...onRuntime].sort(), onMemory: [...onMemory].sort() }, { onRuntime: ["first: a request", "second: triggered"], onMemory: ["first: a request", "second: triggered"] },
    "a request and a triggered request made in one turn, to the same actor, were not each applied once")
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV106-2
// A trigger then a call to one actor through `Http.provider` (`yield* m.mark.trigger(a); yield* m.mark(b)`). Pass 106
// kept them in the order made; decision 293 dropped order between messages, so the oracle is now delivery: each lands
// once, none lost, whichever comes first. Here every request takes 5 ms on the way, as a network may.
const adv2 = Effect.scoped(Effect.gen(function* () {
  const sctx = yield* Layer.build(ShemProvider.host(rcv).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)) as unknown as Layer.Layer<never>)
  const handle = yield* Effect.provide(Http.handler(Rcv) as Effect.Effect<(r: Request) => Promise<Response>, never, any>, sctx) as Effect.Effect<(r: Request) => Promise<Response>>
  const fetch = async (input: string, init: RequestInit) => { await new Promise((r) => setTimeout(r, 5)); return handle(new Request(input, init)) }
  const cctx = yield* Layer.build(ShemProvider.remote({ actors: [Rcv] }).pipe(Layer.provideMerge(Http.provider("http://adv106.test", { fetch: fetch as never })), Layer.provide(quiet)) as unknown as Layer.Layer<never>)
  const run = (ctx: typeof sctx, r: string) => Effect.provide(Effect.gen(function* () {
    const m = Actor.client(Rcv)({ r })
    yield* m.mark.trigger({ label: "first: triggered" })
    yield* m.mark({ label: "second: called" })
    yield* Effect.sleep("200 millis")
    return yield* m.log()
  }), ctx)
  assert.deepEqual([...(yield* run(sctx, "m"))].sort(), ["first: triggered", "second: called"], "the control: on memory a trigger and a call each land once")
  assert.deepEqual([...(yield* run(cctx, "h"))].sort(), ["first: triggered", "second: called"], "through Http.provider, a trigger or a call to one actor was lost or applied twice")
})) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV106-3
// WorkspaceLocal's write and upload are `Effect.promise(async () => ...)` inside `edits(workspace, ...)`
// (WorkspaceLocal.ts `upload`, `write`; internal/serial.ts `Semaphore.withPermit`). Interrupting the call (a caller's
// timeout, a harness cancelled) interrupts the fiber at once, which releases the workspace's permit, but the promise
// runs on: the upload keeps writing in the background, outside the lock, after its caller heard it was interrupted
// and nothing rolls it back. A write made after the interruption returns, and is then overwritten by the upload.
const adv3 = Effect.gen(function* () {
  const ws = yield* Actor.create(Workspace.Workspace)({ name: "adv106-interrupted" })
  yield* ws.list({ path: "/" })
  const dir = dirOf("l3")
  const files: Record<string, string> = {}
  for (let i = 0; i < 400; i++) files[`d${i}/f${i}.txt`] = "x".repeat(10_000)
  const fiber = yield* Effect.forkChild(ws.upload({ files }))
  // (interrupted once the upload is under way: its first file written)
  for (let t = 0; t < 2000 && !existsSync(join(dir, "d0")); t += 1) yield* Effect.sleep("1 millis")
  assert.ok(existsSync(join(dir, "d0")), "the control: the upload had not begun writing in 2 s, so the interruption would fall before it")
  yield* Fiber.interrupt(fiber)
  yield* ws.write({ path: "d399/f399.txt", content: "mine" })
  yield* Effect.sleep("2 seconds")
  const text = readFileSync(join(dir, "d399/f399.txt"), "utf8")
  const left = readdirSync(dir).filter((n) => n !== "d399").length
  assert.deepEqual({ text: text.slice(0, 10), left: left === 0 || left === 399 ? "none or all" : `${left} of the upload's 400 directories` },
    { text: "mine", left: "none or all" }, "an interrupted upload went on writing after its caller heard it was interrupted, overwriting a later write")
}).pipe(Effect.provide(localEnv("l3"))) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV106-4
// `writeAt` writes in place where its temporary file cannot be made (a directory it may not add to: EACCES; a path
// too long: ENAMETOOLONG), with `writeFile(target, content)`, which truncates the file and then writes. If that write
// fails part way (the disk full, a file size limit: ENOSPC, EFBIG), `write` (WorkspaceLocal.ts `write`) undoes only
// the directories it made: the file is left truncated, holding the first part of the new text, though the write
// failed. An upload of the same file restores it (its `keep` read the old content); a write keeps nothing. Here the
// file size limit is a child process's `ulimit -f 8` (8 KiB), and the new text is 100 KB.
const adv4 = Effect.sync(() => {
  const at = join(root, "l4")
  const outcome = (op: "write" | "upload") => {
    const workspace = `adv106-${op}`
    const dir = join(at, derive(workspace))
    mkdirSync(join(dir, "ro"), { recursive: true })
    writeFileSync(join(dir, "ro/f.txt"), "original")
    chmodSync(join(dir, "ro"), 0o555)   // a directory it may not add to: the write goes in place
    try {
      const self = fileURLToPath(import.meta.url)
      const r = spawnSync("sh", ["-c", `ulimit -f 8; exec "${process.execPath}" "${self}"`], { env: { ...process.env, ADV106_CHILD: JSON.stringify({ root: at, workspace, op, path: "ro/f.txt" }) }, encoding: "utf8" })
      const out = JSON.parse(r.stdout || "{}") as { ok?: boolean }
      const text = readFileSync(join(dir, "ro/f.txt"), "utf8")
      return { ok: out.ok, file: text.length > 20 ? `${text.slice(0, 4)}... (${text.length} bytes)` : text }
    } finally { chmodSync(join(dir, "ro"), 0o755) }
  }
  const upload = outcome("upload")
  assert.deepEqual(upload, { ok: false, file: "original" }, "the control: a failed upload in place restored the file")
  assert.deepEqual(outcome("write"), { ok: false, file: "original" }, "a failed write in place left the file truncated, holding part of the new text")
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV106-5
// WorkspaceMemory's upload checks its paths (`uploadable`) and then writes each file (`Effect.forEach(..., writeFile)`),
// with no rollback: it relies on the checks to make a failure part way impossible. But just-bash's filesystem holds at
// most 1 GiB (`InMemoryFs`'s `maxTotalBytes`, its default, as WorkspaceMemory makes it): a file that would pass it
// fails with ENOSPC after the files before it were written, and they stay. A failed upload must write nothing (as
// `Workspace.files` and WorkspaceLocal, which rolls back, decision 287).
const adv5 = Effect.gen(function* () {
  const up = Fn.client(Workspace.Sandbox.upload)
  const list = Fn.client(Workspace.Sandbox.list)
  const big = "x".repeat(300_000_000)
  const r = yield* Effect.exit(up({ workspace: "adv106-full", files: { a: "small", b: big, c: big, d: big, e: big } }))
  assert.ok(Exit.isFailure(r), "the control: the upload passed the filesystem's limit and failed")
  assert.deepEqual(yield* list({ workspace: "adv106-full", path: "/" }), [], "a failed upload (ENOSPC part way) left the files written before the failure")
}).pipe(Effect.provide(Layer.merge(WorkspaceMemory.layer, quiet))) as unknown as Effect.Effect<void, unknown, never>

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV106-1 a request and a triggered request made in one turn are each applied once (TestRuntime and memory)", adv1)
  yield* check("ADV106-2 Http.provider: a trigger then a call to one actor each land once", adv2)
  yield* check("ADV106-3 WorkspaceLocal: an interrupted upload stops (or finishes) before the next edit, and is all or nothing", adv3)
  yield* check("ADV106-4 WorkspaceLocal: a write in place that fails part way (EFBIG) leaves the file as it was", adv4)
  yield* check("ADV106-5 WorkspaceMemory: an upload failing part way (ENOSPC) writes nothing", adv5)
}) as Effect.Effect<void>).then(() => { rmSync(root, { recursive: true, force: true }); process.exit(failed ? 1 : 0) }, (e) => { console.error(e); process.exit(1) })
}
