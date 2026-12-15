/**
 * Adversarial regressions, pass 103: each check is a bug found by the new
 * property suites (test/properties/timers.ts, workspace.ts and crashes.ts),
 * and each fails before its fix.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import { Actor, Http, ShemProvider, Timer, Workspace, Call, Method } from "../src/shem/index.js"
import * as WorkspaceLocal from "../src/shem/WorkspaceLocal.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
const busy = (ms: number) => { const until = Date.now() + ms; while (Date.now() < until) { /* time passes */ } }

const Mark = Actor.define("adv103mark", { make: { i: Schema.Number }, methods: { mark: { argument: { label: Schema.String } }, log: { result: Schema.Array(Schema.String) } } })
const mark = Actor.implement(Mark)({
  state: Schema.Array(Schema.String), methods: { mark: ({ state, argument }) => ({ state: [...state, argument.label] }), log: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: [] }) }
})

// ---------------------------------------------------------------- ADV103-1
// two calls triggered for one time on memory, the second once that time has passed (a moment later: the first's
// timer has not fired yet). Pass 103 kept them in the order set; decision 293 dropped order between messages, so the
// oracle is now delivery: each lands once, none lost. The timers property found the original case.
const adv1 = Effect.gen(function* () {
  let wrong = 0
  for (let i = 0; i < 10; i++) {
    const m = Actor.client(Mark)({ i })
    const at = new Date(Date.now() + 2)
    yield* m.mark.triggerAt(at, { label: "a" })
    busy(3)
    yield* m.mark.triggerAt(at, { label: "b" })
    yield* Effect.sleep("30 millis")
    if ([...(yield* m.log())].sort().join("") !== "ab") wrong++
  }
  assert.equal(wrong, 0, `of two calls triggered for one time, one was lost or applied twice in ${wrong} of 10`)
}).pipe(Effect.provide(ShemProvider.host(mark).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)))) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV103-2
// Calls `Http.provider` triggers at one Date (each sleeps in this process until due, then is sent). Pass 103 kept
// them in the order triggered; decision 293 dropped order between messages, so the oracle is now delivery: each lands
// once, none lost. Here 300 pairs, each pair to an actor of its own, the second of each triggered a millisecond or
// three after the first.
const adv2 = Effect.scoped(Effect.gen(function* () {
  const sctx = yield* Layer.build(ShemProvider.host(mark).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)) as unknown as Layer.Layer<never>)
  const handle = yield* Effect.provide(Http.handler(Mark) as Effect.Effect<(r: Request) => Promise<Response>, never, any>, sctx) as Effect.Effect<(r: Request) => Promise<Response>>
  const cctx = yield* Layer.build(ShemProvider.remote({ actors: [Mark] }).pipe(Layer.provideMerge(Http.provider("http://adv103.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never })), Layer.provide(quiet)) as unknown as Layer.Layer<never>)
  let wrong = 0
  for (let round = 0; round < 5; round++) {
    yield* Effect.provide(Effect.gen(function* () {
      const at = new Date(Date.now() + 300)
      for (let i = 0; i < 60; i++) {
        const m = Actor.client(Mark)({ i: 1000 * (round + 1) + i })
        yield* m.mark.triggerAt(at, { label: "a" })
        busy(1 + (i % 3))
        yield* m.mark.triggerAt(at, { label: "b" })
      }
      yield* Effect.sleep("300 millis")
      for (let i = 0; i < 60; i++) if ([...(yield* Actor.client(Mark)({ i: 1000 * (round + 1) + i }).log())].sort().join("") !== "ab") wrong++
    }), cctx)
  }
  assert.equal(wrong, 0, `of 300 pairs of calls triggered through Http.provider at one Date, ${wrong} lost a call or applied one twice`)
})) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV103-3
// A refused upload writes nothing (the guide; WorkspaceLocal's and WorkspaceMemory's `uploadable` check every path
// before writing any). But they check only for files and directories in the way, not for a name the filesystem refuses:
// a segment over 255 bytes (ENAMETOOLONG on WorkspaceLocal) or a NUL (WorkspaceMemory). The writes run in order, so the
// files before such a name are written, then the upload is refused (the workspace property, `upload-partial`). A
// refused write of such a name leaves the directories made for it (`refused-leaves-dirs`).
const root = tempDir(join(tmpdir(), "shem-adv103-"))
const wsEnv = (adapter: "local" | "memory") => ShemProvider.host(Workspace.sandboxed).pipe(
  Layer.provide(adapter === "local" ? WorkspaceLocal.layer(join(root, "local")) : WorkspaceMemory.layer), Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet))
const adv3 = Effect.gen(function* () {
  const wrong: Array<string> = []
  for (const [adapter, bad] of [["local", `d/${"L".repeat(256)}`], ["memory", "d/n\u0000ul"]] as const) {
    const left = yield* Effect.provide(Effect.gen(function* () {
      const ws = yield* Actor.create(Workspace.Workspace)({ name: `adv103-${adapter}` })
      const up = yield* Effect.exit(ws.upload({ files: { "first.txt": "written?", [bad]: "x" } }))
      if (Exit.isSuccess(up)) return undefined   // (held: then it is no refusal)
      return yield* ws.list({ path: "/" })
    }), wsEnv(adapter))
    if (left !== undefined && left.length > 0) wrong.push(`${adapter}: an upload refused for the name ${JSON.stringify(bad.slice(0, 12))}… left ${JSON.stringify(left)} in the workspace`)
  }
  assert.deepEqual(wrong, [])
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV103-4
// WorkspaceMemory's `writeFile` takes `mkdir -p <parent>`'s exit code for "no parent of it is a file", and just-bash's
// `mkdir -p` makes a directory under a file when the file is two or more levels up (`d.txt/b` with `d.txt` a file:
// exit code 0). So `write d.txt/b/a` answers success where WorkspaceLocal and Workspace.files refuse it, and the file
// is never listed (its parent is a file), yet reads back (the workspace property, `memory-under-file`).
const adv4 = Effect.gen(function* () {
  const ws = yield* Actor.create(Workspace.Workspace)({ name: "adv103-under" })
  yield* ws.write({ path: "d.txt", content: "a file" })
  const under = yield* Effect.exit(ws.write({ path: "d.txt/b/a", content: "under a file" }))
  assert.ok(Exit.isFailure(under), "WorkspaceMemory wrote d.txt/b/a under the file d.txt (it answered success; the file is never listed)")
}).pipe(Effect.provide(wsEnv("memory"))) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV103-5
// When a timer fires (local.ts `wait`), the provider takes the due timers out, saves the timer list without them
// (`saveTimers`), and only then delivers their wires from its in-memory queue, each delivery saving its actor. A crash
// between the two saves loses the timer: the store has neither the timer nor the actor's having heard it, and a restart
// re-sends an actor's pending calls but not its sleeps (Shem's own requests), so the invocation waits for ever (the
// crashes property, `timer-fired-lost`). Here a store that stops writing once the timer list has been saved without the
// sleep (the process died there), then a provider restarted over it.
type StoreService = ShemProvider.Store["Service"]
const Napper = Actor.define("adv103nap", { methods: { go: { result: Schema.String }, log: { result: Schema.Array(Schema.String) } } })
const napper = Actor.implement(Napper)({
  state: Schema.Array(Schema.String), methods: {
    go: Method.implement(Napper.methods.go)({
      calls: { z: Call.one(Timer.Sleep) },
      on: { start: ({ request }) => [request.z({ millis: 20 })], response: { z: ({ succeed }) => [succeed("slept")] } }
    }),
    log: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: [] }), ended: { go: ({ state, outcome }) => ({ state: [...state, Exit.isSuccess(outcome) ? String(outcome.value) : "interrupted"] }) } }
})
const adv5 = Effect.gen(function* () {
  const m = new Map<string, string>()
  let clients: string | undefined
  const inner: StoreService = { save: (id, s) => Effect.sync(() => { m.set(id, s) }), load: (id) => m.get(id), ids: () => [...m.keys()], saveClients: (j) => Effect.sync(() => { clients = j }), loadClients: () => clients } as StoreService
  let dead = false
  let armed = false
  const dying: StoreService = {
    ...inner,
    save: (id, s) => Effect.suspend(() => {
      if (dead) return Effect.void
      return Effect.tap(inner.save(id, s), () => Effect.sync(() => {
        // (the timer list saved holding the sleep, then saved again without it: the process dies right after)
        if (id === "~timers" && s !== "[]") armed = true
        else if (id === "~timers" && armed) dead = true
        // (and since pass 104, each timer an entry of its own: saved holding the sleep, then saved empty, removed)
        else if (id.startsWith("~timer/") && s !== "") armed = true
        else if (id.startsWith("~timer/") && armed) dead = true
      }))
    })
  } as StoreService
  const app = ShemProvider.host(napper).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(quiet))
  const first = yield* Scope.make()
  const ctx1 = yield* Layer.buildWithScope(app.pipe(Layer.provide(Layer.succeed(ShemProvider.Store, dying))) as unknown as Layer.Layer<never>, first)
  yield* Effect.provide(Actor.client(Napper)().go.trigger(), ctx1)
  for (let i = 0; i < 100 && !dead; i++) yield* Effect.sleep("5 millis")
  assert.ok(dead, "the control: the timer fired")
  yield* Scope.close(first, Exit.void)
  // the process restarted over what the store holds
  const second = yield* Scope.make()
  const ctx2 = yield* Layer.buildWithScope(app.pipe(Layer.provide(Layer.succeed(ShemProvider.Store, inner))) as unknown as Layer.Layer<never>, second)
  let log: ReadonlyArray<string> = []
  for (let i = 0; i < 100 && log.length === 0; i++) { yield* Effect.sleep("10 millis"); log = yield* Effect.provide(Actor.client(Napper)().log(), ctx2) }
  yield* Scope.close(second, Exit.void)
  assert.deepEqual(log, ["slept"], "a sleep whose timer fired just before a crash never ended after the restart")
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV103-7
// A triggered request (`.trigger()`) has no child waiting on it, so recovery, which re-sends a restored actor's pending
// requests, never sends it again; and the memory and SQLite providers kept it only in their in-memory queue
// (local.ts `transport.send`). A crash after the sender's turn was saved and before its receiver applied it lost it
// (the crashes property, once ADV103-5 was fixed). Here the store dies at the receiver's first write.
const Notes = Actor.define("adv103notes", { methods: { note: { argument: { s: Schema.String } }, log: { result: Schema.Array(Schema.String) } } })
const notes = Actor.implement(Notes)({
  state: Schema.Array(Schema.String), methods: { note: ({ state, argument }) => ({ state: [...state, argument.s] }), log: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: [] }) }
})
const Teller = Actor.define("adv103teller", { methods: { tell: { argument: { s: Schema.String } } } })
const teller = Actor.implement(Teller)({ calls: { note: Call.one(Notes.methods.note) }, methods: { tell: ({ argument, request, trigger }) => [trigger.note({ s: argument.s }, Actor.idFor(Notes)())] } })
const adv7 = Effect.gen(function* () {
  const m = new Map<string, string>()
  let clients: string | undefined
  const inner: StoreService = { save: (id, s) => Effect.sync(() => { m.set(id, s) }), load: (id) => m.get(id), ids: () => [...m.keys()], saveClients: (j) => Effect.sync(() => { clients = j }), loadClients: () => clients } as StoreService
  let dead = false
  const dying: StoreService = { ...inner, save: (id, s) => Effect.suspend(() => { if (id.startsWith("adv103notes/")) dead = true; return dead ? Effect.void : inner.save(id, s) }), saveClients: (j) => Effect.suspend(() => dead ? Effect.void : inner.saveClients!(j)) } as StoreService
  const app = Layer.mergeAll(ShemProvider.host(notes), ShemProvider.host(teller)).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(quiet))
  const first = yield* Scope.make()
  const ctx1 = yield* Layer.buildWithScope(app.pipe(Layer.provide(Layer.succeed(ShemProvider.Store, dying))) as unknown as Layer.Layer<never>, first)
  yield* Effect.provide(Actor.client(Teller)().tell({ s: "kept" }), ctx1)
  yield* Effect.sleep("20 millis")
  assert.ok(dead, "the control: the receiver was reached")
  yield* Scope.close(first, Exit.void)
  const second = yield* Scope.make()
  const ctx2 = yield* Layer.buildWithScope(app.pipe(Layer.provide(Layer.succeed(ShemProvider.Store, inner))) as unknown as Layer.Layer<never>, second)
  let log: ReadonlyArray<string> = []
  for (let i = 0; i < 50 && log.length === 0; i++) { yield* Effect.sleep("10 millis"); log = yield* Effect.provide(Actor.client(Notes)().log(), ctx2) }
  yield* Scope.close(second, Exit.void)
  assert.deepEqual(log, ["kept"], "a triggered request sent just before a crash never arrived after the restart")
}) as unknown as Effect.Effect<void, unknown, never>

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV103-1 two calls triggered for one time, one after that time has passed, each land once (memory)", adv1)
  yield* check("ADV103-2 calls Http.provider triggers at one Date each land once", adv2)
  yield* check("ADV103-3 an upload refused for a name the filesystem cannot hold writes nothing (WorkspaceLocal, WorkspaceMemory)", adv3)
  yield* check("ADV103-4 WorkspaceMemory refuses a write under a file two levels up, as the other adapters do", adv4)
  yield* check("ADV103-5 a sleep whose timer fired just before a crash still ends after the restart (memory and SQLite providers)", adv5)
  yield* check("ADV103-7 a triggered request sent just before a crash arrives after the restart (memory and SQLite providers)", adv7)
}).pipe(Effect.ensuring(Effect.sync(() => rmSync(root, { recursive: true, force: true })))) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
