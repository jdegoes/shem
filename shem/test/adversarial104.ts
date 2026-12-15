/**
 * Adversarial regressions, pass 104: each check is a bug found re-reading pass 103's fixes (decision 286), and each
 * fails before its fix.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Effect, Exit, Layer, Logger, Schema } from "effect"
import { Actor, Http, ShemProvider, Timer, Workspace, Call, Method } from "../src/shem/index.js"
import * as WorkspaceLocal from "../src/shem/WorkspaceLocal.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
const root = tempDir(join(tmpdir(), "shem-adv104-"))
const localEnv = (name: string) => ShemProvider.host(Workspace.sandboxed).pipe(
  Layer.provide(WorkspaceLocal.layer(join(root, name))), Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet))
/** Whether the filesystem itself holds a file at `full` (its directories made first), tried in a scratch directory. */
const holds = (full: string): boolean => {
  try { mkdirSync(dirname(full), { recursive: true }); writeFileSync(full, "x"); return true } catch { return false }
}

// ---------------------------------------------------------------- ADV104-1
// WorkspaceLocal's `unholdable` (WorkspaceLocal.ts, pass 103) refuses a path over 1023 bytes before anything is made,
// so a refused write or upload leaves nothing. But `write` does not write `full`: it writes a temporary file beside its
// target (`join(dirname(target), tempName())`, `.shem-write-<uuid>.tmp`, 52 bytes), then renames it. For a path whose
// last name is short and whose length is under the check's 1023, the temporary file's path is over the platform's
// limit (macOS: 1024 with its NUL): `writeFile(tmp)` fails with ENAMETOOLONG, after `mkdir -p` made the directories,
// and an upload fails after the files before it were written. The filesystem holds the file itself.
const adv1 = Effect.gen(function* () {
  const wrong: Array<string> = []
  const ws = yield* Actor.create(Workspace.Workspace)({ name: "adv104-long" })
  yield* ws.list({ path: "/" })   // (the workspace's directory made)
  const dir = join(root, "l1", readdirSync(join(root, "l1"))[0]!)
  // a path of 1010 bytes in all: names of 200 bytes, then one of a byte
  const names: Array<string> = []
  let length = dir.length + 1 + 1
  while (length + 201 <= 1010) { names.push("d".repeat(200)); length += 201 }
  names.push("x".repeat(1010 - length - 1))
  const path = `${names.join("/")}/a`
  const full = join(dir, path)
  const up = yield* Effect.exit(ws.upload({ files: { "first.txt": "written?", [path]: "x" } }))
  const afterUpload = yield* ws.list({ path: "/" })
  const w = yield* Effect.exit(ws.write({ path: `z/${path.slice(2)}`, content: "x" }))
  const afterWrite = yield* ws.list({ path: "/" })
  // the control: the filesystem itself holds the file (the workspace emptied first)
  for (const n of readdirSync(dir)) rmSync(join(dir, n), { recursive: true, force: true })
  const fsHolds = holds(full)
  if (Exit.isFailure(up) && afterUpload.length > 0) wrong.push(`an upload refused for a path of ${Buffer.byteLength(full)} bytes left ${JSON.stringify(afterUpload.map((n) => n.slice(0, 12)))} in the workspace`)
  if (Exit.isFailure(up) && fsHolds) wrong.push(`an upload of a path of ${Buffer.byteLength(full)} bytes, which the filesystem holds, was refused`)
  if (Exit.isFailure(w) && afterWrite.includes("z")) wrong.push(`a write refused for a path of ${Buffer.byteLength(full)} bytes left its directories (z/...)`)
  if (Exit.isFailure(w) && fsHolds) wrong.push(`a write of a path of ${Buffer.byteLength(full)} bytes, which the filesystem holds, was refused`)
  assert.deepEqual(wrong, [])
}).pipe(Effect.provide(localEnv("l1"))) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV104-2
// WorkspaceLocal's `unholdable` refuses a name over 255 UTF-8 bytes as one "the filesystem refuses". That is ext4's
// limit; APFS (macOS) and NTFS count 255 UTF-16 units, so a name of 86 CJK characters (258 bytes) is one they hold,
// and WorkspaceLocal refuses to write it. The check here asks the filesystem first: on one that refuses the name too,
// the refusal is right and the check passes.
const adv2 = Effect.gen(function* () {
  const name = "中".repeat(86)
  const scratch = tempDir(join(tmpdir(), "shem-adv104-fs-"))
  const fsHolds = holds(join(scratch, name))
  rmSync(scratch, { recursive: true, force: true })
  const ws = yield* Actor.create(Workspace.Workspace)({ name: "adv104-cjk" })
  const w = yield* Effect.exit(ws.write({ path: `notes/${name}`, content: "x" }))
  if (fsHolds) assert.ok(Exit.isSuccess(w), `a write of a name of 86 characters (258 bytes), which this filesystem holds, was refused: ${Exit.isFailure(w) ? String(w.cause).slice(0, 200) : ""}`)
}).pipe(Effect.provide(localEnv("l2"))) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV104-3
// `Http.provider`'s calls triggered at a time (Http.ts, pass 103) go to one actor "one at a time": each entry runs on its
// actor's lane after the previous entry's `run`, and `run` is the whole call, its request and its answer. So a
// call triggered at a time waits until the one triggered before it, to the same actor, has ended: a method that runs a second
// (it sleeps) holds back a call triggered for 20 ms after it for that second, and a method that never ends holds back every
// later call triggered at a time for ever. On the memory provider a call triggered at a time is fire and forget: it lands at its time.
const Lane = Actor.define("adv104lane", { make: { i: Schema.Number }, methods: { slow: {}, mark: { argument: { label: Schema.String } }, log: { result: Schema.Array(Schema.String) } } })
const lane = Actor.implement(Lane)({
  state: Schema.Array(Schema.String), methods: {
    slow: Method.implement(Lane.methods.slow)({
      calls: { z: Call.one(Timer.Sleep) },
      on: { start: ({ request }) => [request.z({ millis: 1500 })], response: { z: ({ succeed }) => [succeed(undefined)] } }
    }),
    mark: ({ state, argument }) => ({ state: [...state, argument.label] }),
    log: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: [] }) }
})
const adv3 = Effect.scoped(Effect.gen(function* () {
  const server = ShemProvider.host(lane).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet))
  const sctx = yield* Layer.build(server as unknown as Layer.Layer<never>)
  const handle = yield* Effect.provide(Http.handler(Lane) as Effect.Effect<(r: Request) => Promise<Response>, never, any>, sctx) as Effect.Effect<(r: Request) => Promise<Response>>
  const cctx = yield* Layer.build(ShemProvider.remote({ actors: [Lane] }).pipe(Layer.provideMerge(Http.provider("http://adv104.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never })), Layer.provide(quiet)) as unknown as Layer.Layer<never>)
  const run = (ctx: typeof sctx, i: number) => Effect.provide(Effect.gen(function* () {
    const m = Actor.client(Lane)({ i })
    const t0 = Date.now()
    yield* m.slow.triggerAt(new Date(t0 + 20))
    yield* m.mark.triggerAt(new Date(t0 + 40), { label: "late" })
    yield* Effect.sleep("400 millis")
    return yield* m.log()
  }), ctx)
  const local = yield* run(sctx, 1)
  const remote = yield* run(cctx, 2)
  assert.deepEqual(local, ["late"], "the control: on memory the second call landed at its time")
  assert.deepEqual(remote, ["late"], "through Http.provider, a call triggered for 20 ms after a slow one to the same actor had not landed 360 ms after its time (it waits for the slow call to end)")
  yield* Effect.sleep("1500 millis")   // (the slow calls end before the scopes close)
})) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV104-4
// Pass 103 keeps each triggered request in the store until its receiver has applied it (local.ts `transport.send`,
// `saveTriggered`). But the store holds them as one entry, `~triggered`, rewritten whole, every pending request in it,
// each time one is sent and each time one is applied. An actor that triggers N requests in one turn (a fan-out of
// notifications) writes O(N^2) bytes: on the SQLite and memory-store providers 1,000 triggers took 0.5 s and 4,000 took
// 6.5 s (quadratic; the memory provider, with no store, 0.08 s and 0.27 s). Here the bytes written under `~triggered`
// for 2,000 triggers, per request: a request's JSON is about 200 bytes, so a few kilobytes each is linear.
type StoreService = ShemProvider.Store["Service"]
const Tally = Actor.define("adv104tally", { methods: { note: { argument: { s: Schema.Number } }, count: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({ state: Schema.Number, methods: { note: ({ state }) => ({ state: state + 1 }), count: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) } })
const Fan = Actor.define("adv104fan", { methods: { go: { argument: Schema.Number } } })
const fan = Actor.implement(Fan)({ calls: { note: Call.one(Tally.methods.note) }, methods: { go: ({ argument, request, trigger }) => Array.from({ length: argument }, (_, i) => trigger.note({ s: i }, Actor.idFor(Tally)())) } })
const adv4 = Effect.gen(function* () {
  const n = 2000
  const m = new Map<string, string>()
  let clients: string | undefined
  let bytes = 0
  const store: StoreService = {
    save: (id, s) => Effect.sync(() => { if (id === "~triggered") bytes += s.length; m.set(id, s) }), load: (id) => m.get(id), ids: () => [...m.keys()],
    saveClients: (j) => Effect.sync(() => { clients = j }), loadClients: () => clients
  } as StoreService
  const app = Layer.mergeAll(ShemProvider.host(tally), ShemProvider.host(fan)).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(quiet), Layer.provide(Layer.succeed(ShemProvider.Store, store)))
  const count = yield* Effect.provide(Effect.gen(function* () {
    yield* Actor.client(Fan)().go(n)
    let c = 0
    for (let i = 0; i < 3000 && c < n; i++) { yield* Effect.sleep("5 millis"); c = yield* Actor.client(Tally)().count() }
    return c
  }), app as unknown as Layer.Layer<never>)
  assert.equal(count, n, "the control: every triggered request arrived")
  const per = Math.round(bytes / n)
  assert.ok(per < 5000, `${n} triggered requests wrote ${(bytes / 1e6).toFixed(0)} MB under ~triggered: ${per} bytes a request (the whole list rewritten at each send and each delivery)`)
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV104-5
// With no length predicted (ADV104-1, ADV104-2), a name the filesystem refuses fails at the write itself: what the
// write or the upload made before it is undone (the directories made, the files written, a file overwritten restored).
const adv5 = Effect.gen(function* () {
  const ws = yield* Actor.create(Workspace.Workspace)({ name: "adv104-undo" })
  yield* ws.write({ path: "keep.txt", content: "old" })
  const long = `new/deep/${"L".repeat(300)}`
  const up = yield* Effect.exit(ws.upload({ files: { "keep.txt": "new", "fresh.txt": "x", [long]: "x" } }))
  const w = yield* Effect.exit(ws.write({ path: `other/${long}`, content: "x" }))
  const scratch = tempDir(join(tmpdir(), "shem-adv104-fs-"))
  const fsHolds = holds(join(scratch, "L".repeat(300)))
  rmSync(scratch, { recursive: true, force: true })
  if (fsHolds) return   // (a filesystem that holds such a name: nothing to undo)
  assert.ok(Exit.isFailure(up) && Exit.isFailure(w), "the control: the filesystem refused the name")
  assert.deepEqual({ list: yield* ws.list({ path: "/" }), keep: yield* ws.read({ path: "keep.txt" }) }, { list: ["keep.txt"], keep: "old" })
}).pipe(Effect.provide(localEnv("l5"))) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV104-6
// As ADV104-4, for timers: the one entry `~timers` was rewritten whole at each timer set and (since pass 103) at each
// fired timer applied. Here an invocation that sleeps 2,000 times at once.
const Naps = Actor.define("adv104naps", { methods: { go: { argument: Schema.Number, result: Schema.Number } } })
const naps = Actor.implement(Naps)({
  methods: {
    go: Method.implement(Naps.methods.go)({
      state: Schema.Struct({ n: Schema.Number, done: Schema.Number }), calls: { z: Call.many(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => ({ state: { n: argument, done: 0 }, do: Array.from({ length: argument }, (_, i) => request.z({ millis: 30 }, { key: `k${i}` })) }),
        response: { z: ({ state, succeed }) => { const done = state.done + 1; return { state: { ...state, done }, do: done === state.n ? [succeed(done)] : [] } } }
      }
    })
  }
})
const adv6 = Effect.gen(function* () {
  const n = 2000
  const m = new Map<string, string>()
  let clients: string | undefined
  let bytes = 0
  const store: StoreService = {
    save: (id, s) => Effect.sync(() => { if (id.startsWith("~timer")) bytes += s.length; m.set(id, s) }), load: (id) => m.get(id), ids: () => [...m.keys()],
    remove: (id) => Effect.sync(() => { m.delete(id) }), saveClients: (j) => Effect.sync(() => { clients = j }), loadClients: () => clients
  } as StoreService
  const app = ShemProvider.host(naps).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(quiet), Layer.provide(Layer.succeed(ShemProvider.Store, store)))
  const done = yield* Effect.provide(Actor.client(Naps)().go(n), app as unknown as Layer.Layer<never>)
  assert.equal(done, n, "the control: every sleep ended")
  assert.deepEqual([...m.keys()].filter((k) => k.startsWith("~timer/")), [], "no timer is left in the store")
  const per = Math.round(bytes / n)
  assert.ok(per < 5000, `${n} timers wrote ${(bytes / 1e6).toFixed(0)} MB under ~timers: ${per} bytes a timer`)
}) as unknown as Effect.Effect<void, unknown, never>

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV104-1 WorkspaceLocal: a path under the length check whose write's temporary file is over the limit writes nothing, or is written (write, upload)", adv1)
  yield* check("ADV104-2 WorkspaceLocal writes a name over 255 bytes that the filesystem holds (86 CJK characters)", adv2)
  yield* check("ADV104-3 Http.provider: a call triggered at a time is not held back until an earlier call triggered at a time to the same actor has ended", adv3)
  yield* check("ADV104-4 triggered requests kept in the store cost linear writes, not the whole pending list per send and per delivery (persistent provider)", adv4)
  yield* check("ADV104-5 WorkspaceLocal: a write or upload the filesystem refuses undoes what it made (directories, files, an overwritten file)", adv5)
  yield* check("ADV104-6 timers kept in the store cost linear writes, and leave it once fired (persistent provider)", adv6)
}) as Effect.Effect<void>).then(() => { rmSync(root, { recursive: true, force: true }); process.exit(failed ? 1 : 0) }, (e) => { console.error(e); process.exit(1) })
