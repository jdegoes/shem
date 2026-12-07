/**
 * Property suite: a store that refuses a write, on Effect Cluster (Effect's in-process cluster, as TestRunner
 * assembles it), the Cluster half of code/shem/test/properties/limits.ts's stores (pass 108). Shem's store (a
 * memory store, and SQLite) is wrapped to refuse writes as a full store does (SQLITE_FULL: the write throws), once,
 * or until the restart; the cluster's own message storage is left alone. Checks, after pass 107's invariant:
 *
 * - (a) refused: a caller that heard success was told of a turn the store holds (a new provider over the same store
 *   reads it), never of one it does not;
 * - (b) one state: once the store has room again, the running provider shows what the store holds;
 * - (c) recovery: the next operation succeeds, and survives a restart; a delivery no caller waits on (a timer's, a
 *   forgotten request's) is retried and applied once there is room.
 *
 * Dimensions (decision 289: every shape, every pair): the store; the write refused (an actor's first snapshot, a
 * later turn's snapshot, a creation's record, a timer's turn, a fired timer's mark, a forgotten request's turn, a
 * submitted invocation's callee record); and how (refused once, refused until the restart). The shapes helpers are
 * Shem's own shapes helpers (`shem/test-properties/shapes`, pass 109). `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_DEBUG`.
 */
import { Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { inspect } from "node:util"
import { Actor, Child, Invocation, ShemProvider, Timer } from "shem"
import type { Dimension, Row } from "shem/test-properties/shapes"
import { combinations, Coverage as CoreCoverage, dimension, pick, rng, seedOf } from "shem/test-properties/shapes"
import * as ShemCluster from "../src/shem-cluster.js"

let unknownFailures = 0
const show = (v: unknown): string => inspect(v, { depth: 12, breakLength: 160, maxArrayLength: 20, maxStringLength: 200 })
const seed = process.env.SHEM_PROPERTY_SEED ?? "shem"

// ---------------------------------------------------------------- the shapes helpers: Shem's own (one copy, pass 109)

/** `Coverage` failing this file through its own counter. */
class Coverage extends CoreCoverage {
  constructor(suite: string, dims: ReadonlyArray<Dimension>) { super(suite, dims, () => { unknownFailures++ }) }
}

// ---------------------------------------------------------------- the actors

const Made = Actor.define("cllmade", { make: { tag: Schema.String }, methods: { tag: { result: Schema.String } } })
const made = Actor.implement(Made)({ state: Schema.String, init: ({ tag }) => tag, methods: { tag: ({ state, succeed }) => [succeed(state)] } })
const Recv = Actor.define("cllrecv", {
  make: { r: Schema.String },
  methods: { add: { argument: { s: Schema.String }, result: Schema.Number }, later: { argument: { s: Schema.String }, result: Schema.Number }, log: { result: Schema.Array(Schema.String) } }
})
const recv = (Actor.implement(Recv) as any)({
  state: Schema.Array(Schema.String), init: () => [],
  methods: {
    add: ({ state, argument, succeed }: any) => ({ state: [...state, argument.s], do: [succeed(state.length + 1)] }),
    later: Child.invocation(Recv.methods.later, {
      state: Schema.String, init: ({ s }: { s: string }) => s,
      children: { z: Child.one(Timer.Sleep) },
      on: { start: ({ call }: any) => [call("z", { millis: 120 })], done: { z: ({ state, succeed }: any) => [succeed(state.length)] } }
    } as never) as never,
    log: ({ state, succeed }: any) => [succeed(state)]
  },
  // (a `later` that ends adds its argument: the timer's turn is the one that changes the state)
  on: { served: { later: ({ state, input }: any) => input.ok ? { state: [...state, `later:${input.result}`] } : undefined } }
} as never)
const Fwd = Actor.define("cllfwd", { make: { r: Schema.String }, methods: { go: { argument: { s: Schema.String } } } })
const fwd = Actor.implement(Fwd)({ methods: { go: ({ self, argument, client }) => [client(Actor.upsert(Recv)({ r: JSON.parse(self.key.slice("upsert:".length)).r as string })).add({ s: argument.s }).forget()] } })

// ---------------------------------------------------------------- the store that refuses

type Svc = ShemProvider.Store["Service"]
interface Refusing { test?: (key: string) => boolean; once: boolean; hits: number }
const refusingStore = (inner: Svc, refusing: Refusing): Svc => {
  const guard = (key: string) => {
    if (refusing.test?.(key)) { refusing.hits++; if (refusing.once) refusing.test = undefined; throw Object.assign(new Error(`the store is full (writing ${key})`), { code: "SQLITE_FULL" }) }
  }
  return {
    ...inner,
    save: (id: string, s: string) => { guard(id); inner.save(id, s) },
    ...(inner.remove ? { remove: (id: string) => { guard(id); inner.remove!(id) } } : {}),
    ...(inner.saveClients ? { saveClients: (j: string) => { guard("~clients"); inner.saveClients!(j) } } : {})
  } as Svc
}

// ---------------------------------------------------------------- the cases

const REFUSED = ["an actor's first snapshot", "a later turn's snapshot", "a creation's record", "a timer's turn", "a fired timer's mark", "a forgotten request's turn", "a submitted invocation's callee record"] as const
const dims = [dimension("store", ["memory", "SQLite"] as const), dimension("refused write", REFUSED), dimension("how", ["refused once", "refused until the restart"] as const)]
interface Case { readonly store: string; readonly refused: string; readonly how: string; readonly text: string }
const showCase = (c: Case) => `${c.store}: ${c.refused} ${c.how} (${c.text.length} characters)`
let runCount = 0
const quiet = <X, E>(body: Effect.Effect<X, E>): Effect.Effect<X, E> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  const keep = () => {}
  console.log = keep; console.error = keep; console.warn = keep; console.info = keep
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})

const runCase = (c: Case): Effect.Effect<string | undefined> => quiet(Effect.gen(function* (): Generator<any, string | undefined, any> {
  const rid = `l${++runCount}-${Date.now()}`
  const dir = c.store === "SQLite" ? mkdtempSync(join(tmpdir(), "shem-cluster-limits-")) : undefined
  const storeScope = yield* Scope.make()
  const inner = Context.get(yield* Layer.buildWithScope((dir ? ShemProvider.sqliteStore(join(dir, "shem.db")) : ShemProvider.memoryStore) as unknown as Layer.Layer<ShemProvider.Store>, storeScope), ShemProvider.Store) as Svc
  const refusing: Refusing = { once: c.how === "refused once", hits: 0 }
  const store = Layer.succeed(ShemProvider.Store, refusingStore(inner, refusing))
  const storage = yield* Layer.buildWithScope(Layer.mergeAll(MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer())) as unknown as Layer.Layer<never>, storeScope)
  let scope = yield* Scope.make()
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer()))
  const build = () => Layer.buildWithScope((ShemProvider.host as any)(recv, fwd, made).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner), Layer.provide(Layer.succeedContext(storage)), Layer.provide(store), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
  let ctx = yield* build()
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const restart = Effect.gen(function* () { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() })
  const quick = <X>(e: Effect.Effect<X, unknown>, limit = "3 seconds") => Effect.exit(Effect.timeout(e, limit as never))
  const recvKey = (k: string) => k.startsWith("cllrecv/") && k.includes(rid)
  const log = () => Effect.map(quick(Effect.flatMap(inCtx(Actor.client(Recv)({ r: rid }) as never), (m: any) => inCtx(m.log()))), (x) => Exit.isSuccess(x) ? JSON.stringify(x.value) : "unreadable")
  const body = Effect.gen(function* (): Generator<any, string | undefined, any> {
    // (an actor that exists already, unless its first snapshot is the write refused)
    if (c.refused !== "an actor's first snapshot") yield* quick(Effect.flatMap(inCtx(Actor.client(Recv)({ r: rid }) as never), (m: any) => inCtx(m.add({ s: "kept" }))))
    switch (c.refused) {
      case "an actor's first snapshot": case "a later turn's snapshot": case "a forgotten request's turn": refusing.test = recvKey; break
      case "a creation's record": refusing.test = (k) => k.startsWith("~created/cllmade/"); break
      case "a timer's turn": break
      case "a fired timer's mark": refusing.test = (k) => k.startsWith("~fired/cllrecv/"); break
      case "a submitted invocation's callee record": refusing.test = (k) => k.startsWith("~callee/"); break
    }
    let createdId: unknown
    const op: Effect.Effect<unknown, unknown> =
      c.refused === "a creation's record" ? Effect.map(inCtx(Actor.create(Made)({ tag: c.text }) as never), (id) => { createdId = id; return id })
      : c.refused === "a forgotten request's turn" ? Effect.flatMap(inCtx(Actor.client(Fwd)({ r: rid }) as never), (f: any) => inCtx(f.go({ s: c.text })))
      : c.refused === "a timer's turn" || c.refused === "a fired timer's mark" ? Effect.flatMap(inCtx(Actor.client(Recv)({ r: rid }) as never), (m: any) => {
          // (the refusal armed while the timer runs: the turn it ends is the one refused)
          if (c.refused === "a timer's turn") setTimeout(() => { refusing.test = recvKey }, 60)
          return inCtx(m.later({ s: c.text }))
        })
      : c.refused === "a submitted invocation's callee record" ? Effect.flatMap(inCtx(Actor.client(Recv)({ r: rid }) as never), (m: any) => Effect.flatMap(inCtx(m.add.submit({ s: c.text })), (rc) => Effect.flatMap(inCtx(Invocation.attach(Recv)(rc as never) as never), (call: any) => inCtx(call))))
      : Effect.flatMap(inCtx(Actor.client(Recv)({ r: rid }) as never), (m: any) => inCtx(m.add({ s: c.text })))
    const heard = yield* quick(op, "2 seconds")
    const answered = Exit.isSuccess(heard)
    yield* Effect.sleep(300)
    const hit = refusing.hits > 0
    refusing.test = undefined
    const marker = c.refused === "a timer's turn" || c.refused === "a fired timer's mark" ? `later:${c.text.length}` : c.text
    const holds = (s: string) => c.refused === "a creation's record" ? s.startsWith("created") : s.includes(JSON.stringify(marker))
    const tagOf = () => createdId === undefined ? Effect.succeed("not created") : Effect.map(quick(Effect.flatMap(inCtx(Actor.client(Made)(createdId as never) as never), (x: any) => inCtx(x.tag()))), (x) => Exit.isSuccess(x) ? `created ${String(x.value)}` : "not created")
    const shown = c.refused === "a creation's record" ? yield* tagOf() : yield* log()
    yield* restart
    yield* Effect.sleep(300)
    const restored = c.refused === "a creation's record" ? yield* tagOf() : yield* log()
    // (c) the next operation works, and survives one more restart
    const next = yield* quick(Effect.flatMap(inCtx(Actor.client(Recv)({ r: rid }) as never), (m: any) => inCtx(m.add({ s: "next" }))))
    yield* restart
    const last = yield* log()
    if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${showCase(c)}: answered ${answered} ${answered ? "" : String((heard as Exit.Failure<unknown, unknown>).cause).slice(0, 80)}, hit ${refusing.hits}, shown ${shown.slice(0, 120)}, restored ${restored.slice(0, 120)}, last ${last.slice(0, 120)}`)
    if (!hit && c.refused !== "a fired timer's mark" && c.refused !== "a submitted invocation's callee record") return "the refusal was never hit (the case does not write what it names)"
    if (answered && !holds(restored)) return `(a) the caller heard success, but the store does not hold the change: restored ${restored.slice(0, 200)}`
    // (a delivery no caller waits on, a timer's or a forgotten request's, is retried, not dropped: once there is room, it
    // is applied)
    if ((c.refused === "a timer's turn" || c.refused === "a fired timer's mark" || c.refused === "a forgotten request's turn") && !holds(last)) return `(c) the refused ${c.refused.slice(2)} was never applied once the store had room: ${last.slice(0, 200)}`
    if (holds(shown) !== holds(restored)) return `(b) the running provider showed ${shown.slice(0, 200)}, the store holds ${restored.slice(0, 200)}`
    if (!Exit.isSuccess(next) || !last.includes("\"next\"")) return `(c) once the store had room, the next operation ${Exit.isSuccess(next) ? "did not survive a restart" : `failed: ${String(next.cause).slice(0, 160)}`} (${last.slice(0, 200)})`
    if (c.refused !== "a creation's record" && c.refused !== "an actor's first snapshot" && !last.includes("\"kept\"")) return `(c) the state before the refusal was lost: ${last.slice(0, 200)}`
    return undefined
  })
  return yield* Effect.ensuring(body, Effect.suspend(() => Effect.andThen(Effect.andThen(Scope.close(scope, Exit.void), Scope.close(storeScope, Exit.void)), Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) }))))
}) as Effect.Effect<string | undefined, never, never>) as Effect.Effect<string | undefined>

Effect.runPromise(Effect.gen(function* () {
  const r = rng(seedOf(`${seed}:cluster-limits`))
  const cov = new Coverage("Cluster limits", dims)
  const rows = combinations(dims, 400, r)
  const failures: Array<string> = []
  for (const row of rows) {
    cov.saw(row)
    const c: Case = { store: row["store"]!, refused: row["refused write"]!, how: row["how"]!, text: pick(r, ["x", "é".repeat(50), "t".repeat(3000)]) }
    const f = yield* runCase(c)
    if (f !== undefined) failures.push(`${showCase(c)}\n    why: ${f}`)
  }
  const name = "Cluster limits: a write Shem's store refuses is never told to a caller as a success, leaves one state, and the provider recovers"
  if (failures.length === 0) console.log(`ok - ${name} (every declared shape: ${rows.length} cases)`)
  else { unknownFailures++; console.log(`not ok - ${name}\n  ${failures.length} of ${rows.length} cases fail; the first 3:\n  ${failures.slice(0, 3).join("\n  ")}`) }
  cov.report()
})).then(() => process.exit(unknownFailures > 0 ? 1 : 0), (e) => { console.error(e); process.exit(1) })
