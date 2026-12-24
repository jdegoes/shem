/**
 * Property suite: receipt retention (ticket 32). A submitted invocation's record is kept while the invocation runs and
 * for the system's retention (`ShemProvider.ReceiptRetention`) after its end, then deleted from memory and from the
 * store; an attach before the deadline is the invocation's call, one after the deletion fails with
 * `Invocation.ReceiptNotFound` (before any element), and the store keeps nothing of the record.
 *
 * Dimensions (decision 289; every valid combination, and in fast mode a set of rows covering every shape): where
 * (memory; memory-durable over a store that lists its ids; memory-durable over one that can neither list nor remove,
 * kept by slot; SQLite; Http.provider over Http.handler on memory), the method (one value at once, one value after a
 * timer longer than the retention, a stream of three elements), when it is attached (before the deadline, at the
 * deadline, in progress at the deadline (begun before it, ended, and read slowly, a stream's elements R/2 apart, an
 * Effect's result joined past it), after the deletion, three times before the deadline then once after the deletion),
 * and a restart (none; before the deadline;
 * after the deadline, the provider down while it passes: the provider started after it deletes the record). A restart
 * needs a store, so memory and Http take none.
 *
 * The oracle: each attach before the deadline hears the method's elements and its value, whole, however long it is
 * read past the deadline (the record deleted meanwhile); one at the deadline hears that or ReceiptNotFound (a record
 * goes at or after its deadline), nothing else; each after the deletion fails with ReceiptNotFound naming the
 * receipt's actor, method and handle; once quiet, the store holds no record entry (a free slot, saved empty, is none)
 * and the system no record.
 *
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_SCRATCH`, `SHEM_PROPERTY_FAST=1`.
 */
import { Context, Duration, Effect, Exit, Fiber, Layer, Logger, Option, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Call, Http, Invocation, Method, ShemProvider, Timer } from "../../src/shem/index.js"
import { SYSTEM } from "../../src/shem/internal/launch.js"
import type { StoreService } from "../../src/shem/internal/launch.js"
import type { Failure } from "./common.js"
import { fail, finish, markFailed } from "./common.js"
import { Coverage, dimension, fastMode, product, shapePass } from "./shapes.js"
import type { Row } from "./shapes.js"
import { tempDir } from "../temp.js"

const WHERE = ["memory", "memory-durable, lists its ids", "memory-durable, kept by slot", "SQLite", "Http"] as const
const METHODS = ["one value", "a value after a timer past the retention", "a stream"] as const
const WHEN = ["before the deadline", "at the deadline", "in progress at the deadline", "after the deletion", "three times before, then after the deletion"] as const
const RESTART = ["none", "before the deadline", "after the deadline"] as const
const durable = (w: string) => w !== "memory" && w !== "Http"

/** The retention here (ms): long enough for the attaches before it on a loaded machine, short enough to wait out. */
const R = 500
/** The attaches meant to be before the deadline that started after it (a machine too loaded to be on time). */
const late: Array<string> = []
let attempts = 0

const P = Actor.define("prretain", {
  methods: {
    one: { result: Schema.Number },
    later: { result: Schema.Number },
    three: { emits: Schema.Number, result: Schema.String }
  }
})
const p = Actor.implement(P)({
  methods: {
    one: Method.implement(P.methods.one)({ on: { start: ({ succeed }) => [succeed(7)] } }),
    later: Method.implement(P.methods.later)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ request }) => [request.t({ millis: 2 * R })], response: { t: ({ succeed }) => [succeed(8)] } }
    }),
    three: Method.implement(P.methods.three)({ on: { start: ({ emit, succeed }) => [emit(1), emit(2), emit(3), succeed("done")] } })
  }
})
const expected = { "one value": { elements: [], value: 7 }, "a value after a timer past the retention": { elements: [], value: 8 }, "a stream": { elements: [1, 2, 3], value: "done" } } as const

interface Case { readonly where: string; readonly method: string; readonly when: string; readonly restart: string }
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()

type Heard = { readonly elements: ReadonlyArray<unknown>; readonly value: unknown }
const runCase = (cs: Case): Effect.Effect<Failure | undefined> => Effect.suspend(() => {
  const dir = cs.where === "SQLite" ? tempDir(join(scratch, "shem-retention-")) : undefined
  return Effect.scoped(Effect.gen(function* (): Generator<any, Failure | undefined, any> {
    const m = new Map<string, string>()
    const store: StoreService | undefined = cs.where === "SQLite"
      ? Context.get(yield* Layer.build(ShemProvider.sqliteStore(join(dir!, "shem.db"))), ShemProvider.Store)
      : cs.where === "memory-durable, lists its ids" ? { save: (k, v) => Effect.sync(() => { m.set(k, v) }), load: (k) => m.get(k), ids: () => [...m.keys()], remove: (k) => Effect.sync(() => { m.delete(k) }) }
      : cs.where === "memory-durable, kept by slot" ? { save: (k, v) => Effect.sync(() => { m.set(k, v) }), load: (k) => m.get(k) }
      : undefined
    const platform = store ? ShemProvider.persistent.pipe(Layer.provide(Layer.succeed(ShemProvider.Store, store))) : ShemProvider.memory
    const server = () => ShemProvider.host(p).pipe(Layer.provideMerge(platform), Layer.provide(Layer.succeed(ShemProvider.ReceiptRetention, Duration.millis(R))), Layer.provide(Logger.layer([])))
    /** A provider up (its scope, its context to run in, its in-process system). */
    const up = Effect.gen(function* () {
      const scope = yield* Scope.make()
      const sctx = yield* Layer.buildWithScope(server(), scope)
      const sys = (Context.get(sctx as Context.Context<any>, ShemProvider.ShemProvider as any) as unknown as Record<symbol, { readonly clients: Map<string, unknown> }>)[SYSTEM]!
      if (cs.where !== "Http") return { scope, ctx: sctx as Context.Context<any>, sys }
      const handle = yield* Effect.provide(Http.handler(P), sctx)
      const ctx = yield* Layer.buildWithScope(ShemProvider.remote({ actors: [P] }).pipe(Layer.provideMerge(Http.provider("http://retention.test", { fetch: (i, init) => handle(new Request(i as string, init)) }))), scope)
      return { scope, ctx: ctx as Context.Context<any>, sys }
    })
    let at = yield* up
    const restart = Effect.gen(function* () { yield* Scope.close(at.scope, Exit.void); at = yield* up })
    const c = Actor.client(P)()
    const submit = cs.method === "one value" ? c.one.submit() : cs.method === "a stream" ? c.three.submit() : c.later.submit()
    const receipt = yield* Effect.provide(submit as Effect.Effect<{ readonly actor: Actor.Id<string>; readonly method: string; readonly handle: string }, never, any>, at.ctx)
    const hear = Effect.suspend(() => Effect.provide(Effect.flatMap(Invocation.attach(P)(receipt as never) as Effect.Effect<unknown, never, any>,
      (call): Effect.Effect<Heard, unknown> => Effect.isEffect(call) ? Effect.map(call as Effect.Effect<unknown, unknown>, (value) => ({ elements: [], value }))
        : Effect.map(Ch.runCollect(call as never) as Effect.Effect<ReadonlyArray<unknown>, unknown>, (elements) => ({ elements, value: undefined }))), at.ctx)) as Effect.Effect<Heard, unknown>
    const want = expected[cs.method as keyof typeof expected]
    /** The attach, read slowly: a stream's elements `gap` ms apart; an Effect's result joined once `join` has passed. */
    const hearSlow = (gap: number, join: () => number) => Effect.suspend(() => Effect.provide(Effect.flatMap(Invocation.attach(P)(receipt as never) as Effect.Effect<unknown, never, any>,
      (call): Effect.Effect<Heard, unknown> => Effect.isEffect(call)
        ? Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(call as Effect.Effect<unknown, unknown>)
          yield* Effect.sleep(Duration.millis(Math.max(0, join() - Date.now())))
          return { elements: [], value: yield* Fiber.join(fiber) }
        })
        : Effect.gen(function* () {
          const elements: Array<unknown> = []
          yield* (Ch.runForEach(call as never, (e: unknown) => Effect.andThen(Effect.sleep(Duration.millis(gap)), Effect.sync(() => { elements.push(e) }))) as Effect.Effect<void, unknown>)
          return { elements, value: undefined }
        })), at.ctx)) as Effect.Effect<Heard, unknown>
    /** The record as the provider holds it: in memory, or (an ended one, on SQLite) in the store alone. */
    const recordOf = (): { readonly until?: number } | undefined => {
      const held = at.sys.clients.get(receipt.handle) as { readonly until?: number } | undefined
      if (held !== undefined || store?.receipts === undefined) return held
      const json = store.receipts.load(receipt.handle)
      return json === undefined ? undefined : JSON.parse(json) as { readonly until?: number }
    }
    /** The record's deadline, once its end has stamped it; `"gone"` if it was deleted first (a machine so loaded
     *  that the case came to look past it), `"none"` if it never ended. */
    const deadline = Effect.gen(function* () {
      const end = Date.now() + 4 * R + 10_000
      for (;;) {
        const record = recordOf()
        if (record === undefined) return "gone" as const
        if (record.until !== undefined) return record.until
        if (Date.now() > end) return "none" as const
        yield* Effect.sleep("5 millis")
      }
    })
    /** A case that came to its attach past the deadline: counted late, and the record must still be gone. */
    const cameLate = Effect.gen(function* () {
      attempts++
      late.push(`${cs.where} / ${cs.method} / ${cs.when} / restart ${cs.restart}`)
      return yield* after
    })
    const before = (what: string, slow = false) => Effect.gen(function* () {
      // (before the deadline the record stamps, read as the attach starts: on a machine so loaded that the deadline
      // has already passed, the attach is not before it, and ReceiptNotFound is then the guarantee kept; counted, and
      // the suite fails if that leaves a shape never run before its deadline)
      const record = recordOf()
      const inTime = record !== undefined && (record.until === undefined || Date.now() < record.until)
      attempts++
      const until = record?.until ?? Infinity
      const exit = yield* Effect.exit(Effect.timeout(slow ? hearSlow(R / 2, () => until + 50) : hear, `${4 * R + 3000} millis`))
      if (slow && inTime && Date.now() < until) return fail(`an attach in progress at the deadline ended before it (the deadline ${until - Date.now()} ms on)`)
      if (!inTime) {
        late.push(`${cs.where} / ${cs.method} / ${cs.when} / restart ${cs.restart}`)
        const e = Exit.isFailure(exit) ? Option.getOrUndefined(Exit.findErrorOption(exit)) : undefined
        return Exit.isSuccess(exit) || e instanceof Invocation.ReceiptNotFound ? undefined : fail(`an attach past its deadline ended ${String(exit.cause).split("\n")[0]}`)
      }
      if (Exit.isFailure(exit)) return fail(`an attach ${what} failed: ${String(exit.cause).split("\n")[0]}`)
      if (JSON.stringify(exit.value.elements) !== JSON.stringify(want.elements) || (cs.method !== "a stream" && exit.value.value !== want.value)) return fail(`an attach ${what} heard ${JSON.stringify(exit.value)}, not ${JSON.stringify(want)}`)
      return undefined
    })
    /** What the store keeps of records (a free slot is none). */
    const kept = () => store === undefined ? [] : [...(store.ids?.() ?? [...m.keys()]).filter((k) => k.startsWith("~receipt") && (store.load(k) ?? "") !== ""), ...(store.receipts?.load(receipt.handle) !== undefined ? [`shem_receipts ${receipt.handle}`] : [])]
    const deleted = () => !at.sys.clients.has(receipt.handle) && kept().length === 0
    const waitDeleted = Effect.gen(function* () {
      const end = Date.now() + 3 * R + 10_000
      while (!deleted()) { if (Date.now() > end) return false; yield* Effect.sleep("10 millis") }
      return true
    })
    const after = Effect.gen(function* () {
      if (!(yield* waitDeleted)) return fail(`the record was not deleted (the system holds it: ${at.sys.clients.has(receipt.handle)}; the store keeps ${kept().join(", ")})`)
      const exit = yield* Effect.exit(Effect.timeout(hear, "3 seconds"))
      const e = Exit.isFailure(exit) ? Option.getOrUndefined(Exit.findErrorOption(exit)) : undefined
      if (!(e instanceof Invocation.ReceiptNotFound)) return fail(`an attach after the deletion ended ${Exit.isSuccess(exit) ? JSON.stringify(exit.value) : String(exit.cause).split("\n")[0]}, not ReceiptNotFound`)
      if (e.actor.actor !== "prretain" || e.method !== receipt.method || e.handle !== receipt.handle) return fail(`ReceiptNotFound names ${JSON.stringify([e.actor, e.method, e.handle])}, not the receipt's`)
      return undefined
    })
    if (cs.restart === "before the deadline") yield* restart
    if (cs.restart === "after the deadline") {
      yield* Scope.close(at.scope, Exit.void)
      // (the provider down while the deadline passes: the one started after it deletes the record at once)
      yield* Effect.sleep(Duration.millis((cs.method === "a value after a timer past the retention" ? 2 * R : 0) + R + 100))
      at = yield* up
    }
    const goneAlready = cs.restart === "after the deadline" && cs.method !== "a value after a timer past the retention"
    if (goneAlready) { const f = yield* after; if (f) return f }
    else if (cs.when === "at the deadline") {
      // (at its deadline: the whole answer, or ReceiptNotFound, nothing else)
      const until = yield* deadline
      if (until === "none") return fail("the invocation never ended")
      if (until === "gone") { const f = yield* cameLate; if (f) return f }
      else {
      yield* Effect.sleep(Duration.millis(Math.max(0, until - Date.now())))
      const exit = yield* Effect.exit(Effect.timeout(hear, `${4 * R + 3000} millis`))
      const e = Exit.isFailure(exit) ? Option.getOrUndefined(Exit.findErrorOption(exit)) : undefined
      if (Exit.isFailure(exit) && !(e instanceof Invocation.ReceiptNotFound)) return fail(`an attach at the deadline ended ${String(exit.cause).split("\n")[0]}`)
      if (Exit.isSuccess(exit) && (JSON.stringify(exit.value.elements) !== JSON.stringify(want.elements) || (cs.method !== "a stream" && exit.value.value !== want.value))) return fail(`an attach at the deadline heard ${JSON.stringify(exit.value)}`)
      }
    } else if (cs.when === "in progress at the deadline") {
      // (begun once it has ended, before its deadline, and read past it)
      const until = yield* deadline
      if (until === "none") return fail("the invocation never ended")
      const f = until === "gone" ? yield* cameLate : yield* before("in progress at the deadline", true); if (f) return f
    } else {
      if (cs.when !== "after the deletion") {
        for (let i = 0; i < (cs.when === "before the deadline" ? 1 : 3); i++) { const f = yield* before(`before the deadline (${i + 1})`); if (f) return f }
      }
      if (cs.when !== "before the deadline") { const f = yield* after; if (f) return f }
    }
    // once quiet: nothing of the record left
    if (!(yield* waitDeleted)) return fail(`once quiet, the record is still kept (the store: ${kept().join(", ")})`)
    yield* Scope.close(at.scope, Exit.void)
    return undefined
  })).pipe(Effect.catchCause((cause) => Effect.succeed(fail(`the case failed: ${String(cause).split("\n")[0]}`))), Effect.ensuring(Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) }))) as Effect.Effect<Failure | undefined>
})

/** Rows from `all` until every shape of every dimension is in one (fast mode: each shape once at least). */
const covering = (all: ReadonlyArray<Row>, dims: ReadonlyArray<{ readonly name: string; readonly shapes: ReadonlyArray<string> }>): Array<Row> => {
  const missing = new Set(dims.flatMap((d) => d.shapes.map((s) => `${d.name}=${s}`)))
  const out: Array<Row> = []
  while (missing.size > 0) {
    const best = all.reduce((b, r) => { const n = dims.filter((d) => missing.has(`${d.name}=${r[d.name]}`)).length; return n > b.n ? { r, n } : b }, { r: all[0]!, n: -1 })
    if (best.n <= 0) break
    out.push(best.r)
    for (const d of dims) missing.delete(`${d.name}=${best.r[d.name]}`)
  }
  return out
}

finish(Effect.gen(function* () {
  const dims = [dimension("where", WHERE), dimension("method", METHODS), dimension("attached", WHEN), dimension("restart", RESTART)]
  const cov = new Coverage("retention", dims)
  const valid = product(dims).filter((row) => durable(row["where"]!) || row["restart"] === "none")
  const rows = fastMode() ? covering(valid, dims) : valid
  yield* shapePass("retention: a receipt attaches before its record's deadline and fails with ReceiptNotFound once it is deleted, and the store keeps nothing of it, on memory, SQLite, a store kept by slot and Http", cov, rows,
    (row): Case => ({ where: row["where"]!, method: row["method"]!, when: row["attached"]!, restart: row["restart"]! }),
    runCase, (x) => `${x.where} / ${x.method} / ${x.when} / restart ${x.restart}`)
  cov.report()
  // (the guarantee before the deadline is tested only by attaches that start before it: most must)
  const name = `retention: the attaches meant before their deadline started before it (${attempts - late.length} of ${attempts})`
  if (late.length * 3 > attempts) { markFailed(); console.log(`not ok - ${name}\n  late: ${late.slice(0, 5).join("; ")}`) }
  else console.log(`ok - ${name}`)
}))
