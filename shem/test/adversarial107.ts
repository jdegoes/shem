/**
 * Adversarial regressions, pass 107: each check is a bug found by the generators of pass 107
 * (`test/properties/limits.ts`, `test/properties/delivery.ts`'s callee-to-caller kinds, `test/properties/interrupts.ts`)
 * and each fails before its fix.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect, Exit, Fiber, Layer, Logger, Schema } from "effect"
import { Actor, Fn, ShemProvider, TestRuntime, Timer, Workspace, Call, Method } from "../src/shem/index.js"
import * as WorkspaceMemory from "../src/shem/WorkspaceMemory.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "120 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
const root = tempDir(join(tmpdir(), "shem-adv107-"))

// ---------------------------------------------------------------- ADV107-1
// WorkspaceMemory's `write` (WorkspaceMemory.ts `writeFile`) makes the file's directories (`mkdir -p`) and then writes
// the file; when the write fails (just-bash's filesystem holds at most 1 GiB: ENOSPC), the directories it made stay.
// Pass 106 made a failed upload undo what it made (`upload`'s `made`), but `Sandbox.write` calls `writeFile` with no
// undo, so a refused write into new directories leaves them (WorkspaceLocal's write undoes them, decision 287).
// Found by limits.ts (a write of "a new file in new directories" past the limit); workspace.ts's rollback property
// wrote its ENOSPC case at the root only.
const adv1 = Effect.gen(function* () {
  const write = Fn.client(Workspace.Sandbox.write)
  const list = Fn.client(Workspace.Sandbox.list)
  const big = "x".repeat(300_000_000)
  for (const f of ["fill1", "fill2", "fill3"]) yield* write({ workspace: "adv107-full", path: f, content: big })
  const r = yield* Effect.exit(write({ workspace: "adv107-full", path: "new/dir/f.txt", content: big }))
  assert.ok(Exit.isFailure(r), "the control: the write passed the filesystem's limit and failed")
  assert.deepEqual(yield* list({ workspace: "adv107-full", path: "/" }), ["fill1", "fill2", "fill3"], "a failed write (ENOSPC) left the directories it made")
}).pipe(Effect.provide(Layer.merge(WorkspaceMemory.layer, quiet))) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV107-2
// A store that refuses a write (full: SQLITE_FULL on a full disk, a memory store's byte cap) is not a clean failure.
// LocalSystem.deliver (internal/local.ts) applies the wire to the host (`h.receive(wire)`), whose turn has already
// queued its sends, the reply to the caller among them, and then saves the snapshot (`this.save(h)`); the save throws,
// `run` reports a defect and goes on: the caller hears success, the running actor keeps the new state, and the store
// keeps the old one, so after a restart the change its caller was told of is gone (and the next turns, saved fine,
// build on a state the store never held). Found by limits.ts ("a later turn's snapshot", refused once).
// Decision 481: the refused turn is not applied and runs again until a run of it is saved; past `RefusedTurnWait` (a
// third of the check's bound here) its caller hears `Unavailable` (`StoreRefused`, `ran: true`), and once the store has
// room the turn lands, once. So the caller hears no success the store does not hold, and the running actor and the
// store agree, the refused turn applied once.
const C = Actor.define("adv107cap", { methods: { add: { argument: { s: Schema.String }, result: Schema.Number }, log: { result: Schema.Array(Schema.String) } } })
const cap = Actor.implement(C)({
  state: Schema.Array(Schema.String), methods: { add: ({ state, argument, succeed }) => ({ state: [...state, argument.s], do: [succeed(state.length + 1)] }), log: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: [] }) }
})
const adv2 = Effect.gen(function* () {
  const m = new Map<string, string>()
  let full = false
  const store = {
    save: (id: string, s: string) => Effect.sync(() => { if (full && id.startsWith("adv107cap/")) throw new Error("the store is full"); m.set(id, s) }),
    load: (id: string) => m.get(id), remove: (id: string) => Effect.sync(() => { m.delete(id) }), ids: () => [...m.keys()], saveClients: () => Effect.void, loadClients: () => undefined
  }
  const BOUND_MS = 2_000
  const env = () => ShemProvider.host(cap).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)),
    Layer.provide(Layer.succeed(ShemProvider.RefusedTurnWait, `${BOUND_MS / 3} millis`)), Layer.provide(quiet))
  const first = yield* Effect.scoped(Effect.provide(Effect.gen(function* () {
    const a = Actor.client(C)()
    yield* a.add({ s: "kept" })
    full = true
    const refused = yield* Effect.exit(Effect.timeout(a.add({ s: "not stored" }), `${BOUND_MS} millis`))
    // (read once the store has room again: the running actor shows what the store holds, the turn tried again first)
    full = false
    const running = yield* a.log()
    const u = Exit.isFailure(refused) ? refused.cause.reasons.map((r) => (r as { defect?: unknown }).defect).find((d): d is ShemProvider.Unavailable => d instanceof ShemProvider.Unavailable) : undefined
    return { heard: Exit.isSuccess(refused) ? "success" : u !== undefined ? `Unavailable ${u.reason._tag} ran ${u.ran}` : String(refused), running }
  }), env()))
  const restored = yield* Effect.scoped(Effect.provide(Actor.client(C)().log(), env()))
  // clean: the caller hears Unavailable, not a success; the running actor and the store agree, the turn applied once
  assert.deepEqual({ ...first, restored }, { heard: "Unavailable StoreRefused ran true", running: ["kept", "not stored"], restored: ["kept", "not stored"] },
    "a turn whose snapshot the store refused: its caller heard other than Unavailable, or the running actor and the store disagree, or it was not applied once")
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV107-3
// A callee's invocation turn that sends its caller a triggered request and then an element and its end
// (`[request(caller).mark(...).trigger(), emit(1), succeed(1)]`). Pass 107 made them arrive in the order listed;
// decision 293 dropped order between messages, so the oracle is now delivery: each is applied once, none lost
// (TestRuntime and memory). Found by delivery.ts's callee-to-caller kinds.
const A = Actor.define("adv107a", { make: { r: Schema.String }, methods: { start: { argument: Schema.String }, mark: { argument: { label: Schema.String } }, log: { result: Schema.Array(Schema.String) } } })
const B = Actor.define("adv107b", { make: { r: Schema.String }, methods: { serve: { argument: { kind: Schema.String, r: Schema.String }, emits: Schema.Number, result: Schema.Number } } })
const a = Actor.implement(A)({
  state: Schema.Array(Schema.String), calls: { b: Call.many(B.methods.serve) },
  methods: {
    start: ({ self, request, argument }) => { const r = JSON.parse(self.key.slice("arg:".length)).r as string; return [request.b({ kind: argument, r }, Actor.idFor(B)({ r }))] },
    mark: ({ state, argument }) => ({ state: [...state, argument.label] }),
    log: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: [] }), response: { b: ({ state }) => ({ state: [...state, "the end of serve"] }) }, emitted: { b: ({ state }) => ({ state: [...state, "an element"] }) } }
})
const b = Actor.implement(B)({
  calls: { mark: Call.one(A.methods.mark) },
  methods: {
    serve: ({ argument, request, succeed, emit, trigger }) => {
      const note = trigger.mark({ label: "a triggered request" }, Actor.idFor(A)({ r: argument.r }))
      return argument.kind === "element" ? [note, emit(1), succeed(1)] : [note, succeed(1)]
    }
  }
})
const adv3 = Effect.gen(function* () {
  const onRuntime = (kind: string) => Effect.gen(function* () {
    const rt = new TestRuntime().register(a).register(b)
    rt.invoke(Actor.idFor(A)({ r: "t" }), A.methods.start, kind)
    rt.run()
    const f = Effect.runFork(Actor.methodClient(A)(rt.messageClient(A, Actor.idFor(A)({ r: "t" }))).log())
    rt.run()
    return yield* Fiber.join(f)
  })
  const onMemory = (kind: string) => Effect.provide(Effect.gen(function* () {
    yield* Actor.client(A)({ r: kind }).start(kind)
    yield* Effect.sleep("100 millis")
    return yield* Actor.client(A)({ r: kind }).log()
  }), ShemProvider.host(a, b).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)))
  const got = { runtimeEnd: yield* onRuntime("end"), memoryEnd: yield* onMemory("end"), memoryElement: yield* onMemory("element") }
  const sorted = (l: ReadonlyArray<string>) => [...l].sort()
  assert.deepEqual({ runtimeEnd: sorted(got.runtimeEnd), memoryEnd: sorted(got.memoryEnd), memoryElement: sorted(got.memoryElement) }, {
    runtimeEnd: ["a triggered request", "the end of serve"], memoryEnd: ["a triggered request", "the end of serve"],
    memoryElement: ["a triggered request", "an element", "the end of serve"]
  }, "a callee's triggered request, element and end, made in one turn, were not each applied once")
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV107-4, ADV107-5, ADV107-6: a store refusing a timer's or a triggered request's entry
// (a store whose writes to keys matching `refuse` throw once, as a full or busy SQLite does: SQLITE_FULL, SQLITE_BUSY)
const refusingStore = (refuse: { test?: (k: string) => boolean }) => {
  const m = new Map<string, string>()
  const guard = (k: string) => { if (refuse.test?.(k)) { refuse.test = undefined; throw new Error(`the store is full (${k})`) } }
  return {
    save: (id: string, s: string) => Effect.sync(() => { guard(id); m.set(id, s) }), load: (id: string) => m.get(id),
    remove: (id: string) => Effect.sync(() => { guard(id); m.delete(id) }), ids: () => [...m.keys()], saveClients: () => Effect.void, loadClients: () => undefined
  }
}
const capEnv = (store: ReturnType<typeof refusingStore>) => ShemProvider.host(cap, fwd).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
const Fwd = Actor.define("adv107fwd", { methods: { go: { argument: { s: Schema.String } } } })
const fwd = Actor.implement(Fwd)({ calls: { add: Call.one(C.methods.add) }, methods: { go: ({ argument, request, trigger }) => [trigger.add({ s: argument.s }, Actor.idFor(C)())] } })

// ADV107-4: `triggerAt(at)` on memory/SQLite (internal/local.ts `schedule`) arms the timer in memory (`this.arm(t)`) and
// then saves it (`this.store!.save(TIMER + t.id, ...)`). When the save throws, the caller's `triggerAt` fails, but the
// timer stays armed and fires: a call its caller heard refused is applied (and, as it was never stored, it is lost if
// the process restarts first: neither refused nor durable). Found by limits.ts ("a timer's entry", refused once).
const adv4 = Effect.gen(function* () {
  const refuse: { test?: (k: string) => boolean } = {}
  const store = refusingStore(refuse)
  const got = yield* Effect.scoped(Effect.provide(Effect.gen(function* () {
    const a = Actor.client(C)()
    yield* a.add({ s: "kept" })
    refuse.test = (k) => k.startsWith("~timer/")
    const sent = yield* Effect.exit(a.add.triggerAt(new Date(Date.now() + 50), { s: "triggered at" }))
    yield* Effect.sleep("300 millis")
    return { heard: Exit.isSuccess(sent) ? "success" : "a failure", log: yield* a.log() }
  }), capEnv(store)))
  assert.ok(got.heard === "success" || !got.log.includes("triggered at"), `a triggerAt its caller heard refused was applied: ${JSON.stringify(got)}`)
}) as unknown as Effect.Effect<void, unknown, never>

// ADV107-5: a fired timer leaves the store once its wire is applied (internal/local.ts `run`: `this.drop(TIMER + timer)`),
// outside the `try` that guards each delivery. `run` is called from the timer's `setTimeout` callback, so a store that
// refuses that removal (SQLITE_BUSY, SQLITE_FULL, an I/O error) throws out of a timer callback: an uncaught exception,
// which ends the Node process. A triggered request's removal (`this.drop(TRIGGERED_PREFIX + id)`) is the same. Found by
// limits.ts ("a timer's entry", refused until the restart: its removal refused too).
const adv5 = Effect.gen(function* () {
  const uncaught: Array<string> = []
  const onUncaught = (e: unknown) => { uncaught.push(String(e)) }
  // (the process's own handler is replaced while this runs: an uncaught exception would end the test run)
  const saved = process.listeners("uncaughtException")
  process.removeAllListeners("uncaughtException"); process.on("uncaughtException", onUncaught)
  // (restored by Effect.ensuring, not a `finally`: a failed or interrupted `yield*` skips a generator's `finally`)
  yield* Effect.gen(function* () {
    const refuse: { test?: (k: string) => boolean } = {}
    const store = refusingStore(refuse)
    yield* Effect.scoped(Effect.provide(Effect.gen(function* () {
      const a = Actor.client(C)()
      yield* a.add.triggerAt(new Date(Date.now() + 50), { s: "triggered at" })
      // (only its removal, once fired and applied, is refused)
      refuse.test = (k) => k.startsWith("~timer/")
      yield* Effect.sleep("300 millis")
    }), capEnv(store)))
  }).pipe(Effect.ensuring(Effect.sync(() => { process.removeListener("uncaughtException", onUncaught); for (const l of saved) process.on("uncaughtException", l) })))
  assert.deepEqual(uncaught, [], "a store refusing a fired timer's removal threw out of the provider's timer callback (an uncaught exception ends the process)")
}) as unknown as Effect.Effect<void, unknown, never>

// ADV107-6: a triggered request is kept in the store inside its sender's turn (internal/local.ts transport `send`:
// `this.store.save(TRIGGERED_PREFIX + id, ...)`, decision 286), so it is applied at least once. When that save throws, the throw
// leaves `h.receive` part way (the turn's state and its reply already committed, its later sends not made, its
// snapshot not saved): the sender's caller hears success, and the triggered request is never sent nor stored. Found by
// limits.ts ("a triggered request's entry").
const adv6 = Effect.gen(function* () {
  const refuse: { test?: (k: string) => boolean } = {}
  const store = refusingStore(refuse)
  const got = yield* Effect.scoped(Effect.provide(Effect.gen(function* () {
    const a = Actor.client(C)()
    yield* a.add({ s: "kept" })
    refuse.test = (k) => k.startsWith("~triggered/")
    const sent = yield* Effect.exit(Effect.timeout(Actor.client(Fwd)().go({ s: "triggered" }), "2 seconds"))
    yield* Effect.sleep("200 millis")
    return { heard: Exit.isSuccess(sent) ? "success" : "a failure", log: yield* a.log() }
  }), capEnv(store)))
  assert.ok(got.heard !== "success" || got.log.includes("triggered"), `the sender's caller heard success, but its triggered request was lost: ${JSON.stringify(got)}`)
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV107-7
// Delivery across a restart: a turn makes a request and then a triggered request to one actor
// (`[call("req", first, to), request(to).mark(second).trigger()]`), and the process dies once the receiver's first
// snapshot is written, before it applied either. On recovery both must be applied (at least once), whichever first:
// pass 107 also kept them in the order made, which decision 293 dropped. Found by delivery.ts's restart points
// ("after deliver before ack", "before persist"), on SQLite and memory-durable.
const R7 = Actor.define("adv107r7", { make: { r: Schema.String }, methods: { mark: { argument: { label: Schema.String } }, log: { result: Schema.Array(Schema.String) } } })
const r7 = Actor.implement(R7)({
  state: Schema.Array(Schema.String), methods: { mark: ({ state, argument }) => ({ state: [...state, argument.label] }), log: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: [] }) }
})
const S7 = Actor.define("adv107s7", { make: { r: Schema.String }, methods: { go: {} } })
const s7 = Actor.implement(S7)({
  calls: { req: Call.many(R7.methods.mark), mark: Call.one(R7.methods.mark) },
  methods: {
    go: ({ self, request, trigger }) => {
      const to = Actor.idFor(R7)({ r: JSON.parse(self.key.slice("arg:".length)).r as string })
      return [request.req({ label: "first: a request" }, to), trigger.mark({ label: "second: triggered" }, to)]
    }
  }
})
const adv7 = Effect.gen(function* () {
  const m = new Map<string, string>()
  let clients: string | undefined
  // (dies once the receiver's first snapshot is written: every write after it is dropped, the process gone)
  let dead = false, armed = false
  const store = {
    // (armed once the submission's record is written: its own entry, `~receipt/<handle>`, ticket 32)
    save: (id: string, v: string) => Effect.sync(() => { if (dead) return; m.set(id, v); if (id.startsWith("~receipt")) armed = true; else if (armed && id.startsWith("adv107r7/")) dead = true }),
    load: (id: string) => m.get(id), remove: (id: string) => Effect.sync(() => { if (!dead) m.delete(id) }), ids: () => [...m.keys()],
    saveClients: (j: string) => Effect.sync(() => { if (dead) return; clients = j }), loadClients: () => clients
  }
  const env = () => ShemProvider.host(r7, s7).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  yield* Effect.scoped(Effect.provide(Effect.gen(function* () {
    yield* Actor.client(S7)({ r: "x" }).go.submit()
    yield* Effect.sleep("100 millis")
  }), env()))
  assert.ok(dead, "the control: the store died where the test puts it")
  dead = false; armed = false
  const log = yield* Effect.scoped(Effect.provide(Effect.gen(function* () {
    yield* Effect.sleep("200 millis")
    return yield* Actor.client(R7)({ r: "x" }).log()
  }), env()))
  const firsts = log.filter((l, i) => log.indexOf(l) === i)
  assert.deepEqual([...firsts].sort(), ["first: a request", "second: triggered"], `after the restart the request or the triggered request was lost (log ${JSON.stringify(log)})`)
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV107-8
// A stream's element is lost across a restart. A callee's invocation emits an element to its caller and goes on (a
// timer before its end); the callee's snapshot (the element sent) is saved, and the process dies before the caller's
// snapshot (the element applied) is. On recovery the caller re-sends its pending request (internal/local.ts `resume`:
// `h.resend`), which the callee, still serving that handle, takes as a duplicate and drops; nothing re-sends the
// element, so the caller hears the end without it (only Effect code's durable client records keep elements). Found by
// delivery.ts's callee-to-caller kinds at the restart point "during recovery", on SQLite and memory-durable.
const A8 = Actor.define("adv107a8", { make: { r: Schema.String }, methods: { start: {}, log: { result: Schema.Array(Schema.String) } } })
const B8 = Actor.define("adv107b8", { make: { r: Schema.String }, methods: { feed: { emits: Schema.Number, result: Schema.Number } } })
const a8 = Actor.implement(A8)({
  state: Schema.Array(Schema.String), calls: { b: Call.many(B8.methods.feed) },
  methods: {
    start: ({ self, request }) => [request.b(undefined as never, Actor.idFor(B8)({ r: JSON.parse(self.key.slice("arg:".length)).r as string }))],
    log: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: [] }), emitted: { b: ({ state }) => ({ state: [...state, "an element"] }) }, response: { b: ({ state }) => ({ state: [...state, "the end"] }) } }
})
const b8 = Actor.implement(B8)({
  methods: {
    feed: Method.implement(B8.methods.feed)({
      calls: { t: Call.many(Timer.Sleep) },
      on: { start: ({ emit, request }: any) => [emit(1), request.t({ millis: 50 })], response: { t: ({ succeed }: any) => [succeed(1)] } }
    } as never)
  } as never
})
const adv8 = Effect.gen(function* () {
  const m = new Map<string, string>()
  let clients: string | undefined
  // (dies at the caller's snapshot holding the element: that write and every later one dropped)
  let dead = false
  const store = {
    save: (id: string, v: string) => Effect.sync(() => { if (!dead && id.startsWith("adv107a8/") && v.includes("an element")) dead = true; if (!dead) m.set(id, v) }),
    load: (id: string) => m.get(id), remove: (id: string) => Effect.sync(() => { if (!dead) m.delete(id) }), ids: () => [...m.keys()],
    saveClients: (j: string) => Effect.sync(() => { if (!dead) clients = j }), loadClients: () => clients
  }
  const env = () => ShemProvider.host(a8, b8).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  yield* Effect.scoped(Effect.provide(Effect.gen(function* () {
    yield* Actor.client(A8)({ r: "x" }).start.submit()
    yield* Effect.sleep("20 millis")
  }), env()))
  assert.ok(dead, "the control: the store died where the test puts it")
  dead = false
  const log = yield* Effect.scoped(Effect.provide(Effect.gen(function* () {
    yield* Effect.sleep("300 millis")
    return yield* Actor.client(A8)({ r: "x" }).log()
  }), env()))
  assert.deepEqual(log, ["an element", "the end"], "after a restart, the caller heard its callee's end without the element emitted before it")
}) as unknown as Effect.Effect<void, unknown, never>

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV107-1 WorkspaceMemory: a write refused for room (ENOSPC) leaves no directory it made", adv1)
  yield* check("ADV107-2 memory/SQLite providers: a turn whose snapshot the store keeps refusing: its caller hears Unavailable, not success, and the running actor keeps what the store keeps", adv2)
  yield* check("ADV107-3 a callee's triggered request, element and end to its caller, made in one turn, are each applied once (TestRuntime and memory)", adv3)
  yield* check("ADV107-4 memory/SQLite providers: a triggerAt(at) whose timer the store refuses is not applied", adv4)
  yield* check("ADV107-5 memory/SQLite providers: a store refusing a fired timer's removal does not throw out of a timer callback", adv5)
  yield* check("ADV107-6 memory/SQLite providers: a triggered request whose entry the store refuses is not lost behind its sender's success", adv6)
  yield* check("ADV107-7 memory-durable/SQLite: after a restart, a request and a triggered request from one turn are both applied", adv7)
  yield* check("ADV107-8 memory-durable/SQLite: an element a callee emitted before a restart reaches its caller before the end", adv8)
}) as Effect.Effect<void>).then(() => { rmSync(root, { recursive: true, force: true }); process.exit(failed ? 1 : 0) }, (e) => { console.error(e); process.exit(1) })
