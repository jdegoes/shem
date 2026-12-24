/**
 * Property suite: resource limits as a fault shape (pass 107's third generator). Every storage Shem writes can be
 * full: a workspace's filesystem (WorkspaceMemory's just-bash holds 1 GiB; a disk, or a file size limit, for
 * WorkspaceLocal), and the provider's store (a memory store with a byte cap, SQLite on a full disk). The limit is hit
 * at each step an operation writes, and the failure must be clean:
 *
 * - (a) refused: the caller hears a failure (an error, a defect or an interruption), never a success;
 * - (b) no partial state: the workspace's tree, or the actor's state, is what it was before the operation, both as
 *   the running provider shows it and as the store holds it (a new provider over the same store reads the same);
 * - (c) recovery works: once there is room again, the next operation succeeds, and survives a restart.
 *
 * Dimensions (decision 289: every shape, every pair):
 * - workspaces (WorkspaceMemory, its 1 GiB filled first): the operation (write, upload, edit), where it writes (a new
 *   file in new directories, a new file in an existing directory, over an existing file), and the step of an upload
 *   that passes the limit (its first, a middle, its last file);
 * - stores (a memory store and a SQLite store, each wrapped to refuse writes as a full store does): the write that
 *   is refused (an actor's first snapshot, a later turn's snapshot, a creation's record, a triggered request's entry,
 *   a timer's entry, a submitted invocation's client record) and how (refused once; refused for good: a byte cap
 *   the actor's state has outgrown, lifted before the restart).
 *
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_SCRATCH` (SQLite's folder), `SHEM_PROPERTY_DEBUG`,
 * `SHEM_LIMITS_ONLY=workspace|store`.
 */
import { Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Fn, ShemProvider, Timer, Workspace, Call, Method } from "../../src/shem/index.js"
import * as WorkspaceLocal from "../../src/shem/WorkspaceLocal.js"
import * as WorkspaceMemory from "../../src/shem/WorkspaceMemory.js"
import * as WorkspaceRemote from "../../src/shem/WorkspaceRemote.js"
import type { Failure } from "./common.js"
import { fail, finish, seed, show } from "./common.js"
import { combinations, Coverage, dimension, pick, rng, seedOf, shapePass } from "./shapes.js"
import type { Row } from "./shapes.js"
import { tempDir } from "../temp.js"

const r = rng(seedOf(`${seed}:limits`))
const quietLogs = Logger.layer([])
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
const root = tempDir(join(scratch, "shem-limits-"))
const debug = (s: string) => { if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${s}`) }
const only = process.env.SHEM_LIMITS_ONLY
const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v !== null && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v
const sameJson = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))
const brief = (t: Readonly<Record<string, string>>) => show(Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.length > 20 ? `(${v.length} bytes)` : v])))

// ================================================================ workspaces: WorkspaceMemory's 1 GiB

const wsDims = [
  dimension("operation", ["write", "upload", "edit"] as const),
  dimension("target", ["a new file in new directories", "a new file in an existing directory", "over an existing file"] as const),
  dimension("step", ["the first file", "a middle file", "the last file"] as const)
]
interface WsCase { readonly op: string; readonly target: string; readonly step: string; readonly depth: number }
/** The fill: three 300 MB files (900 MB of the 1 GiB), so a 300 MB file passes the limit. */
const FILL = 300_000_000
const checkWs = (c: WsCase): Effect.Effect<Failure | undefined> => Effect.scoped(Effect.gen(function* () {
  const scope = yield* Effect.scope
  const ctx = yield* Layer.buildWithScope(Layer.merge(WorkspaceMemory.layer, quietLogs), scope)
  // (each call run in ctx, where the Sandbox functions are: a client's calls carry their requirement, decision 340)
  const fns = Object.fromEntries((["upload", "write", "edit", "read", "list"] as const).map((op) => [op, (a: unknown) =>
    Effect.provide((Fn.client(Workspace.Sandbox[op] as never) as unknown as (a: unknown) => Effect.Effect<unknown, unknown, any>)(a), ctx)])) as Record<string, (a: unknown) => Effect.Effect<unknown, unknown>>
  const workspace = "limits"
  const big = "B".repeat(FILL)
  const tree = (): Effect.Effect<Record<string, string>, unknown> => Effect.gen(function* () {
    const out: Record<string, string> = {}
    const walk = (p: string): Effect.Effect<void, unknown> => Effect.gen(function* () {
      for (const n of (yield* fns.list!({ workspace, path: p })) as ReadonlyArray<string>) {
        const q = p === "" ? n : `${p}/${n}`
        const t = yield* Effect.exit(fns.read!({ workspace, path: q }))
        if (Exit.isSuccess(t)) out[q] = String((t.value as string).length)
        else { out[`${q}/`] = ""; yield* walk(q) }
      }
    })
    yield* walk("")
    return out
  })
  // the starting tree: an existing directory and file, then the fill
  yield* fns.upload!({ workspace, files: { "dir/old.txt": "OLD text", "keep.txt": "keep" } })
  for (const f of ["fill1", "fill2", "fill3"]) yield* fns.write!({ workspace, path: f, content: big })
  const before = yield* tree()
  const deep = Array.from({ length: c.depth }, (_, i) => `n${i}`).join("/")
  const path = c.target === "a new file in new directories" ? `${deep}/f.txt` : c.target === "a new file in an existing directory" ? "dir/new.txt" : "dir/old.txt"
  let run: Effect.Effect<unknown, unknown>
  if (c.op === "write") run = fns.write!({ workspace, path, content: big })
  else if (c.op === "edit") run = fns.edit!({ workspace, path: "dir/old.txt", old: "OLD", new: big })
  else {
    // the big file at the step; small files of the same target shape around it
    const small = (i: number) => c.target === "a new file in new directories" ? `${deep}x${i}/s.txt` : c.target === "a new file in an existing directory" ? `dir/s${i}.txt` : "keep.txt"
    const at = c.step === "the first file" ? 0 : c.step === "a middle file" ? 1 : 2
    const entries: Array<[string, string]> = [[small(0), "s0"], [small(1), "s1"]]
    entries.splice(at, 0, [path, big])
    run = fns.upload!({ workspace, files: Object.fromEntries(entries) })
  }
  const exit = yield* Effect.exit(Effect.timeout(run, "60 seconds"))
  if (Exit.isSuccess(exit)) return fail(`(a) the operation passed the filesystem's limit and succeeded`)
  const after = yield* tree()
  if (!sameJson(after, before)) return fail(`(b) a refused ${c.op} left ${brief(after)}\n    before: ${brief(before)}`)
  // (c) room again: a fill removed by writing it small, then the same operation succeeds
  yield* fns.write!({ workspace, path: "fill1", content: "small" })
  const again = yield* Effect.exit(Effect.timeout(run, "60 seconds"))
  if (Exit.isFailure(again)) return fail(`(c) with room again, the ${c.op} failed: ${String(again.cause).split("\n")[0]}`)
  return undefined
}).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`the case itself failed: ${String(cause).split("\n").slice(0, 3).join(" / ")}`)))))
const showWs = (c: WsCase) => `WorkspaceMemory, its 1 GiB nearly full: ${c.op} ${c.target}${c.op === "upload" ? `, the limit passed at ${c.step}` : ""} (depth ${c.depth})`

// ================================================================ workspaces on disk: a file size limit (EFBIG, standing for a full disk)

const diskDims = [dimension("adapter", ["WorkspaceLocal", "WorkspaceRemote over WorkspaceLocal"] as const), ...wsDims]
const FSIZE_KB = 64
/** The child process: one operation under `ulimit -f`, on a fresh Layer; prints whether it succeeded. */
const child = process.env.SHEM_LIMITS_CHILD
const runChild = (job: string) => {
  const { adapter, at, op, a } = JSON.parse(job) as { adapter: string; at: string; op: string; a: Record<string, unknown> }
  const layer = (adapter === "WorkspaceLocal" ? WorkspaceLocal.layer(at)
    : Layer.unwrap(Effect.map(Effect.provide(WorkspaceRemote.handler, WorkspaceLocal.layer(at)), (handle) => WorkspaceRemote.layer("http://box.test", { fetch: (input, init) => handle(new Request(input as string, init)) })))) as unknown as Layer.Layer<never>
  const f = op === "write" ? Workspace.Sandbox.write : op === "edit" ? Workspace.Sandbox.edit : Workspace.Sandbox.upload
  Effect.runPromise(Effect.provide(Effect.gen(function* () {
    const call = Fn.client(f as never) as unknown as (x: unknown) => Effect.Effect<unknown, unknown>
    const r0 = yield* Effect.exit(call(a))
    process.stdout.write(JSON.stringify({ ok: Exit.isSuccess(r0) }))
  // (stdout is this child's answer: quiet where the call runs and where its implementation was built, which logs a
  // crash, decision 636)
  }), Layer.merge(layer.pipe(Layer.provide(quietLogs)), quietLogs)) as Effect.Effect<void>).then(() => process.exit(0), (e) => { console.error(e); process.exit(2) })
}
const diskTree = (dir: string): Record<string, string> => {
  const out: Record<string, string> = {}
  const walk = (d: string, rel: string) => { if (!existsSync(d)) return; for (const n of readdirSync(d)) { const full = join(d, n), q = rel === "" ? n : `${rel}/${n}`; if (statSync(full).isDirectory()) { out[`${q}/`] = ""; walk(full, q) } else out[q] = String(readFileSync(full).length) } }
  walk(dir, "")
  return out
}
let diskRuns = 0
const checkDisk = (c: WsCase & { readonly adapter: string }): Failure | undefined => {
  const at = join(root, `disk${++diskRuns}`)
  const workspace = "limits"
  // the starting tree, written by a first child (no limit): an existing directory and file
  const self = fileURLToPath(import.meta.url)
  const job = (op: string, a: Record<string, unknown>, limit: boolean) => {
    const out = spawnSync("sh", ["-c", `${limit ? `ulimit -f ${FSIZE_KB}; ` : ""}exec "${process.execPath}" "${self}"`], { env: { ...process.env, SHEM_LIMITS_CHILD: JSON.stringify({ adapter: c.adapter, at, op, a: { workspace, ...a } }) }, encoding: "utf8" })
    return (JSON.parse(out.stdout || "{}") as { ok?: boolean }).ok
  }
  job("upload", { files: { "dir/old.txt": "OLD text", "keep.txt": "keep" } }, false)
  const dir = join(at, readdirSync(at)[0]!)
  const before = diskTree(dir)
  const big = "B".repeat(FSIZE_KB * 1024 * 2)
  const deep = Array.from({ length: c.depth }, (_, i) => `n${i}`).join("/")
  const path = c.target === "a new file in new directories" ? `${deep}/f.txt` : c.target === "a new file in an existing directory" ? "dir/new.txt" : "dir/old.txt"
  let op: string, a: Record<string, unknown>
  if (c.op === "write") { op = "write"; a = { path, content: big } }
  else if (c.op === "edit") { op = "edit"; a = { path: "dir/old.txt", old: "OLD", new: big } }
  else {
    const small = (i: number) => c.target === "a new file in new directories" ? `${deep}x${i}/s.txt` : c.target === "a new file in an existing directory" ? `dir/s${i}.txt` : "keep.txt"
    const entries: Array<[string, string]> = [[small(0), "s0"], [small(1), "s1"]]
    entries.splice(c.step === "the first file" ? 0 : c.step === "a middle file" ? 1 : 2, 0, [path, big])
    op = "upload"; a = { files: Object.fromEntries(entries) }
  }
  const ok = job(op, a, true)
  if (ok !== false) return fail(`(a) the operation past the file size limit ${ok === true ? "succeeded" : "did not report"}`)
  const after = diskTree(dir)
  if (!sameJson(after, before)) return fail(`(b) a refused ${c.op} left ${show(after)}\n    before: ${show(before)}`)
  if (job(op, a, false) !== true) return fail(`(c) with room again, the ${c.op} failed`)
  return undefined
}

// ================================================================ stores: a refused write

const Recv = Actor.define("limrecv", {
  make: { r: Schema.String },
  methods: { add: { argument: { s: Schema.String }, result: Schema.Number }, later: { argument: { s: Schema.String }, result: Schema.String }, log: { result: Schema.Array(Schema.String) } }
})
/** `later`'s timer (ms). */
const LATER_MS = 20
/** `later`: a durable timer of the handler's own (`LATER_MS`), then its text, which the actor keeps once served. */
const later = Method.implement(Recv.methods.later)({
  calls: { t: Call.many(Timer.Sleep) },
  on: { start: ({ request }: any) => [request.t({ millis: LATER_MS })], response: { t: ({ argument, succeed }: any) => [succeed(argument.s)] } }
} as never)
const recv = Actor.implement(Recv)({
  state: Schema.Array(Schema.String), methods: {
    add: ({ state, argument, succeed }: any) => ({ state: [...state, argument.s], do: [succeed(state.length + 1)] }),
    later,
    log: ({ state, succeed }: any) => [succeed(state)]
  },
  on: { start: () => ({ state: [] }), ended: { later: ({ state, outcome }: any) => ({ state: Exit.isSuccess(outcome) ? [...state, outcome.value] : state }) } }
} as never)
const Made = Actor.define("limmade", { make: { tag: Schema.String }, methods: { tag: { result: Schema.String } } })
const made = Actor.implement(Made)({ state: Schema.String, methods: { tag: ({ state, succeed }: any) => [succeed(state)] },
  on: { start: ({ argument }: any) => ({ state: argument.tag }) } } as never)
const Fwd = Actor.define("limfwd", { make: { r: Schema.String }, methods: { go: { argument: { s: Schema.String } } } })
const fwd = Actor.implement(Fwd)({
  calls: { add: Call.one(Recv.methods.add) },
  methods: { go: ({ self, argument, trigger }: any) => [trigger.add({ s: argument.s }, Actor.idFor(Recv)({ r: JSON.parse(self.key.replace(/^arg:/, "")).r }))] }
} as never)

const storeDims = [
  dimension("store", ["memory store", "SQLite store"] as const),
  dimension("refused write", ["an actor's first snapshot", "a later turn's snapshot", "a creation's record", "a triggered request's entry", "a timer's entry", "a handler's timer entry", "a submitted invocation's client record"] as const),
  dimension("how", ["refused once", "refused until the restart"] as const)
]
interface StoreCase { readonly store: string; readonly refused: string; readonly how: string; readonly text: string }
type Svc = ShemProvider.Store["Service"]
/** A store wrapper that refuses writes as a full store does: those `refusing` matches throw. */
const refusingStore = (inner: Svc, refusing: { test?: (key: string) => boolean; once: boolean; hits: number }): Svc => {
  const guard = (key: string) => {
    if (refusing.test?.(key)) { refusing.hits++; if (refusing.once) refusing.test = undefined; throw Object.assign(new Error(`the store is full (writing ${key})`), { code: "SQLITE_FULL" }) }
  }
  return {
    save: (id, s) => Effect.suspend(() => { guard(id); return inner.save(id, s) }),
    load: (id) => inner.load(id),
    ids: () => inner.ids?.() ?? [],
    ...(inner.remove ? { remove: (id: string) => Effect.suspend(() => { guard(id); return inner.remove!(id) }) } : {}),
    saveClients: (json) => Effect.suspend(() => { guard("~clients"); return inner.saveClients?.(json) ?? Effect.void }),
    loadClients: () => inner.loadClients?.()
  }
}
/** How long the stores' cases wait for an answer or a read (ms). */
const QUICK_MS = 3_000
/** The provider's `RefusedTurnWait` in the stores' cases: a third of `QUICK_MS`, so a call whose turn the store keeps
 *  refusing is answered (`Unavailable`, `StoreRefused`) within it, and the pause between its tries, which grows to
 *  this at most, lets the turn run again within it once the store has room (at the default, 15 s, each case refused
 *  until the restart waited out both reads, 3 s each: 6.5 s a case for nothing, decision 481). */
const REFUSED_TURN_WAIT_MS = QUICK_MS / 3
let storeRuns = 0
/** Exceptions no one caught while a case ran (a store's refusal thrown out of a provider's timer: the process would
 *  have crashed); each fails its case. */
const uncaught: Array<string> = []
process.on("uncaughtException", (e) => { uncaught.push(e instanceof Error ? (e.stack ?? e.message).split("\n").slice(0, 4).join(" / ") : String(e)) })
const checkStore = (c: StoreCase): Effect.Effect<Failure | undefined> => Effect.gen(function* () {
  const rid = `s${++storeRuns}-${Date.now()}`
  const began = Date.now()
  const dir = c.store === "SQLite store" ? tempDir(join(root, "sqlite-")) : undefined
  const innerScope = yield* Scope.make()
  const inner = (yield* Effect.provide(Effect.service(ShemProvider.Store), yield* Layer.buildWithScope(dir ? ShemProvider.sqliteStore(join(dir, "shem.db")) : ShemProvider.memoryStore, innerScope))) as Svc
  const refusing: { test?: (key: string) => boolean; once: boolean; hits: number } = { once: c.how === "refused once", hits: 0 }
  const store = refusingStore(inner, refusing)
  const provider = () => ShemProvider.host(recv as never, made as never, fwd as never).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)),
    Layer.provide(Layer.succeed(ShemProvider.RefusedTurnWait, `${REFUSED_TURN_WAIT_MS} millis`)), Layer.provide(quietLogs)) as unknown as Layer.Layer<never>
  let scope = yield* Scope.make()
  let ctx = yield* Layer.buildWithScope(provider(), scope)
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const log = (r0: string) => inCtx(Actor.client(Recv)({ r: r0 }).log()) as Effect.Effect<ReadonlyArray<string>, unknown>
  const quick = <X>(e: Effect.Effect<X, unknown>) => Effect.exit(Effect.timeout(e, `${QUICK_MS} millis`))
  const recvKey = (r0: string) => (k: string) => k.startsWith("limrecv/") && k.includes(JSON.stringify(r0).slice(1, -1))
  // warm up: the actor exists (except for its first snapshot's case), with one entry
  const fresh = c.refused === "an actor's first snapshot"
  const target = fresh ? `${rid}-new` : rid
  if (!fresh) yield* inCtx(Actor.client(Recv)({ r: rid }).add({ s: "warm" }))
  const before = fresh ? [] : yield* log(rid)
  // arm the refusal, and run the operation
  let createdId: unknown
  switch (c.refused) {
    case "an actor's first snapshot": case "a later turn's snapshot": refusing.test = recvKey(target); break
    case "a creation's record": refusing.test = (k) => k.startsWith("shem-init:limmade/"); break
    case "a triggered request's entry": refusing.test = (k) => k.startsWith("~triggered"); break
    case "a timer's entry": case "a handler's timer entry": refusing.test = (k) => k.startsWith("~timer"); break
    case "a submitted invocation's client record": refusing.test = (k) => k.startsWith("~receipt"); break
  }
  const op: Effect.Effect<unknown, unknown> =
    c.refused === "a creation's record" ? Effect.map(inCtx(Actor.create(Made)({ tag: c.text }) as never), (id) => { createdId = id; return id })
    : c.refused === "a triggered request's entry" ? inCtx(Actor.client(Fwd)({ r: target }).go({ s: c.text }))
    : c.refused === "a timer's entry" ? inCtx(Actor.client(Recv)({ r: target }).add.triggerAt(new Date(Date.now() + 150), { s: c.text }))
    : c.refused === "a handler's timer entry" ? inCtx(Actor.client(Recv)({ r: target }).later({ s: c.text }))
    : c.refused === "a submitted invocation's client record" ? inCtx(Actor.client(Recv)({ r: target }).add.submit({ s: c.text }))
    : inCtx(Actor.client(Recv)({ r: target }).add({ s: c.text }))
  const exit = yield* quick(op)
  yield* Effect.sleep("300 millis")
  const answered = Exit.isSuccess(exit)
  const hit = refusing.hits > 0
  // what the running provider shows, once the store has room again (while it refuses, a read's turn is refused too)
  refusing.test = undefined
  // (a call that heard Unavailable, StoreRefused, is still tried: its turn lands within the longest pause between tries,
  // and a handler's timer then ends within its own time. Its actor is read until it shows the call, or past that bound,
  // whichever is first: a caller told `ran: true` reads so)
  const stillTried = Exit.isFailure(exit) && exit.cause.reasons.some((r) => (r as { defect?: unknown }).defect instanceof ShemProvider.Unavailable && ((r as { defect: ShemProvider.Unavailable }).defect.reason._tag === "StoreRefused"))
  if (stillTried) {
    const until = Date.now() + REFUSED_TURN_WAIT_MS + LATER_MS + QUICK_MS
    for (;;) {
      const now = yield* quick(log(target))
      if ((Exit.isSuccess(now) && now.value.includes(c.text)) || Date.now() > until) break
      yield* Effect.sleep(`${LATER_MS} millis`)
    }
  }
  const shown = c.refused === "a creation's record" ? (createdId === undefined ? "not created" : yield* Effect.map(quick(inCtx(Actor.client(Made)(createdId as never).tag())), (x) => Exit.isSuccess(x) ? `created ${String(x.value)}` : "not created"))
    : yield* Effect.map(quick(log(target)), (x) => Exit.isSuccess(x) ? JSON.stringify(x.value) : "(no answer)")
  // restart over the same store, and read again
  yield* Scope.close(scope, Exit.void)
  scope = yield* Scope.make()
  ctx = yield* Layer.buildWithScope(provider(), scope)
  yield* Effect.sleep("300 millis")
  const restored = c.refused === "a creation's record" ? (createdId === undefined ? "not created" : yield* Effect.map(quick(inCtx(Actor.client(Made)(createdId as never).tag())), (x) => Exit.isSuccess(x) ? `created ${String(x.value)}` : "not created"))
    : yield* Effect.map(quick(log(target)), (x) => Exit.isSuccess(x) ? JSON.stringify(x.value) : "(no answer)")
  // (c) recovery: a later call succeeds and survives one more restart
  const later = yield* quick(inCtx(Actor.client(Recv)({ r: target }).add({ s: "later" })))
  const result = (): Failure | undefined => {
    if (uncaught.length > 0) return fail(`(a) the store's refusal was thrown where no one catches it (the process would have crashed): ${uncaught.splice(0).join("; ")}`)
    if (!hit) return c.refused === "a timer's entry" || c.refused === "a submitted invocation's client record" || c.refused === "a triggered request's entry" ? undefined : fail(`the refusal was never hit (the case does not write what it names)`)
    // a refused triggerAt, creation or submission takes no effect
    if (!answered && (c.refused === "a timer's entry" || c.refused === "a creation's record" || c.refused === "a submitted invocation's client record") && (c.refused === "a creation's record" ? restored.startsWith("created") : restored.includes(JSON.stringify(c.text))))
      return fail(`(a) its caller heard a failure, yet it took effect: ${restored.slice(0, 120)}`)
    // (b) the running provider and the store agree
    const cut = (t: string) => t.length > 120 ? `${t.slice(0, 120)}... (${t.length})` : t
    if (shown !== restored) return fail(`(b) the running provider showed ${cut(shown)}, the store held ${cut(restored)} (caller heard ${answered ? "success" : "a failure"}; before: ${cut(JSON.stringify(before))})`)
    // (a) a success the store does not hold
    const durable = c.refused === "a creation's record" ? restored.startsWith("created") : restored.includes(JSON.stringify(c.text))
    // (a triggered request is applied at least once, decision 286: its sender's success promises it)
    if (answered && !durable) return fail(`(a) the caller heard success, but after a restart the store holds no trace of it: ${restored.slice(0, 120)}`)
    if (Exit.isFailure(later)) return fail(`(c) after the store had room again, a later call failed: ${String(later.cause).split("\n")[0]}`)
    // (d) a call whose own turn the store kept refusing heard Unavailable (StoreRefused, ran) at the bound, decision 481
    if (c.how === "refused until the restart" && (c.refused === "an actor's first snapshot" || c.refused === "a later turn's snapshot" || c.refused === "a handler's timer entry")) {
      const u = Exit.isFailure(exit) ? exit.cause.reasons.map((r) => (r as { defect?: unknown }).defect).find((d): d is ShemProvider.Unavailable => d instanceof ShemProvider.Unavailable) : undefined
      if (u?.reason._tag !== "StoreRefused" || u.ran !== true) return fail(`(d) a call whose turn the store kept refusing heard ${String(exit).slice(0, 160)}, not Unavailable (StoreRefused, ran)`)
    }
    return undefined
  }
  const f0 = result()
  // (a failure of any cause fails the file: ADV107-2, -4, -5 and -6 are fixed)
  const f = f0
  debug(`${showStore(c)} (${Date.now() - began} ms): answered ${answered}, hit ${refusing.hits}, shown ${shown}, restored ${restored}: ${f ? f.reason : "holds"}`)
  yield* Scope.close(scope, Exit.void)
  yield* Scope.close(innerScope, Exit.void)
  if (dir) rmSync(dir, { recursive: true, force: true })
  return f
}).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`the case itself failed: ${String(cause).split("\n").slice(0, 3).join(" / ")}`))))
const showStore = (c: StoreCase) => `${c.store}: ${c.refused} ${c.how}`

// ================================================================ the suite

const started = Date.now()
if (child !== undefined) runChild(child)
else finish(Effect.gen(function* () {
  if (!only || only === "store") {
    const cov = new Coverage("limits / stores", storeDims)
    yield* shapePass("limits / stores: a write the store refuses is refused to its caller, leaves no state the store does not hold, and the provider recovers", cov,
      combinations(storeDims, 400, r), (row: Row): StoreCase => ({ store: row["store"]!, refused: row["refused write"]!, how: row["how"]!, text: pick(r, ["x", "é".repeat(50), "t".repeat(3000)]) }),
      checkStore, showStore)
    cov.report()
  }
  if (!only || only === "workspace") {
    const cov = new Coverage("limits / workspaces", wsDims)
    // (each case fills 1.2 GB: every pair, not every combination; an upload's step only matters to an upload)
    const rows = combinations(wsDims, 400, r)
    yield* shapePass("limits / workspaces: a write, upload or edit past WorkspaceMemory's 1 GiB is refused and leaves the tree as it was", cov, rows,
      (row: Row): WsCase => ({ op: row["operation"]!, target: row["target"]!, step: row["step"]!, depth: 1 + Math.floor(r() * 3) }), checkWs, showWs)
    cov.report()
  }
  if (!only || only === "disk") {
    const cov = new Coverage("limits / workspaces on disk", diskDims)
    yield* shapePass("limits / workspaces on disk: a write, upload or edit past a file size limit (EFBIG) is refused and leaves the tree as it was", cov,
      combinations(diskDims, 400, r), (row: Row) => ({ adapter: row["adapter"]!, op: row["operation"]!, target: row["target"]!, step: row["step"]!, depth: 1 + Math.floor(r() * 3) }), checkDisk,
      (c) => `${c.adapter} under a file size limit: ${c.op} ${c.target}${c.op === "upload" ? `, the limit passed at ${c.step}` : ""} (depth ${c.depth})`)
    cov.report()
  }
  rmSync(root, { recursive: true, force: true })
  console.log(`# ran in ${Date.now() - started} ms`)
}) as Effect.Effect<void>)
