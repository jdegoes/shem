/**
 * Ticket 118's function stage (decision 815): what `test/function-table.ts` and `test/properties/function-table.ts`
 * drive. Functions whose runs the test counts and holds, an actor that calls them under its invocation's key, and the
 * providers to run them on (memory; memory kept across providers, "memory-durable"; SQLite), each over a store the test
 * can read, rewind and kill.
 *
 * - `ftsafe` and `ftunsafe` (`replay: "unsafe"`) answer `<x>:<run>`, their run counted from 1 across the whole test
 *   (`counts`), so a second run answers otherwise; a run waits while `hold` is set.
 * - `ftstream` emits `e<x>.0` to `e<x>.<n - 1>` (`n` 3 by default), waiting after the first while `hold` is set, and
 *   answers `<x>:<run>`.
 * - `ftcaller`'s `go` calls the function its argument names under its invocation's key, forwards what it emits, and
 *   answers what it heard (`describe`): `v:<value>`, `u:<reason>` for an `Unavailable`, `i` interrupted.
 */
import { Cause, Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Idempotency, Invocation, Method, ShemProvider } from "../src/shem/index.js"
import type { TableBounds } from "../src/shem/internal/call-table.js"
import { DEFAULT_TABLE_BOUNDS } from "../src/shem/internal/call-table.js"
import { tempDir } from "./temp.js"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { rmSync } from "node:fs"

/** What the functions have done: runs begun (all functions, numbered from 1), and the runs entered (before the start
 *  gate), begun and ended, each as `<function>:<x>`. */
export const counts = { runs: 0, entered: [] as Array<string>, begun: [] as Array<string>, ended: [] as Array<string> }
let hold: { readonly wait: Promise<void>; readonly release: () => void } | undefined
/** Hold every run that begins from now (at its first wait) until `release`. */
export const holdRuns = (): void => { let release!: () => void; const wait = new Promise<void>((r) => { release = r }); hold = { wait, release } }
export const release = (): void => { const h = hold; hold = undefined; h?.release() }
let gate: { readonly wait: Promise<void>; readonly release: () => void } | undefined
/** Hold every run that is entered from now before it begins (before it counts, or does anything) until `open`. */
export const holdStarts = (): void => { let release!: () => void; const wait = new Promise<void>((r) => { release = r }); gate = { wait, release } }
export const open = (): void => { const g = gate; gate = undefined; g?.release() }
export const reset = (): void => { counts.runs = 0; counts.entered = []; counts.begun = []; counts.ended = []; afterEnd.armed = false; release(); open() }
const waitHeld = Effect.suspend(() => { const h = hold; return h === undefined ? Effect.void : Effect.promise(() => h.wait) })
const waitGate = Effect.suspend(() => { const g = gate; return g === undefined ? Effect.void : Effect.promise(() => g.wait) })
/** What the store saw after a run ended (`ended`): the kill of FT7 falls at the first write after it. */
export const afterEnd = { armed: false }

const Arg = { x: Schema.Number, n: Schema.optional(Schema.Number) }
export const FtSafe = Fn.define("ftsafe", { argument: Arg, result: Schema.String })
export const FtUnsafe = Fn.define("ftunsafe", { argument: Arg, result: Schema.String, replay: "unsafe" })
export const FtStream = Fn.define("ftstream", { argument: Arg, emits: Schema.String, result: Schema.String })
const one = (name: string) => ({ x }: { readonly x: number }) => Effect.gen(function* () {
  counts.entered.push(`${name}:${x}`)
  yield* waitGate
  const run = ++counts.runs
  counts.begun.push(`${name}:${x}`)
  yield* waitHeld
  counts.ended.push(`${name}:${x}`)
  afterEnd.armed = true
  return `${x}:${run}`
})
export const ftSafe = Fn.implement(FtSafe)(one("safe"))
export const ftUnsafe = Fn.implement(FtUnsafe)(one("unsafe"))
export const ftStream = Fn.implement(FtStream)(({ x, n }) => Ch.suspend(() => {
  const run = ++counts.runs
  counts.begun.push(`stream:${x}`)
  return Ch.fromAsyncIterable((async function* () {
    for (let i = 0; i < (n ?? 3); i++) {
      if (i === 1 && hold !== undefined) await hold.wait
      yield `e${x}.${i}`
    }
    counts.ended.push(`stream:${x}`)
    afterEnd.armed = true
    return `${x}:${run}`
  })(), (e) => e as never)
}))
/** `ftloose` returns what its result Schema refuses (a number for a string), counting its runs: FT10. */
export const FtLoose = Fn.define("ftloose", { argument: Arg, result: Schema.String })
export const ftLoose = Fn.implement(FtLoose)(({ x }) => Effect.sync(() => { counts.runs++; counts.begun.push(`loose:${x}`); return x as unknown as string }))
export const functions = Layer.mergeAll(ftSafe, ftUnsafe, ftStream, ftLoose)

/** What a caller heard of a call's end. */
export const describe = (exit: Exit.Exit<unknown, unknown>): string => {
  if (Exit.isSuccess(exit)) return `v:${String(exit.value)}`
  const d = exit.cause.reasons.find((r) => Cause.isDieReason(r))
  const defect = d !== undefined && Cause.isDieReason(d) ? d.defect : undefined
  if (defect instanceof ShemProvider.Unavailable) return `u:${defect.reason._tag}`
  if (Cause.hasInterrupts(exit.cause)) return "i"
  return `e:${String(Cause.squash(exit.cause)).split("\n")[0]}`
}

const GoArg = Schema.Struct({ x: Schema.Number, fn: Schema.Literals(["safe", "unsafe", "stream"]), n: Schema.optional(Schema.Number) })
export const FtCaller = Actor.define("ftcaller", { make: { k: Schema.String }, methods: { go: { argument: GoArg, emits: Schema.String, result: Schema.String } } })
/** `go`'s answer: what it heard of its call, the elements (comma-separated, then a space) and the end (`describe`). */
const said = (heard: ReadonlyArray<string>, response: Exit.Exit<unknown, unknown>, succeed: (v: string) => unknown) =>
  [succeed(heard.length === 0 ? describe(response) : `${heard.join(",")} ${describe(response)}`)]
export const ftCaller = Actor.implement(FtCaller)({
  methods: {
    go: Method.implement(FtCaller.methods.go)({
      state: Schema.Array(Schema.String),
      calls: { s: Call.one(FtSafe), u: Call.one(FtUnsafe), st: Call.one(FtStream) },
      on: {
        start: ({ argument, request }) => ({ state: [], do: [argument.fn === "safe" ? request.s({ x: argument.x }) : argument.fn === "unsafe" ? request.u({ x: argument.x }) : request.st({ x: argument.x, ...(argument.n !== undefined ? { n: argument.n } : {}) })] }),
        emitted: { st: ({ state, element, emit }) => ({ state: [...state, element], do: [emit(element)] }) },
        response: {
          s: ({ state, response, succeed }) => said(state, response as never, succeed as never) as never,
          u: ({ state, response, succeed }) => said(state, response as never, succeed as never) as never,
          st: ({ state, response, succeed }) => said(state, response as never, succeed as never) as never
        }
      }
    })
  }
})

export type StoreService = ShemProvider.Store["Service"]
export type StoreName = "memory-durable" | "SQLite"
/** A store in this process, kept across providers (as the memory store is, built once). */
export const mapStore = (): StoreService => {
  const m = new Map<string, string>()
  let clients: string | undefined
  return {
    save: (id: string, s: string) => Effect.sync(() => { m.set(id, s) }), load: (id: string) => m.get(id), ids: () => [...m.keys()],
    remove: (id: string) => Effect.sync(() => { m.delete(id) }),
    saveClients: (j: string) => Effect.sync(() => { clients = j }), loadClients: () => clients
  } as StoreService
}
/**
 * A store over `inner` that dies when `armed` says so: once `afterEnd` is armed (a run ended), the first write lets
 * itself land and every one after it is dropped (the process died there: what it still does in memory reaches no one).
 */
export const dyingAfterEnd = (inner: StoreService, log: Array<string>): StoreService & { dead: () => boolean } => {
  let dead = false, armedAt = false
  const write = <A extends Array<unknown>>(f: ((...a: A) => Effect.Effect<void, unknown>) | undefined, what: (a: A) => string) => f && ((...a: A) => Effect.suspend(() => {
    if (dead) { log.push(`dropped ${what(a)}`); return Effect.void }
    if (afterEnd.armed && !armedAt) { armedAt = true; dead = true; log.push(`last ${what(a)}`); return f(...a) }
    return f(...a)
  }))
  return {
    ...inner,
    save: write(inner.save.bind(inner), (a) => String(a[0]))!,
    ...(inner.saveClients ? { saveClients: write(inner.saveClients.bind(inner), () => "~clients") } : {}),
    ...(inner.remove ? { remove: write((id: string) => inner.remove!(id), (a) => `remove ${String(a[0])}`) } : {}),
    dead: () => dead
  } as StoreService & { dead: () => boolean }
}
/** A store of either kind, kept for the whole scenario (SQLite in a fresh folder, removed after). */
export const storeOf = (name: StoreName): Effect.Effect<StoreService, never, Scope.Scope> => Effect.gen(function* () {
  if (name === "memory-durable") return mapStore()
  const dir = tempDir(join(tmpdir(), "shem-function-table-"))
  yield* Effect.addFinalizer(() => Effect.sync(() => { rmSync(dir, { recursive: true, force: true }) }))
  const ctx = yield* Layer.build(ShemProvider.sqliteStore(join(dir, "shem.db")) as unknown as Layer.Layer<ShemProvider.Store>)
  return Context.get(ctx, ShemProvider.Store) as StoreService
})
const quiet = Logger.layer([])
const boundsLayer = (bounds?: Partial<TableBounds>) => bounds === undefined ? Layer.empty : Layer.succeed(ShemProvider.CallTableBounds, { ...DEFAULT_TABLE_BOUNDS, ...bounds })
/** The provider's error logs, each message pushed to `errors` (none: quiet). */
const logsTo = (errors?: Array<string>) => errors === undefined ? quiet : Logger.layer([Logger.make((o) => { if (o.logLevel === "Error") errors.push(String(o.message)) })])
/** The app over a provider: `store` none, memory; else `ShemProvider.persistent` over it. */
export const app = (store: StoreService | undefined, bounds?: Partial<TableBounds>, errors?: Array<string>) => {
  const provider = store === undefined ? ShemProvider.memory : ShemProvider.persistent.pipe(Layer.provide(Layer.succeed(ShemProvider.Store, store)))
  return Layer.mergeAll(ShemProvider.host(ftCaller).pipe(Layer.provide(functions)), functions).pipe(
    Layer.provideMerge(provider as never), Layer.provide(logsTo(errors)), Layer.provide(boundsLayer(bounds))) as unknown as Layer.Layer<never>
}
/** Wait (up to 5 s) until `ready`, then a little longer, so what followed has been delivered and saved. */
export const until = (ready: () => boolean, what: string) => Effect.gen(function* () {
  for (let i = 0; i < 500 && !ready(); i++) yield* Effect.sleep(10)
  if (!ready()) return yield* Effect.die(new Error(`timed out waiting for ${what}: runs ${counts.runs}, begun ${counts.begun.join(" ")}`))
  yield* Effect.sleep(30)
})
/** A provider's process, built over `store` in its own scope, until `close`. */
export interface Process { readonly ctx: Context.Context<never>; readonly close: Effect.Effect<void> }
export const start = (store: StoreService | undefined, bounds?: Partial<TableBounds>, errors?: Array<string>): Effect.Effect<Process> => Effect.gen(function* () {
  const scope = yield* Scope.make()
  const ctx = yield* Layer.buildWithScope(app(store, bounds, errors), scope)
  return { ctx: ctx as Context.Context<never>, close: Scope.close(scope, Exit.void) }
})
export const inProcess = <A, E>(p: Process, e: Effect.Effect<A, E, any>): Effect.Effect<A, E> => Effect.provide(e, p.ctx) as Effect.Effect<A, E>
/** Submit `go` on caller `k` with the key `key` given (a receipt). */
export const submit = (p: Process, k: string, arg: typeof GoArg.Type, key: string) =>
  inProcess(p, Idempotency.withIdempotencyKey(Actor.client(FtCaller)({ k }).go.submit(arg) as unknown as Effect.Effect<unknown>, key))
/** Attach to a receipt: what it emitted, and its end (`describe`). */
export const attach = (p: Process, receipt: unknown) => Effect.gen(function* () {
  const call = yield* inProcess(p, Invocation.attach(FtCaller)(receipt as never) as unknown as Effect.Effect<unknown>)
  const heard: Array<string> = []
  const exit = yield* Effect.exit(inProcess(p, Effect.timeout(Ch.runForEach(call as never, (e: string) => Effect.sync(() => { heard.push(e) })) as Effect.Effect<unknown>, "5 seconds")))
  return [...heard, describe(exit)].join(" ")
})
/** The stored snapshot of caller `k` (its store id and value). */
export const callerEntry = (store: StoreService, k: string): readonly [string, string] => {
  const a = Actor.idFor(FtCaller)({ k }) as unknown as { readonly actor: string; readonly key: string }
  const id = `${a.actor}/${a.key}`
  const v = store.load(id)
  if (v === undefined) throw new Error(`no stored ${id}: ${(store.ids?.() ?? []).join(", ")}`)
  return [id, v]
}
/**
 * What `go` under the key `key` on caller `k` answered, as its stored table keeps it (`v:<answer>`; else the kept
 * entry's tag; `none` when not held). Read after a restart that re-sent its pending request, it is what that resend
 * heard: its elements in order, each once, then the end (a handler's own side effects would not say so: a provider
 * may run a handler more than once per delivery).
 */
export const answered = (store: StoreService, k: string, key: string): string => {
  const s = JSON.parse(callerEntry(store, k)[1]) as { table?: { entries: Array<{ key: string; kept: { tag: string; end?: string } }> } }
  const e = s.table?.entries.find((x) => x.key === JSON.stringify(["go", key]))
  if (e === undefined) return "none"
  if (e.kept.tag !== "end") return e.kept.tag
  const end = JSON.parse(e.kept.end!) as { exit: { _tag: string; value?: unknown } }
  return end.exit._tag === "Success" ? `v:${String(end.exit.value)}` : JSON.stringify(end.exit)
}
export const put = (store: StoreService, id: string, value: string): void => { Effect.runSync(store.save(id, value)) }
