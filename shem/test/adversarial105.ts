/**
 * Adversarial regressions, pass 105: each check is a bug found re-reading pass 104's fixes (decision 287), or hunting
 * around them, and each fails before its fix.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Effect, Exit, Layer, Logger, Schema } from "effect"
import { Actor, Http, ShemProvider, Workspace } from "../src/shem/index.js"
import * as WorkspaceLocal from "../src/shem/WorkspaceLocal.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
const root = tempDir(join(tmpdir(), "shem-adv105-"))
const localEnv = (name: string) => ShemProvider.host(Workspace.sandboxed).pipe(
  Layer.provide(WorkspaceLocal.layer(join(root, name))), Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet))
/** Whether the filesystem itself holds a file at `full` (its directories made first), tried in a scratch directory. */
const holds = (full: string): boolean => {
  try { mkdirSync(dirname(full), { recursive: true }); writeFileSync(full, "x"); return true } catch { return false }
}
/** A name the filesystem refuses (over 255 bytes and 255 UTF-16 units), so the upload entry holding it fails at its
 *  write, after the entries before it were written; undefined on a filesystem that holds it (nothing to undo). */
const refusedName = (): string | undefined => {
  const name = "L".repeat(300)
  const scratch = tempDir(join(tmpdir(), "shem-adv105-fs-"))
  const fsHolds = holds(join(scratch, name))
  rmSync(scratch, { recursive: true, force: true })
  return fsHolds ? undefined : name
}
const exists = (p: string) => { try { lstatSync(p); return true } catch { return false } }
/** A workspace's directory under the adapter's root (made by a first listing). */
const dirOf = (name: string) => join(root, name, readdirSync(join(root, name))[0]!)

// ---------------------------------------------------------------- ADV105-1
// Pass 104 rolls back a failed upload (WorkspaceLocal.ts `upload`): before each entry is written, what was there is
// read (`readFile(full).catch(() => undefined)`), and on a failure each entry whose `before` is undefined is taken to
// be new and removed (`undo`: `rm(f.full)`). But a read can fail for a file that is there: one this process may write
// and not read (mode 0o200). `writeAt` writes it (its `access(W_OK)` check passes), a later entry fails, and the
// rollback deletes the file the upload found, which the failed upload was to leave as it was.
const adv1 = Effect.gen(function* () {
  const long = refusedName()
  if (long === undefined) return   // (a filesystem that holds such a name: no upload fails)
  const ws = yield* Actor.create(Workspace.Workspace)({ name: "adv105-wo" })
  yield* ws.list({ path: "/" })
  const dir = dirOf("l1")
  writeFileSync(join(dir, "drop.txt"), "kept"); chmodSync(join(dir, "drop.txt"), 0o200)   // writable, not readable
  const up = yield* Effect.exit(ws.upload({ files: { "drop.txt": "new", [`deep/${long}`]: "x" } }))
  assert.ok(Exit.isFailure(up), "the control: the upload failed at its second entry")
  const there = existsSync(join(dir, "drop.txt"))
  if (there) chmodSync(join(dir, "drop.txt"), 0o600)
  assert.deepEqual({ there, text: there ? readFileSync(join(dir, "drop.txt"), "utf8") : undefined, mode: there ? (statSync(join(dir, "drop.txt")).mode & 0o777) : undefined },
    { there: true, text: "kept", mode: 0o600 }, "a failed upload's rollback deleted a write-only file that was there before it")
}).pipe(Effect.provide(localEnv("l1"))) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV105-2
// The rollback removes a new entry by its own path (`rm(f.full)`), but `writeAt` writes where the path really leads
// (`realOf`, links followed, a dangling link's target included). An upload through a link to a file not there yet
// (`link -> target.txt`) creates target.txt; when a later entry fails, the rollback removes the link, which was there
// before, and leaves target.txt, which the failed upload created.
const adv2 = Effect.gen(function* () {
  const long = refusedName()
  if (long === undefined) return
  const ws = yield* Actor.create(Workspace.Workspace)({ name: "adv105-link" })
  yield* ws.list({ path: "/" })
  const dir = dirOf("l2")
  symlinkSync("target.txt", join(dir, "link"))
  const up = yield* Effect.exit(ws.upload({ files: { link: "through the link", [`deep/${long}`]: "x" } }))
  assert.ok(Exit.isFailure(up), "the control: the upload failed at its second entry")
  assert.deepEqual({ link: exists(join(dir, "link")), target: exists(join(dir, "target.txt")) }, { link: true, target: false },
    "a failed upload's rollback removed the link that was there and left the file it created through it")
}).pipe(Effect.provide(localEnv("l2"))) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV105-3
// `Http.provider`'s `trigger` without a time sends each call's request on its own: two triggers to one actor are two
// requests in flight at once, landing in whichever order the network delivers them. Pass 105 put them on a lane per
// actor so they landed in the order made; decision 293 dropped order between messages, so the oracle is now delivery:
// each trigger is applied, once, none lost. Here the transport is slower for the first request, as a network may be.
const Log = Actor.define("adv105log", { make: { i: Schema.Number }, methods: { mark: { argument: { label: Schema.String } }, log: { result: Schema.Array(Schema.String) } } })
const log = Actor.implement(Log)({
  state: Schema.Array(Schema.String), methods: { mark: ({ state, argument }) => ({ state: [...state, argument.label] }), log: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: [] }) }
})
const adv3 = Effect.scoped(Effect.gen(function* () {
  const sctx = yield* Layer.build(ShemProvider.host(log).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)) as unknown as Layer.Layer<never>)
  const handle = yield* Effect.provide(Http.handler(Log) as Effect.Effect<(r: Request) => Promise<Response>, never, any>, sctx) as Effect.Effect<(r: Request) => Promise<Response>>
  let requests = 0
  const fetch = async (input: string, init: RequestInit) => {
    if (requests++ === 0) await new Promise((r) => setTimeout(r, 50))   // the first request takes longer on the way
    return handle(new Request(input, init))
  }
  const cctx = yield* Layer.build(ShemProvider.remote({ actors: [Log] }).pipe(Layer.provideMerge(Http.provider("http://adv105.test", { fetch: fetch as never })), Layer.provide(quiet)) as unknown as Layer.Layer<never>)
  const run = (ctx: typeof sctx, i: number) => Effect.provide(Effect.gen(function* () {
    const m = Actor.client(Log)({ i })
    yield* m.mark.trigger({ label: "first" })
    yield* m.mark.trigger({ label: "second" })
    yield* Effect.sleep("300 millis")
    return yield* m.log()
  }), ctx)
  assert.deepEqual([...(yield* run(sctx, 1))].sort(), ["first", "second"], "the control: on memory each trigger landed once")
  assert.deepEqual([...(yield* run(cctx, 2))].sort(), ["first", "second"], "through Http.provider, a trigger was lost or applied twice")
})) as unknown as Effect.Effect<void, unknown, never>

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV105-1 WorkspaceLocal: a failed upload's rollback keeps a file it found and could not read (write-only)", adv1)
  yield* check("ADV105-2 WorkspaceLocal: a failed upload's rollback through a dangling link removes the file it created, not the link", adv2)
  yield* check("ADV105-3 Http.provider: two triggers to one actor each land once", adv3)
}) as Effect.Effect<void>).then(() => { rmSync(root, { recursive: true, force: true }); process.exit(failed ? 1 : 0) }, (e) => { console.error(e); process.exit(1) })
