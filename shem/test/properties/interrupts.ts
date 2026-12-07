/**
 * Property suite: interruption atomicity (pass 107's first generator, after pass 106 found an interrupted upload
 * writing on in the background, outside its lock, over a later write: ADV106-3).
 *
 * Every Effect-returning public operation that touches state is interrupted at every shape of point, and must be
 * atomic from its caller's view. The dimensions (decision 289: each shape covered, every pair of two dimensions,
 * randomness only within a shape):
 *
 * - the operation: a workspace `write`, `upload`, `edit`, `read`, `list` and `exec` on each adapter (WorkspaceLocal,
 *   WorkspaceMemory, WorkspaceRemote over WorkspaceLocal, through their Sandbox functions directly, and through the
 *   Workspace actor on memory, `Workspace.files` included); a client's call, trigger and stream, and a handler's
 *   forget, on memory and SQLite; `Http.provider`'s call, trigger and stream (over `Http.handler`, with network
 *   delay), and a call retried with its idempotency key; a `Harness.native` prompt over a scripted model with a tool;
 *   a `Model.Turn` under `Model.withBudget`; `Budget.spend`;
 * - the point: before it starts, after its first step, mid-way, at its last step, and after it completed (a step is
 *   what the operation does in order: a file of an upload, a line of a command, an element of a stream, a turn of a
 *   prompt; where an operation has one step, the points are reached by yielding to its fiber a number of times, a
 *   representative of the shape);
 * - the starting state: empty, or holding what the operation overwrites.
 *
 * The invariants:
 * - (a) the interruption is acknowledged (in 10 s);
 * - (b) the state is the one before or the one after: fully applied or fully absent (for an operation reached in
 *   process, at once on acknowledgement; for one behind a message, an actor or HTTP, once it settles: an actor
 *   call's interruption is a message, decision 290);
 * - (c) nothing keeps running after the acknowledgement settled: the state 200 ms later is the same, and no element
 *   reaches a stream's caller after its interruption;
 * - (d) the lock is released, after any undo: a later operation completes, and sees the state of (b) plus its own;
 * - (e) no invocation is left open (each that reached its actor ended), no write's temporary file is left behind.
 *
 * Environment: `SHEM_PROPERTY_SEED` (common.ts), `SHEM_PROPERTY_SCRATCH` (the local adapters' and SQLite's folder),
 * `SHEM_PROPERTY_DEBUG` (each case on stderr), `SHEM_INTERRUPTS_ONLY=<section>` (workspace, providers, http, harness,
 * budget) runs one section.
 */
import { Context, Effect, Exit, Fiber, Layer, Logger, Option, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Budget, Child, Fn, Harness, Http, Model, ShemProvider, Timer, Workspace } from "../../src/shem/index.js"
import { IdempotencyKey, withIdempotencyKey } from "../../src/shem/Idempotency.js"
import * as WorkspaceLocal from "../../src/shem/WorkspaceLocal.js"
import * as WorkspaceMemory from "../../src/shem/WorkspaceMemory.js"
import * as WorkspaceRemote from "../../src/shem/WorkspaceRemote.js"
import type { Failure } from "./common.js"
import { fail, finish, seed, show } from "./common.js"
import { combinations, Coverage, dimension, pick, rng, seedOf, shapePass } from "./shapes.js"
import type { Row } from "./shapes.js"

/** The Sandbox functions named, each call run in `ctx`, where they are available. */
const boundTo = (ctx: Context.Context<never>, ops: ReadonlyArray<keyof typeof Workspace.Sandbox>) =>
  Object.fromEntries(ops.map((op) => [op, (a: unknown) => Effect.provide((Fn.client(Workspace.Sandbox[op] as never) as unknown as (a: unknown) => Effect.Effect<unknown, unknown, any>)(a), ctx)]))
const r = rng(seedOf(`${seed}:interrupts`))
const quietLogs = Logger.layer([])
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
const root = mkdtempSync(join(scratch, "shem-interrupts-"))
const debug = (s: string) => { if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${s}`) }
const only = process.env.SHEM_INTERRUPTS_ONLY
const POINTS = ["before start", "after first step", "mid-way", "at last step", "after completion"] as const
type Point = typeof POINTS[number]
const STARTS = ["empty", "holding what it overwrites"] as const
/** Wait until `cond` holds (polling every `every` ms, at most `limit` ms); whether it did. */
const until = (cond: () => Effect.Effect<boolean, unknown> | boolean, limit = 5000, every = 1): Effect.Effect<boolean> => Effect.gen(function* () {
  const start = Date.now()
  while (Date.now() - start < limit) {
    const c = cond()
    const v = typeof c === "boolean" ? c : yield* Effect.orElseSucceed(c, () => false)
    if (v) return true
    yield* Effect.sleep(every)
  }
  return false
}) as Effect.Effect<boolean>
const yields = (n: number) => Effect.forEach(Array.from({ length: n }), () => Effect.yieldNow, { discard: true })
/** Interrupt `fiber` at `point`, its progress read by `progress` (steps done of `steps`); the acknowledgement's time. */
const interruptAt = <A, E>(fiber: Fiber.Fiber<A, E>, point: Point, steps: number, progress: () => Effect.Effect<number, unknown> | number): Effect.Effect<{ readonly acked: boolean; readonly exit: Exit.Exit<A, E> | undefined }> => Effect.gen(function* () {
  const reached = (n: number) => until(() => { const p = progress(); return typeof p === "number" ? p >= n : Effect.map(p, (x) => x >= n) }, 8000)
  switch (point) {
    case "before start": break
    case "after first step": if (steps > 1) yield* reached(1); else yield* yields(1); break
    case "mid-way": if (steps > 2) yield* reached(Math.max(1, Math.floor(steps / 2))); else yield* yields(2 + Math.floor(r() * 30)); break
    case "at last step": if (steps > 1) yield* reached(steps - 1); else yield* yields(40 + Math.floor(r() * 200)); break
    case "after completion": yield* Effect.exit(Fiber.await(fiber)); break
  }
  const ack = yield* Effect.exit(Effect.timeout(Fiber.interrupt(fiber), "10 seconds"))
  const exit = fiber.pollUnsafe()
  return { acked: Exit.isSuccess(ack), exit }
})
/** Two JSON values alike, object keys in any order. */
const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted) : v !== null && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])])) : v
const sameJson = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))
/** Read `read` until it gives the same value three times 80 ms apart (at most `limit` ms): the settled value. */
const settle = <X>(read: () => Effect.Effect<X, unknown>, limit = 6000): Effect.Effect<X, unknown> => Effect.gen(function* () {
  const start = Date.now()
  let prev = yield* read(), stable = 0
  while (stable < 2 && Date.now() - start < limit) {
    yield* Effect.sleep(80)
    const x = yield* read()
    if (sameJson(x, prev)) stable++; else { stable = 0; prev = x }
  }
  return prev
})

// ================================================================ workspaces

type WsAdapter = "WorkspaceLocal" | "WorkspaceMemory" | "WorkspaceRemote" | "Workspace.files"
type WsOp = "write" | "upload" | "edit" | "read" | "list" | "exec"
const wsDims = [
  dimension("adapter", ["WorkspaceLocal", "WorkspaceMemory", "WorkspaceRemote", "Workspace.files"] as const),
  dimension("through", ["Sandbox function", "Workspace actor"] as const),
  dimension("operation", ["write", "upload", "edit", "read", "list", "exec"] as const),
  dimension("point", POINTS),
  dimension("start", STARTS)
]
const UPLOAD_FILES = 40
type Tree = Readonly<Record<string, string>>
interface WsCase { readonly adapter: WsAdapter; readonly through: "Sandbox function" | "Workspace actor"; readonly op: WsOp; readonly point: Point; readonly start: typeof STARTS[number]; readonly n: number; readonly size: number }
const wsCaseOf = (row: Row): WsCase => {
  const adapter = row["adapter"] as WsAdapter
  // (Workspace.files has no Sandbox: it is reached through its actor only)
  const through = adapter === "Workspace.files" ? "Workspace actor" : row["through"] as WsCase["through"]
  return { adapter, through, op: row["operation"] as WsOp, point: row["point"] as Point, start: row["start"] as WsCase["start"], n: UPLOAD_FILES + Math.floor(r() * 20), size: pick(r, [1, 200_000, 2_000_000]) }
}
let wsRuns = 0
interface WsEnv {
  /** One Sandbox-style operation on this workspace. */
  readonly op: (op: WsOp, a: Record<string, unknown>) => Effect.Effect<unknown, unknown>
  /** The workspace's files (path to text), read beside the operation (not through its lock). */
  readonly tree: () => Effect.Effect<Tree, unknown>
  /** Temporary files left on disk (WorkspaceLocal's writes). */
  readonly temps: () => ReadonlyArray<string>
  readonly close: Effect.Effect<void>
}
/** Every file under a directory, by path relative to it (temporary files listed apart). */
const diskTree = (dir: string): { tree: Record<string, string>; temps: Array<string> } => {
  const tree: Record<string, string> = {}, temps: Array<string> = []
  const walk = (d: string, rel: string) => {
    if (!existsSync(d)) return
    for (const n of readdirSync(d)) {
      const full = join(d, n), p = rel === "" ? n : `${rel}/${n}`
      if (/^\.shem-write-/.test(n)) { temps.push(p); continue }
      const s = statSync(full)
      if (s.isDirectory()) { tree[`${p}/`] = ""; walk(full, p) } else tree[p] = readFileSync(full, "utf8")
    }
  }
  walk(dir, "")
  return { tree, temps }
}
const wsEnv = (c: WsCase, scope: Scope.Scope): Effect.Effect<WsEnv, unknown> => Effect.gen(function* () {
  const name = `ws${++wsRuns}`
  const at = join(root, `w${wsRuns}`)
  const sandbox = (c.adapter === "WorkspaceMemory" ? WorkspaceMemory.layer : c.adapter === "WorkspaceLocal" ? WorkspaceLocal.layer(at)
    : Layer.unwrap(Effect.map(Effect.provide(WorkspaceRemote.handler, WorkspaceLocal.layer(at)), (handle) => WorkspaceRemote.layer("http://box.test", {
      // (a network: a few milliseconds each way)
      fetch: async (input, init) => { await new Promise((res) => setTimeout(res, 2)); const resp = await handle(new Request(input as string, init)); await new Promise((res) => setTimeout(res, 2)); return resp }
    })))) as unknown as Layer.Layer<never>
  const fnLayer = Layer.merge(sandbox, quietLogs)
  const fnCtx = c.adapter === "Workspace.files" ? undefined : yield* Layer.buildWithScope(fnLayer, scope)
  // (each Sandbox function's calls, in the context that has it: a client's calls carry their need, decision 340)
  const fns = fnCtx === undefined ? undefined : boundTo(fnCtx, ["upload", "write", "read", "edit", "list", "exec"]) as Record<WsOp, (a: unknown) => Effect.Effect<unknown, unknown>>
  // the actor path: the Workspace actor on memory, over the adapter (or Workspace.files)
  const actorCtx = c.through === "Workspace actor"
    ? yield* Layer.buildWithScope((c.adapter === "Workspace.files" ? ShemProvider.host(Workspace.files) : ShemProvider.host(Workspace.sandboxed).pipe(Layer.provide(sandbox)))
      .pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quietLogs)) as unknown as Layer.Layer<never>, scope)
    : undefined
  const ws = actorCtx === undefined ? undefined : (yield* Effect.provide(Actor.client(Workspace.Workspace)({ name }) as Effect.Effect<unknown, unknown, any>, actorCtx)) as Record<WsOp, (a: unknown) => Effect.Effect<unknown, unknown, any>>
  const op = (o: WsOp, a: Record<string, unknown>) => ws !== undefined ? Effect.provide(ws[o]!(a), actorCtx!) as Effect.Effect<unknown, unknown> : fns![o]!({ workspace: name, ...a })
  // the tree, read beside the operation: from disk where it is on disk, else through list and read (unlocked)
  const dir = () => c.adapter === "WorkspaceMemory" || c.adapter === "Workspace.files" ? undefined : (existsSync(at) ? readdirSync(at).map((d) => join(at, d))[0] : undefined)
  const viaOps = (list: (p: string) => Effect.Effect<unknown, unknown>, read: (p: string) => Effect.Effect<unknown, unknown>): Effect.Effect<Tree, unknown> => Effect.gen(function* () {
    const out: Record<string, string> = {}
    const walk = (p: string): Effect.Effect<void, unknown> => Effect.gen(function* () {
      const names = (yield* list(p)) as ReadonlyArray<string>
      for (const n of names) {
        const q = p === "" ? n : `${p}/${n}`
        const sub = (yield* list(q)) as ReadonlyArray<string>
        const text = yield* Effect.exit(read(q))
        if (Exit.isSuccess(text)) out[q] = text.value as string
        else { out[`${q}/`] = ""; if (sub.length > 0) yield* walk(q) }
      }
    })
    yield* walk("")
    return out
  })
  const memoryFns = c.adapter === "WorkspaceMemory" ? fns ?? boundTo(yield* Layer.buildWithScope(fnLayer, scope), ["list", "read"]) as Record<"list" | "read", (a: unknown) => Effect.Effect<unknown, unknown>> : undefined
  // (WorkspaceMemory's actor path keeps its own just-bash instances: its tree is read through the actor)
  const tree = (): Effect.Effect<Tree, unknown> => {
    if (c.adapter === "Workspace.files" || (c.adapter === "WorkspaceMemory" && c.through === "Workspace actor"))
      return viaOps((p) => op("list", { path: p }), (p) => op("read", { path: p }))
    if (c.adapter === "WorkspaceMemory") return viaOps((p) => memoryFns!.list!({ workspace: name, path: p }), (p) => memoryFns!.read!({ workspace: name, path: p }))
    return Effect.sync(() => { const d = dir(); return d === undefined ? {} : diskTree(d).tree })
  }
  const temps = () => { const d = dir(); return d === undefined ? [] : diskTree(d).temps }
  return { op, tree, temps, close: Effect.void }
}) as unknown as Effect.Effect<WsEnv, unknown>
/** The operation of a case: its argument, its steps, and the tree it leaves (from a tree before). */
const wsPlan = (c: WsCase): { readonly a: Record<string, unknown>; readonly steps: number; readonly after: (t: Tree) => Tree; readonly changes: boolean } => {
  const big = (i: number) => `n${i}:${"x".repeat(c.size)}`
  switch (c.op) {
    case "write": return { a: { path: "d/w.txt", content: big(0) }, steps: 1, after: (t) => ({ ...t, "d/": "", "d/w.txt": big(0) }), changes: true }
    case "upload": {
      const files = Object.fromEntries(Array.from({ length: c.n }, (_, i) => [`u${i % 4}/f${i}.txt`, `new${i}:${"y".repeat(Math.min(c.size, 20_000))}`]))
      return { a: { files }, steps: c.n, after: (t) => ({ ...t, ...Object.fromEntries(Object.keys(files).map((p) => [`${p.split("/")[0]}/`, ""])), ...files }), changes: true }
    }
    case "edit": return { a: { path: "e.txt", old: "OLD", new: big(1) }, steps: 1, after: (t) => t["e.txt"] === undefined ? t : { ...t, "e.txt": t["e.txt"].replace("OLD", () => big(1)) }, changes: true }
    case "read": return { a: { path: "e.txt" }, steps: 1, after: (t) => t, changes: false }
    case "list": return { a: { path: "/" }, steps: 1, after: (t) => t, changes: false }
    case "exec": return { a: { command: `i=0; while [ $i -lt 300 ]; do echo $i >> log.txt; i=$((i+1)); done` }, steps: 300, after: (t) => t, changes: true }
  }
}
const lines = (t: Tree) => (t["log.txt"] ?? "").split("\n").filter((l) => l !== "").length
const checkWs = (c: WsCase): Effect.Effect<Failure | undefined> => Effect.scoped(Effect.gen(function* () {
  const scope = yield* Effect.scope
  const env = yield* wsEnv(c, scope)
  // the starting state
  if (c.start === "holding what it overwrites") {
    yield* env.op("upload", { files: { "e.txt": "an OLD text", "d/w.txt": "old w", ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`u${i % 4}/f${i}.txt`, `old${i}`])) } })
  } else yield* env.op("write", { path: "e.txt", content: "OLD" })
  const before = yield* env.tree()
  const plan = wsPlan(c)
  const post = plan.after(before)
  // progress: files of an upload in place with their new text, lines of a command; one-step operations yield
  const progress = (): Effect.Effect<number, unknown> => c.op === "upload"
    ? Effect.map(env.tree(), (t) => Object.entries(plan.a["files"] as Record<string, string>).filter(([p, v]) => t[p] === v).length)
    : c.op === "exec" ? Effect.map(env.tree(), lines) : Effect.succeed(0)
  const fiber = yield* Effect.forkChild(env.op(c.op, plan.a), { startImmediately: false } as never)
  const { acked, exit } = yield* interruptAt(fiber, c.point, plan.steps, progress)
  if (!acked) return fail("(a) the interruption was not acknowledged in 10 s")
  const direct = c.through === "Sandbox function"
  // (b) at once in process; behind the actor, once it settles
  let now = yield* env.tree()
  if (!direct) now = yield* settle(env.tree)
  const shown = (t: Tree) => show(Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.length > 24 ? `${v.slice(0, 12)}... (${v.length})` : v])))
  const completed = exit !== undefined && Exit.isSuccess(exit)
  if (c.op === "exec") {
    // a command: its lines are a prefix of the whole run; a completed one ran to its end
    if (completed && direct && lines(now) !== 300) return fail(`(b) a completed command left ${lines(now)} of its 300 lines`)
  } else if (!sameJson(now, before) && !sameJson(now, post)) return fail(`(b) the state is neither before nor after (${completed ? "completed" : "interrupted"}): ${shown(now)}\n    before ${shown(before)}`)
  else if (completed && !sameJson(now, post) && plan.changes) return fail(`(b) the operation completed but its change is not there: ${shown(now)}`)
  // (c) nothing keeps running
  yield* Effect.sleep("200 millis")
  const later = yield* env.tree()
  if (!sameJson(later, now)) return fail(`(c) the state changed after the interruption was acknowledged${direct ? "" : " and settled"} (${completed ? "completed" : "interrupted"}): ${shown(now)}\n    then ${shown(later)}`)
  // (d) a later operation completes and sees that state plus its own
  const next = yield* Effect.exit(Effect.timeout(env.op("write", { path: "next.txt", content: "next" }), "5 seconds"))
  if (Exit.isFailure(next)) return fail(`(d) a later write did not complete: ${String(next.cause).split("\n")[0]}`)
  const final = yield* env.tree()
  if (!sameJson(final, { ...later, "next.txt": "next" })) return fail(`(d) a later write saw ${shown(final)}, not ${shown({ ...later, "next.txt": "next" })}`)
  // (e) no temporary file left
  const temps = env.temps()
  if (temps.length > 0) return fail(`(e) temporary files left: ${show(temps)}`)
  return undefined
}).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`the case itself failed: ${String(cause).split("\n").slice(0, 4).join(" / ")}`)))))
const showWs = (c: WsCase) => `${c.adapter} through ${c.through === "Sandbox function" ? "its Sandbox functions" : "the Workspace actor"}: ${c.op} interrupted ${c.point}, starting ${c.start} (${c.op === "upload" ? `${c.n} files, ` : ""}texts of ${c.size})`

// ================================================================ providers: a client's calls, triggers and streams, a handler's forget

const Recv = Actor.define("intrecv", {
  make: { r: Schema.String },
  methods: {
    slow: { argument: { n: Schema.Number }, result: Schema.Number },
    feed: { argument: { n: Schema.Number }, yields: Schema.Number, result: Schema.Number },
    bump: { argument: { label: Schema.String } },
    report: { result: Schema.Struct({ applied: Schema.Array(Schema.String), served: Schema.Array(Schema.String) }) }
  }
})
const St = Schema.Struct({ applied: Schema.Array(Schema.String), served: Schema.Array(Schema.String) })
const tick = Child.many(Timer.Sleep)
/** `slow`: n timers of 5 ms, then applied once (one turn): an interrupted call applies nothing, or all. */
const slow = Child.invocation(Recv.methods.slow, {
  state: Schema.Struct({ n: Schema.Number, left: Schema.Number }),
  init: (a: any) => ({ n: a.n, left: a.n }),
  children: { t: tick },
  on: {
    start: ({ state, call }: any) => ({ state, do: [call("t", { millis: 5 })] }),
    done: { t: ({ state, call, succeed }: any) => state.left > 1 ? { state: { ...state, left: state.left - 1 }, do: [call("t", { millis: 5 })] } : { state: { ...state, left: 0 }, do: [succeed(state.n)] } }
  }
} as never)
/** `feed`: n elements, each after a 5 ms timer, then its end. */
const feed = Child.invocation(Recv.methods.feed, {
  state: Schema.Struct({ n: Schema.Number, i: Schema.Number }),
  init: (a: any) => ({ n: a.n, i: 0 }),
  children: { t: tick },
  on: {
    start: ({ state, call }: any) => ({ state, do: [call("t", { millis: 5 })] }),
    done: { t: ({ state, call, emit, succeed }: any) => state.i + 1 < state.n ? { state: { ...state, i: state.i + 1 }, do: [emit(state.i), call("t", { millis: 5 })] } : { state: { ...state, i: state.n }, do: [emit(state.i), succeed(state.n)] } }
  }
} as never)
const recv = Actor.implement(Recv)({
  state: St, init: () => ({ applied: [], served: [] }),
  methods: {
    slow, feed,
    bump: ({ state, argument }: any) => ({ state: { ...state, applied: [...state.applied, argument.label] } }),
    report: ({ state, succeed }: any) => [succeed(state)]
  } as never,
  on: { served: {
    slow: ({ state, input }: any) => ({ state: { ...state, served: [...state.served, `slow:${input.ok ? "ok" : input.interrupted ? "interrupted" : "error"}`], applied: input.ok ? [...state.applied, "slow"] : state.applied } }),
    feed: ({ state, input }: any) => ({ state: { ...state, served: [...state.served, `feed:${input.ok ? "ok" : input.interrupted ? "interrupted" : "error"}`] } })
  } } as never
} as never)
/** A handler that forgets a request: `go` sends `bump` forgotten after a timer (so an interruption can come first). */
const Fwd = Actor.define("intfwd", { make: { r: Schema.String }, methods: { go: { argument: { steps: Schema.Number } } } })
const fwd = Actor.implement(Fwd)({
  methods: {
    go: Child.invocation(Fwd.methods.go, {
      state: Schema.Struct({ left: Schema.Number, r: Schema.String }),
      init: (a: any) => ({ left: a.steps, r: "" }),
      children: { t: tick },
      on: {
        start: ({ state, call, self }: any) => ({ state: { ...state, r: JSON.parse(self.key.replace(/^upsert:/, "")).r }, do: [call("t", { millis: 5 })] }),
        done: { t: ({ state, call, client, succeed }: any) => state.left > 1 ? { state: { ...state, left: state.left - 1 }, do: [call("t", { millis: 5 })] }
          : { state: { ...state, left: 0 }, do: [client(Actor.upsert(Recv)({ r: state.r })).bump({ label: "forgotten" }).forget(), succeed()] } }
      }
    } as never)
  } as never
} as never)

const provDims = [
  dimension("provider", ["memory", "SQLite", "Http", "Http delayed 5 ms"] as const),
  dimension("operation", ["call", "trigger", "stream", "forget from a handler", "call retried with its key"] as const),
  dimension("point", POINTS)
]
interface ProvCase { readonly provider: string; readonly op: string; readonly point: Point; readonly n: number }
let provRuns = 0
const checkProv = (c: ProvCase): Effect.Effect<Failure | undefined> => Effect.scoped(Effect.gen(function* () {
  const scope = yield* Effect.scope
  const rid = `p${++provRuns}-${Date.now()}`
  const dir = c.provider === "SQLite" ? mkdtempSync(join(root, "sqlite-")) : undefined
  const platform = dir ? ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(join(dir, "shem.db")))) : ShemProvider.memory
  const server = yield* Layer.buildWithScope((ShemProvider.host as any)(recv, fwd).pipe(Layer.provideMerge(platform), Layer.provide(quietLogs)) as Layer.Layer<never>, scope)
  const http = c.provider.startsWith("Http")
  const keys: Array<string> = []
  const ctx = !http ? server : yield* Effect.gen(function* () {
    const handle = yield* Effect.provide(Http.handler(Recv, Fwd) as Effect.Effect<(q: Request) => Promise<Response>, never, any>, server) as Effect.Effect<(q: Request) => Promise<Response>>
    const delay = c.provider === "Http delayed 5 ms" ? 5 : 0
    const fetch = async (input: string, init: RequestInit) => {
      const k = (init.headers as Record<string, string> | undefined)?.["idempotency-key"]; if (k) keys.push(k)
      if (delay) await new Promise((res) => setTimeout(res, delay))
      const resp = await handle(new Request(input, init))
      if (delay) await new Promise((res) => setTimeout(res, delay))
      return resp
    }
    return yield* Layer.buildWithScope((ShemProvider.remote as any)({ actors: [Recv, Fwd] }).pipe(Layer.provideMerge(Http.provider("http://interrupts.test", { fetch: fetch as never })), Layer.provide(quietLogs)) as Layer.Layer<never>, scope)
  })
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.provide(e, ctx) as Effect.Effect<X, unknown>
  const m = (yield* inCtx(Actor.client(Recv)({ r: rid }) as never)) as any
  const report = () => Effect.flatMap(Effect.provide(Actor.client(Recv)({ r: rid }) as never, server) as Effect.Effect<any>, (x: any) => Effect.provide(x.report(), server)) as Effect.Effect<{ applied: ReadonlyArray<string>; served: ReadonlyArray<string> }, unknown>
  const before = yield* report()
  const seen: Array<number> = []
  let ackedAt = -1
  const KEY = `intkey-${rid}`
  const body: Effect.Effect<unknown, unknown> =
    c.op === "call" ? inCtx(m.slow({ n: c.n }))
    : c.op === "call retried with its key" ? inCtx(withIdempotencyKey(m.slow({ n: c.n }), KEY))
    : c.op === "trigger" ? inCtx(m.bump.trigger({ label: "triggered" }))
    : c.op === "stream" ? inCtx(Ch.runForEach(m.feed({ n: c.n }), (v: number) => Effect.sync(() => { if (ackedAt >= 0) seen.push(-1 - v); else seen.push(v) })))
    : Effect.flatMap(inCtx(Actor.client(Fwd)({ r: rid }) as never), (f: any) => inCtx(f.go({ steps: c.n })))
  const steps = c.op === "stream" ? c.n : c.op === "trigger" ? 1 : c.n
  const progress = () => c.op === "stream" ? seen.length : Effect.map(report(), (x) => x.served.length + x.applied.length)
  const fiber = yield* Effect.forkChild(body, { startImmediately: false } as never)
  const { acked, exit } = yield* interruptAt(fiber, c.point, c.op === "stream" ? steps : 1, progress)
  ackedAt = seen.length
  if (!acked) return fail("(a) the interruption was not acknowledged in 10 s")
  const completed = exit !== undefined && Exit.isSuccess(exit)
  if (c.op === "call retried with its key") yield* Effect.exit(Effect.timeout(inCtx(withIdempotencyKey(m.slow({ n: c.n }), KEY)), "5 seconds"))
  // settle: the actor's report stops changing
  const now = yield* settle(report)
  yield* Effect.sleep("200 millis")
  const later = yield* report()
  if (!sameJson(later, now)) return fail(`(c) the actor kept changing after the interruption settled: ${show(now)} then ${show(later)}`)
  if (seen.some((v) => v < 0)) return fail(`(c) the stream's caller got elements after its interruption was acknowledged: ${show(seen)}`)
  // (b) the actor applied the operation once or not at all; once if its caller heard it complete
  const added = later.applied.slice(before.applied.length)
  const label = c.op === "trigger" ? "triggered" : c.op === "forget from a handler" ? "forgotten" : c.op.startsWith("call") ? "slow" : undefined
  if (label !== undefined) {
    const n = added.filter((x) => x === label).length
    const most = c.op === "call retried with its key" ? 2 : 1
    if (n > most) return fail(`(b) applied ${n} times: ${show(later)}`)
    if (completed && n === 0) return fail(`(b) its caller heard it complete, but the actor never applied it: ${show(later)}`)
    if (c.point === "before start" && c.op !== "call retried with its key" && n > 0) return fail(`(b) interrupted before it started, yet applied: ${show(later)}`)
  }
  // (e) every invocation that reached the actor ended
  const open = later.served.filter((s) => !/:(ok|interrupted|error)$/.test(s))
  if (open.length > 0) return fail(`(e) invocations left open: ${show(open)}`)
  if (c.op === "call retried with its key" && http && new Set(keys.filter((k) => k === KEY)).size > 1) return fail(`the retry carried another key: ${show(keys)}`)
  // (d) a later call completes
  const next = yield* Effect.exit(Effect.timeout(inCtx(m.slow({ n: 1 })), "5 seconds"))
  if (Exit.isFailure(next)) return fail(`(d) a later call did not complete: ${String(next.cause).split("\n")[0]}`)
  if (dir) rmSync(dir, { recursive: true, force: true })
  return undefined
}).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`the case itself failed: ${String(cause).split("\n").slice(0, 4).join(" / ")}`)))))
const showProv = (c: ProvCase) => `${c.provider}: ${c.op} (${c.n} steps) interrupted ${c.point}`

// ================================================================ harness and model turns

const Tool = Fn.define("inttool", { argument: { x: Schema.Number }, result: Schema.Number })
const harnessDims = [
  dimension("point", POINTS),
  dimension("history", ["empty", "holding an exchange"] as const),
  dimension("tool", ["no tool call", "a tool call", "two tool calls in one turn"] as const)
]
interface HarnessCase { readonly point: Point; readonly history: string; readonly tool: string; readonly delay: number }
const checkHarness = (c: HarnessCase): Effect.Effect<Failure | undefined> => Effect.scoped(Effect.gen(function* () {
  const scope = yield* Effect.scope
  let turns = 0, toolCalls = 0
  const model = Model.scripted((a) => Effect.gen(function* () {
    turns++
    yield* Effect.sleep(c.delay)
    const last = a.messages[a.messages.length - 1]
    const calls = c.tool === "no tool call" || last?.role === "tool" ? [] : c.tool === "a tool call" ? [{ id: `c${turns}`, name: "inttool", params: { x: 1 } }]
      : [{ id: `c${turns}a`, name: "inttool", params: { x: 1 } }, { id: `c${turns}b`, name: "inttool", params: { x: 2 } }]
    return { text: `reply ${turns}`, calls }
  }))
  const tool = Fn.implement(Tool)(({ x }: any) => Effect.as(Effect.andThen(Effect.sync(() => { toolCalls++ }), Effect.sleep(c.delay)), x + 1))
  const ctx = yield* Layer.buildWithScope(ShemProvider.host(Harness.native({ tools: [Tool] } as never) as never).pipe(Layer.provide(Layer.merge(model, tool)), Layer.provideMerge(ShemProvider.memory), Layer.provide(quietLogs)) as unknown as Layer.Layer<never>, scope)
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.provide(e, ctx) as Effect.Effect<X, unknown>
  const h = (yield* inCtx(Actor.create(Harness.Harness)({ instructions: "Be brief.", workspace: null }) as never)) as any
  if (c.history === "holding an exchange") yield* inCtx(Ch.runDrain(h.prompt({ text: "first" })))
  const before = (yield* inCtx(h.history())) as ReadonlyArray<Model.Entry>
  const steps = c.tool === "no tool call" ? 1 : 3
  const fiber = yield* Effect.forkChild(inCtx(Ch.runDrain(h.prompt({ text: "second" }))), { startImmediately: false } as never)
  const startTurns = turns
  const { acked, exit } = yield* interruptAt(fiber, c.point, steps, () => (turns - startTurns) + (toolCalls > 0 ? 1 : 0))
  if (!acked) return fail("(a) the interruption was not acknowledged in 10 s")
  const completed = exit !== undefined && Exit.isSuccess(exit)
  const settled = (yield* settle(() => inCtx(h.history()))) as ReadonlyArray<Model.Entry>
  const turnsSettled = turns
  yield* Effect.sleep("200 millis")
  if (turns !== turnsSettled) return fail(`(c) the model was called after the interrupted prompt settled (${turnsSettled} then ${turns} turns)`)
  const added = settled.slice(before.length)
  if (!sameJson(settled.slice(0, before.length), before)) return fail(`(b) the history before the prompt changed: ${show(before)} then ${show(settled)}`)
  // an interrupted prompt adds nothing; a completed one adds its whole exchange (the user's text, then the model's last reply without calls)
  if (completed) {
    const last = added[added.length - 1]
    if (added[0]?.role !== "user" || last?.role !== "assistant" || last.calls.length > 0) return fail(`(b) a completed prompt added ${show(added)}`)
  } else if (added.length > 0) {
    const last = added[added.length - 1]
    const whole = added[0]?.role === "user" && last?.role === "assistant" && last.calls.length === 0
    if (!whole) return fail(`(b) an interrupted prompt added part of an exchange: ${show(added)}`)
  }
  // every tool call in the history has its result
  const calls = settled.flatMap((e) => e.role === "assistant" ? e.calls.map((x) => x.id) : [])
  const results = new Set(settled.flatMap((e) => e.role === "tool" ? [e.id] : []))
  const orphan = calls.filter((id) => !results.has(id))
  if (orphan.length > 0) return fail(`(b) tool calls without results in the history: ${show(orphan)}`)
  // (d) a later prompt completes
  const next = yield* Effect.exit(Effect.timeout(inCtx(Ch.runDrain(h.prompt({ text: "third" }))), "8 seconds"))
  if (Exit.isFailure(next)) return fail(`(d) a later prompt did not complete: ${String(next.cause).split("\n")[0]}`)
  return undefined
}).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`the case itself failed: ${String(cause).split("\n").slice(0, 4).join(" / ")}`)))))
const showHarness = (c: HarnessCase) => `Harness.native: a prompt (${c.tool}, history ${c.history}, model and tool ${c.delay} ms) interrupted ${c.point}`

// ================================================================ budgets

const budgetDims = [
  dimension("operation", ["Model.Turn under Model.withBudget", "Budget.spend"] as const),
  dimension("point", POINTS),
  dimension("left", ["enough", "exactly one turn", "none"] as const)
]
interface BudgetCase { readonly op: string; readonly point: Point; readonly left: string; readonly delay: number }
const checkBudget = (c: BudgetCase): Effect.Effect<Failure | undefined> => Effect.scoped(Effect.gen(function* () {
  const scope = yield* Effect.scope
  const limit = c.left === "enough" ? 10 : c.left === "exactly one turn" ? 2 : 1
  let started = 0
  const model = Model.scripted(() => Effect.andThen(Effect.sync(() => { started++ }), Effect.as(Effect.sleep(c.delay), { text: "ok" })))
  const ctx = yield* Layer.buildWithScope(Layer.merge(model.pipe(Model.withBudget({ resource: "turns", perTurn: 2 }), Layer.provideMerge(Budget.memory({ turns: limit }))), quietLogs) as unknown as Layer.Layer<never>, scope)
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.provide(e, ctx) as Effect.Effect<X, unknown>
  const budget = (yield* inCtx(Effect.service(Budget.Budget) as never)) as Budget.BudgetService
  const turn = Fn.client(Model.Turn) as unknown as (a: unknown) => Ch.Channel<string, unknown, unknown>
  const body = c.op === "Budget.spend" ? budget.spend("turns", 2) : inCtx(Ch.runDrain(turn({ system: "", messages: [], tools: [] }) as never))
  const fiber = yield* Effect.forkChild(body as Effect.Effect<unknown, unknown>, { startImmediately: false } as never)
  const { acked, exit } = yield* interruptAt(fiber, c.point, 1, () => started)
  if (!acked) return fail("(a) the interruption was not acknowledged in 10 s")
  const left = Option.getOrElse(yield* budget.remaining("turns"), () => NaN)
  const completed = exit !== undefined && Exit.isSuccess(exit)
  // spent once or not at all; spent if it completed; never below zero
  if (left !== limit && left !== limit - 2) return fail(`(b) ${limit - left} spent of ${limit}, not 0 or 2`)
  if (completed && left !== limit - 2) return fail(`(b) it completed but spent ${limit - left}`)
  if (left < 0) return fail(`(b) the budget went below zero: ${left}`)
  if (c.point === "before start" && left !== limit) return fail(`(b) interrupted before it started, yet spent ${limit - left}`)
  // (c) the model is not called after the interruption
  const s = started
  yield* Effect.sleep(Math.max(50, c.delay * 2))
  if (started !== s) return fail(`(c) the model was called after the interruption was acknowledged`)
  return undefined
}).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`the case itself failed: ${String(cause).split("\n").slice(0, 4).join(" / ")}`)))))

// ================================================================ the suite

const started = Date.now()
finish(Effect.gen(function* () {
  if (!only || only === "workspace") {
    const cov = new Coverage("interrupts / workspaces", wsDims)
    // (Workspace.files has no Sandbox functions: its rows through them are its actor rows, seen and not run twice)
    const rows = combinations(wsDims, 500, r).filter((row) => { const twice = row["adapter"] === "Workspace.files" && row["through"] === "Sandbox function"; if (twice) cov.saw(row); return !twice })
    yield* shapePass("interrupts / workspaces: every operation on every adapter, interrupted at every point: atomic, nothing running after, the lock released", cov, rows, wsCaseOf,
      (c) => Effect.tap(checkWs(c), (f) => Effect.sync(() => debug(`${showWs(c)}: ${f ? f.reason : "holds"}`))), showWs)
    cov.report()
  }
  if (!only || only === "providers" || only === "http") {
    const cov = new Coverage("interrupts / providers and Http", provDims)
    const rows = combinations(provDims, 400, r)
    yield* shapePass("interrupts / providers and Http: calls, triggers, streams and forgets interrupted at every point: applied once or not at all, nothing after, nothing left open", cov, rows,
      (row): ProvCase => ({ provider: row["provider"]!, op: row["operation"]!, point: row["point"] as Point, n: 2 + Math.floor(r() * 6) }),
      (c) => Effect.tap(checkProv(c), (f) => Effect.sync(() => debug(`${showProv(c)}: ${f ? f.reason : "holds"}`))), showProv)
    cov.report()
  }
  if (!only || only === "harness") {
    const cov = new Coverage("interrupts / harness", harnessDims)
    const rows = combinations(harnessDims, 400, r)
    yield* shapePass("interrupts / harness: a prompt interrupted by its caller at every point adds nothing or its whole exchange, and the harness goes on", cov, rows,
      (row): HarnessCase => ({ point: row["point"] as Point, history: row["history"]!, tool: row["tool"]!, delay: pick(r, [0, 3, 15]) }),
      (c) => Effect.tap(checkHarness(c), (f) => Effect.sync(() => debug(`${showHarness(c)}: ${f ? f.reason : "holds"}`))), showHarness)
    cov.report()
  }
  if (!only || only === "budget") {
    const cov = new Coverage("interrupts / budgets", budgetDims)
    const rows = combinations(budgetDims, 400, r)
    yield* shapePass("interrupts / budgets: a turn or a spend interrupted at every point spends once or not at all", cov, rows,
      (row): BudgetCase => ({ op: row["operation"]!, point: row["point"] as Point, left: row["left"]!, delay: pick(r, [0, 5, 20]) }), checkBudget)
    cov.report()
  }
  rmSync(root, { recursive: true, force: true })
  console.log(`# ran in ${Date.now() - started} ms`)
}) as Effect.Effect<void>)
void IdempotencyKey
