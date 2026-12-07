/**
 * Property suite: crash points (pattern RD of the bug-pattern plan,
 * decision 284: about 30 bugs were work lost or done twice across a
 * restart, a stopped provider still writing, or a send cut off mid-commit,
 * and `restarts.ts` restarts only between deliveries).
 *
 * The programs, actors and reference interpreter are `restarts.ts`'s
 * (copied: that file runs its suite when loaded; keep them in step). Here
 * the provider is killed inside its work: a store wrapper lets the first k
 * writes land and drops every one after (the process died there: what it
 * still does in memory reaches no one), and the run then builds a new
 * provider over the same store, as a process restarted after a crash; k is
 * drawn over the writes a run without a crash makes until it settles, and a second kill may
 * come during the recovery. Stores: SQLite, and memory kept across
 * providers ("memory-durable": `ShemProvider.persistent` over a store in
 * this process).
 *
 * Programs are started with `submit` (durable: a receipt, its invocation
 * re-sent after a restart until its actor has it). A program submitted
 * while the provider was already dead was never submitted; one whose
 * submission the kill cut short may run or not, but once at most.
 *
 * Checks, once everything settled after the last restart:
 * - (a) A's served heard exactly the interpreter's ends and the Sink its
 *   tells, once each (at least once is allowed where the guide documents
 *   it, and the actors deduplicate by caller handle as in `restarts.ts`);
 * - (b) once A's root interrupts what it holds, nothing stays open;
 * - (c) one more restart reads back the same.
 *
 * Environment: `SHEM_PROPERTY_RUNS`, `SHEM_PROPERTY_SEED` (common.ts);
 * `SHEM_PROPERTY_SCRATCH` (SQLite's folder); `SHEM_PROPERTY_DEBUG` prints
 * each run on stderr; `SHEM_CRASHES_CASE=<case JSON>` runs one case;
 * `SHEM_CRASHES_TRACE` prints every store write on stderr.
 */
import { Arbitrary, Context, Effect, Exit, Layer, Schema, Scope } from "effect"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Child, Fn, ShemProvider, Timer } from "../../src/shem/index.js"
import type { Failure, Known } from "./common.js"
import { elementOf, fail, finish, property, runs, show } from "./common.js"

// ---------------------------------------------------------------- programs

type StepKind = "fn" | "sleep" | "work" | "note" | "read" | "mode" | "many" | "spawn" | "cancel" | "tell" | "crash" | "fail" | "hold"
interface Step { readonly t: StepKind; readonly x: number; readonly xs: ReadonlyArray<number> }
interface Prog { readonly n: number; readonly steps: ReadonlyArray<Step> }

const StepS = Schema.Struct({ t: Schema.String, x: Schema.Number, xs: Schema.Array(Schema.Number) })
const ProgS = Schema.Struct({ n: Schema.Number, steps: Schema.Array(StepS) })

// ---------------------------------------------------------------- the actors

const F = Fn.define("crf", { argument: { x: Schema.Number }, result: Schema.Number, error: Schema.String })
const Double = Fn.define("crdbl", { argument: { x: Schema.Number }, result: Schema.Number })
const Negate = Fn.define("crneg", { argument: { x: Schema.Number }, result: Schema.Number })
const Kid = Actor.define("crkid", { make: { start: Schema.Number }, methods: { value: { result: Schema.Number } } })
const Sink = Actor.define("crsink", { methods: { note: { argument: { s: Schema.String } }, log: { result: Schema.Array(Schema.String) } } })
const B = Actor.define("crb", {
  make: { k: Schema.String },
  methods: {
    note: { argument: { s: Schema.String } },
    read: { result: Schema.String },
    work: { argument: { x: Schema.Number }, result: Schema.Number, error: Schema.String }
  }
})
const A = Actor.define("cra", {
  methods: {
    go: { argument: ProgS, result: Schema.String, error: Schema.String },
    status: { result: Schema.Struct({ served: Schema.Number, open: Schema.Number }) },
    stopAll: { result: Schema.Number },
    log: { result: Schema.Array(Schema.String) }
  }
})

/** What F answers for x: its result, `e<error>`, or `i` (it dies: the call ends interrupted). */
const fOf = (x: number): string => x % 5 === 4 ? `ef${x}` : x % 7 === 6 ? "i" : `${2 * x + 1}`
const outcome = (input: { readonly ok: boolean; readonly result?: unknown; readonly error?: unknown; readonly interrupted?: boolean }): string =>
  input.ok ? (input.result === undefined ? "u" : String(input.result)) : input.interrupted ? "i" : `e${String(input.error)}`

const Logged = Schema.Struct({ seen: Schema.Array(Schema.String), log: Schema.Array(Schema.String) })
/** A one-turn note, applied once per caller handle (a resend after a restart carries the same handle). */
const noted = ({ state, argument, caller }: any) => state.seen.includes(caller.id) ? [] : { state: { seen: [...state.seen, caller.id], log: [...state.log, argument.s] } }
const sink = (Actor.implement(Sink) as any)({
  state: Logged, init: () => ({ seen: [], log: [] }),
  methods: { note: noted, log: ({ state, succeed }: any) => [succeed(state.log)] }
})
const kid = (Actor.implement(Kid) as any)({ state: Schema.Number, init: ({ start }: { start: number }) => start, methods: { value: ({ state, succeed }: any) => [succeed(state * 10)] } })
const b = (Actor.implement(B) as any)({
  state: Logged, init: () => ({ seen: [], log: [] }),
  methods: {
    note: noted,
    read: ({ state, succeed }: any) => [succeed(state.log.join(","))],
    work: (Child.invocation as any)(B.methods.work, {
      state: Schema.Struct({ x: Schema.Number, r: Schema.Number }),
      init: ({ x }: { x: number }) => ({ x, r: 0 }),
      children: { f: Child.one(F), z: Child.one(Timer.Sleep) },
      on: {
        start: ({ state, call }: any) => [call("f", { x: state.x })],
        done: {
          f: ({ state, input, call, fail }: any) => input.ok ? { state: { x: state.x, r: input.result }, do: [call("z", { millis: state.x % 4 })] } : [fail(`bw${state.x}`)],
          z: ({ state, succeed }: any) => [succeed(state.r)]
        }
      }
    })
  }
})

const GoState = Schema.Struct({ n: Schema.Number, steps: Schema.Array(StepS), pc: Schema.Number, log: Schema.Array(Schema.String), got: Schema.Array(Schema.String), pending: Schema.Number })
type GoSt = { n: number; steps: ReadonlyArray<Step>; pc: number; log: ReadonlyArray<string>; got: ReadonlyArray<string>; pending: number }
const NEVER = 1e9
/** The interpreter, in the actor: runs steps from `pc` until one waits, or the program ends. */
const proceed = (ctx: any, st0: GoSt, entries: ReadonlyArray<string>, first: ReadonlyArray<unknown> = []) => {
  const st: GoSt = { ...st0, log: [...st0.log, ...entries] }
  const out: Array<unknown> = [...first]
  const bId = Actor.upsert(B)({ k: String(st.n) })
  const tell = (s: string) => ctx.client(Actor.upsert(Sink)()).note({ s }).forget()
  while (st.pc < st.steps.length) {
    const s = st.steps[st.pc]!
    st.pc++
    switch (s.t) {
      case "fn": out.push(ctx.call("f", { x: s.x })); return { state: st, do: out }
      case "sleep": out.push(ctx.call("z", { millis: s.x })); return { state: st, do: out }
      case "work": out.push(ctx.call("w", { x: s.x }, bId)); return { state: st, do: out }
      case "note": out.push(ctx.call("nt", { s: `s${s.x}` }, bId)); return { state: st, do: out }
      case "read": out.push(ctx.call("r", undefined, bId)); return { state: st, do: out }
      case "mode": out.push(s.x % 2 === 0 ? ctx.enter("m", "dbl", { x: s.x }) : ctx.enter("m", "neg", { x: s.x })); return { state: st, do: out }
      case "many": {
        if (s.xs.length === 0) { st.log = [...st.log, "M:"]; continue }
        for (const x of s.xs) out.push(ctx.call("many", { x }))
        st.pending = s.xs.length; st.got = []
        return { state: st, do: out }
      }
      case "spawn": out.push(ctx.call("mk", { start: s.x })); return { state: st, do: out }
      case "cancel": out.push(ctx.call("l", { millis: NEVER }), ctx.call("cf", { x: s.x })); return { state: st, do: out }
      case "tell": out.push(tell(`${st.n}:t${s.x}`)); continue
      case "crash": throw new Error("planned crash")
      case "fail": out.push(ctx.fail(`${st.n}|${st.log.join(" ")}`)); return { state: st, do: out }
      case "hold": out.push(tell(`${st.n}:held:${st.log.join(" ")}`), ctx.call("z", { millis: NEVER })); return { state: st, do: out }
    }
  }
  out.push(ctx.succeed(`${st.n}|${st.log.join(" ")}`))
  return { state: st, do: out }
}
const go = (Child.invocation as any)(A.methods.go, {
  state: GoState,
  init: (p: Prog) => ({ n: p.n, steps: p.steps, pc: 0, log: [], got: [], pending: 0 }),
  children: {
    f: Child.one(F), z: Child.one(Timer.Sleep), w: Child.one(B.methods.work), nt: Child.one(B.methods.note), r: Child.one(B.methods.read),
    m: Child.modes({ dbl: Double, neg: Negate }), many: Child.many(F), mk: Child.one(Actor.create(Kid)), kv: Child.one(Kid.methods.value),
    l: Child.one(Timer.Sleep), cf: Child.one(F)
  },
  on: {
    start: (ctx: any) => proceed(ctx, ctx.state, []),
    done: {
      f: (ctx: any) => proceed(ctx, ctx.state, [`f:${outcome(ctx.input)}`]),
      z: (ctx: any) => proceed(ctx, ctx.state, ["z"]),
      w: (ctx: any) => proceed(ctx, ctx.state, [`w:${outcome(ctx.input)}`]),
      nt: (ctx: any) => proceed(ctx, ctx.state, [`n:${outcome(ctx.input)}`]),
      r: (ctx: any) => proceed(ctx, ctx.state, [`r:${outcome(ctx.input)}`]),
      m: (ctx: any) => proceed(ctx, ctx.state, [`m:${outcome(ctx.input)}`]),
      many: (ctx: any) => {
        const st = ctx.state as GoSt
        const got = [...st.got, outcome(ctx.input)]
        if (st.pending > 1) return { state: { ...st, got, pending: st.pending - 1 } }
        return proceed(ctx, { ...st, got: [], pending: 0 }, [`M:${[...got].sort().join(",")}`])
      },
      mk: (ctx: any) => ctx.input.ok ? [ctx.call("kv", undefined, ctx.input.result)] : proceed(ctx, ctx.state, [`k:${outcome(ctx.input)}`]),
      kv: (ctx: any) => proceed(ctx, ctx.state, [`k:${outcome(ctx.input)}`]),
      // (the long timer is interrupted by its parent, which then hears nothing of it: heard, it is logged as `L`)
      l: (ctx: any) => ({ state: { ...ctx.state, log: [...ctx.state.log, `L:${outcome(ctx.input)}`] } }),
      cf: (ctx: any) => proceed(ctx, ctx.state, [`c:${outcome(ctx.input)}`], ctx.children.l ? [ctx.interrupt(ctx.children.l)] : [])
    }
  }
})
const a = (Actor.implement(A) as any)({
  state: Schema.Struct({ served: Schema.Array(Schema.String) }), init: () => ({ served: [] }),
  methods: {
    go,
    status: ({ state, serving, succeed }: any) => [succeed({ served: state.served.length, open: Object.keys(serving.go).length })],
    stopAll: ({ serving, interrupt, succeed }: any) => [...Object.values(serving.go).map((h) => interrupt(h)), succeed(Object.keys(serving.go).length)],
    log: ({ state, succeed }: any) => [succeed(state.served)]
  },
  on: { served: { go: ({ state, input }: any) => ({ state: { served: [...state.served, outcome(input)] } }) } }
})

const functions = Layer.mergeAll(
  (Fn.implement(F) as any)(({ x }: { x: number }) => x % 5 === 4 ? Effect.fail(`f${x}`) : x % 7 === 6 ? Effect.die(new Error("planned defect")) : Effect.as(Effect.sleep(`${(x % 3) * 2} millis`), 2 * x + 1)),
  (Fn.implement(Double) as any)(({ x }: { x: number }) => Effect.succeed(2 * x)),
  (Fn.implement(Negate) as any)(({ x }: { x: number }) => Effect.succeed(-x))) as unknown as Layer.Layer<never>

// ---------------------------------------------------------------- the reference interpreter

interface Expected { readonly served: ReadonlyArray<string>; readonly sink: ReadonlyArray<string>; readonly holds: number }
const reference = (progs: ReadonlyArray<Prog>): Expected => {
  const served: Array<string> = [], sink: Array<string> = []
  let holds = 0
  for (const p of progs) {
    const log: Array<string> = [], blog: Array<string> = []
    let turn: Array<string> = []
    const commit = () => { sink.push(...turn); turn = [] }
    let ended = false
    for (const s of p.steps) {
      // (a step that waits ends its turn, committing its sends; a tell, a crash, and `many` of nothing go on in it)
      if (s.t !== "tell" && s.t !== "crash" && !(s.t === "many" && s.xs.length === 0)) commit()
      switch (s.t) {
        case "fn": log.push(`f:${fOf(s.x)}`); break
        case "sleep": log.push("z"); break
        case "work": { const r = fOf(s.x); log.push(`w:${r.startsWith("e") || r === "i" ? `ebw${s.x}` : r}`); break }
        case "note": blog.push(`s${s.x}`); log.push("n:u"); break
        case "read": log.push(`r:${blog.join(",")}`); break
        case "mode": log.push(`m:${s.x % 2 === 0 ? 2 * s.x : -s.x}`); break
        case "many": log.push(`M:${s.xs.map(fOf).sort().join(",")}`); break
        case "spawn": log.push(`k:${s.x * 10}`); break
        case "cancel": log.push(`c:${fOf(s.x)}`); break
        case "tell": turn.push(`${p.n}:t${s.x}`); break
        case "crash": turn = []; ended = true; break
        case "fail": served.push(`e${p.n}|${log.join(" ")}`); ended = true; break
        case "hold": sink.push(`${p.n}:held:${log.join(" ")}`); holds++; ended = true; break
      }
      if (ended) break
    }
    if (!ended) { commit(); served.push(`${p.n}|${log.join(" ")}`) }
  }
  return { served: [...served].sort(), sink: [...sink].sort(), holds }
}
// ---------------------------------------------------------------- cases (restarts.ts's programs; kills in place of restarts)

interface CCase { readonly progs: ReadonlyArray<Prog>; readonly waits: ReadonlyArray<number>; readonly kills: ReadonlyArray<number> }
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const generate = (seed: number): CCase => {
  const r = rng(seed)
  const n = (k: number) => Math.floor(r() * k)
  const pick = <T>(xs: ReadonlyArray<T>): T => xs[n(xs.length)]!
  const progs: Array<Prog> = []
  const count = 1 + n(3)
  for (let i = 0; i < count; i++) {
    const steps: Array<Step> = []
    let cancelled = false
    const len = 1 + n(6)
    for (let j = 0; j < len; j++) {
      const t = pick<StepKind>(["fn", "fn", "sleep", "sleep", "work", "note", "note", "read", "mode", "many", "spawn", "cancel", "tell", "tell"])
      if (t === "cancel" && cancelled) continue
      if (t === "cancel") cancelled = true
      steps.push({ t, x: t === "sleep" ? n(25) : n(30), xs: t === "many" ? Array.from({ length: n(4) }, () => n(30)) : [] })
    }
    const end = pick<StepKind | "end">(["end", "end", "end", "fail", "crash", "hold"])
    if (end !== "end") steps.push({ t: end, x: 0, xs: [] })
    progs.push({ n: i + 1, steps })
  }
  // (a kill: a fraction of the writes a run without a crash makes; sometimes a second, during the recovery)
  const kills = [r(), ...(r() < 0.3 ? [r() * 0.5] : [])]
  return { progs, waits: progs.map(() => n(15)), kills }
}
const bytes4 = Arbitrary.array(elementOf(Array.from({ length: 256 }, (_, i) => i)), { minLength: 4, maxLength: 4 })
const cases: Arbitrary.Arbitrary<CCase> = Arbitrary.map(bytes4, (bs) => generate(((bs[0]! << 24) | (bs[1]! << 16) | (bs[2]! << 8) | bs[3]!) >>> 0))
const showStep = (s: Step) => s.t === "many" ? `many[${s.xs.join(",")}]` : ["read", "crash", "fail", "hold"].includes(s.t) ? s.t : `${s.t} ${s.x}`
const showCase = (c: CCase) => `${c.progs.map((p, i) => `go#${p.n}(${p.steps.map(showStep).join("; ")}), wait ${c.waits[i]}`).join(", ")}; kills at ${c.kills.map((k) => k.toFixed(3)).join(", ")} of the writes\n    as JSON: ${JSON.stringify(c)}`
const shrinkCase = (c: CCase): ReadonlyArray<CCase> => {
  const out: Array<CCase> = []
  if (c.progs.length > 1) c.progs.forEach((_, i) => out.push({ ...c, progs: c.progs.filter((_, j) => j !== i), waits: c.waits.filter((_, j) => j !== i) }))
  if (c.kills.length > 1) out.push({ ...c, kills: c.kills.slice(0, 1) })
  c.progs.forEach((p, i) => p.steps.forEach((s, j) => {
    const with_ = (steps: ReadonlyArray<Step>): CCase => ({ ...c, progs: c.progs.map((q, k) => k === i ? { n: q.n, steps } : q) })
    out.push(with_([...p.steps.slice(0, j), ...p.steps.slice(j + 1)]))
    if (s.x !== 0 && s.t !== "many") out.push(with_(p.steps.map((y, k) => k === j ? { ...y, x: 0 } : y)))
  }))
  return out
}

// ---------------------------------------------------------------- the store that dies

type StoreService = ShemProvider.Store["Service"]
/** A store over `inner` that lets `limit` writes land and drops the rest (the process died after its limit-th). */
const dying = (inner: StoreService, limit: number | undefined, counter: { writes: number; last: string }, onDeath: () => void): StoreService => {
  let dead = false
  const write = <A extends Array<unknown>>(f: ((...a: A) => void) | undefined, what?: string) => f && ((...a: A) => {
    if (dead) return
    if (limit !== undefined && counter.writes >= limit) { dead = true; onDeath(); return }
    counter.writes++
    counter.last = what ?? (a.length === 1 ? "~clients" : String(a[0]))
    if (process.env.SHEM_CRASHES_TRACE) process.stderr.write(`# write ${counter.writes}${limit !== undefined ? ` (limit ${limit})` : ""}: ${String(a[0]).slice(0, 60)} ${String(a[1] ?? "").slice(0, 400)}\n`)
    f(...a)
  })
  return {
    ...inner,
    save: write(inner.save.bind(inner))!,
    ...(inner.saveClients ? { saveClients: write(inner.saveClients.bind(inner)) } : {}),
    // (a removal is a write too: a fired timer's, an applied forgotten request's entry, since pass 104)
    ...(inner.remove ? { remove: write((id: string) => inner.remove!(id), "~remove") } : {})
  } as StoreService
}
/** A store in this process: a provider's store across providers (as the memory store, built once). */
const mapStore = (): StoreService => {
  const m = new Map<string, string>()
  let clients: string | undefined
  return { save: (id, s) => { m.set(id, s) }, load: (id) => m.get(id), ids: () => [...m.keys()], saveClients: (j) => { clients = j }, loadClients: () => clients } as StoreService
}

// ---------------------------------------------------------------- running a case

interface Run {
  readonly served: ReadonlyArray<string>; readonly sink: ReadonlyArray<string>; readonly open: number; readonly settled: boolean
  readonly afterRestart: { readonly served: ReadonlyArray<string>; readonly sink: ReadonlyArray<string> }
  /** Programs never submitted (the provider was dead), and those whose submission the kill cut short. */
  readonly skipped: ReadonlyArray<number>; readonly cut: ReadonlyArray<number>
  readonly writes: number
  /** The writes made until everything settled (the work, without the polling after it). */
  readonly writesAtSettle: number
  readonly killedAt: ReadonlyArray<number>
  /** The key of the last write that landed before each kill. */
  readonly lastKeys: ReadonlyArray<string>
  readonly troubles: ReadonlyArray<string>
}
const quiet = <X, E>(body: Effect.Effect<X, E>): Effect.Effect<X, E> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  const keep = () => {}
  console.log = keep; console.error = keep; console.warn = keep; console.info = keep
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
const app = Layer.mergeAll((ShemProvider.host as any)(a).pipe(Layer.provide(functions)), (ShemProvider.host as any)(b).pipe(Layer.provide(functions)),
  (ShemProvider.host as any)(sink), (ShemProvider.host as any)(kid)) as unknown as Layer.Layer<never, never, ShemProvider.ShemProvider>
type StoreName = "SQLite" | "memory-durable"
const stats = { cases: 0, kills: 0, secondKills: 0, killsMidFlight: 0, cutSubmissions: 0, writes: 0 }
/** One run: `limits` the writes each provider in turn may make before it dies (undefined: never). */
const onStore = (c: CCase, store: StoreName, limits: ReadonlyArray<number | undefined>): Effect.Effect<Run> => quiet(Effect.gen(function* () {
  const dir = store === "SQLite" ? mkdtempSync(join(scratch, "shem-crashes-")) : undefined
  const outer = yield* Scope.make()
  const inner: StoreService = store === "SQLite"
    ? Context.get(yield* Layer.buildWithScope(ShemProvider.sqliteStore(join(dir!, "shem.db")) as unknown as Layer.Layer<ShemProvider.Store>, outer), ShemProvider.Store) as StoreService
    : mapStore()
  const counter = { writes: 0, last: "" }
  let generation = 0
  let dead = false
  const killedAt: Array<number> = []
  const lastKeys: Array<string> = []
  let scope = yield* Scope.make()
  const build = () => {
    const limit = limits[generation]
    const s = dying(inner, limit === undefined ? undefined : counter.writes + limit, counter, () => { dead = true; killedAt.push(counter.writes); lastKeys.push(counter.last) })
    return Layer.buildWithScope(app.pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, s))) as unknown as Layer.Layer<never>, scope)
  }
  let ctx = yield* build()
  const restart = Effect.gen(function* () {
    yield* Scope.close(scope, Exit.void)
    generation++; dead = false
    scope = yield* Scope.make(); ctx = yield* build()
  })
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const ca = () => inCtx(Actor.client(A)()) as Effect.Effect<any, unknown>
  const troubles: Array<string> = []
  const safe = <X>(e: Effect.Effect<X, unknown>, otherwise: X, what: string): Effect.Effect<X> => Effect.map(Effect.exit(Effect.timeout(e, "3 seconds")), (x) => {
    if (Exit.isSuccess(x)) return x.value
    troubles.push(`${what} ended ${String(x.cause).split("\n")[0]!.slice(0, 200)}`)
    return otherwise
  })
  /** Wait, restarting a dead provider at once (a crashed process is restarted). */
  const wait = (ms: number) => Effect.gen(function* () {
    for (let t = 0; t <= ms; t += 2) { if (dead) yield* restart; yield* Effect.sleep(2) }
    if (dead) yield* restart
  })
  const skipped: Array<number> = [], cut: Array<number> = []
  let writesAtSettle = 0
  const body = Effect.gen(function* () {
    for (let i = 0; i < c.progs.length; i++) {
      const p = c.progs[i]!
      if (dead) yield* restart
      yield* safe(Effect.flatMap(ca(), (x) => x.go.submit(p)), undefined, `go#${p.n}`)
      if (dead) { cut.push(p.n); stats.cutSubmissions++ }
      yield* wait(c.waits[i]!)
    }
    const want = reference(c.progs.filter((p) => !skipped.includes(p.n)))
    let settled = false
    for (let t = 0; t < 4000; t += 10) {
      if (dead) yield* restart
      const st = yield* safe(Effect.flatMap(ca(), (x) => inCtx(x.status())), { served: -1, open: -1 }, "status")
      const sk = yield* safe(Effect.flatMap(inCtx(Actor.client(Sink)()), (x: any) => inCtx(x.log())), [] as ReadonlyArray<string>, "the Sink's log")
      const optional = cut.length
      if (st.served >= want.served.length - optional && sk.length >= want.sink.length - optional * 8 && st.open <= want.holds + optional && !dead) { settled = true; writesAtSettle = counter.writes; break }
      yield* Effect.sleep(10)
    }
    yield* wait(30)
    yield* safe(Effect.flatMap(ca(), (x) => inCtx(x.stopAll())), 0, "stopAll")
    let open = -1
    for (let t = 0; t < 2000; t += 10) { if (dead) yield* restart; open = (yield* safe(Effect.flatMap(ca(), (x) => inCtx(x.status())), { served: -1, open: -1 }, "status")).open; if (open === 0) break; yield* Effect.sleep(10) }
    const served = [...(yield* safe(Effect.flatMap(ca(), (x) => inCtx(x.log())), ["<log failed>"], "log") as Effect.Effect<ReadonlyArray<string>>)].sort()
    const sk = [...(yield* safe(Effect.flatMap(inCtx(Actor.client(Sink)()), (x: any) => inCtx(x.log())), ["<log failed>"], "the Sink's log") as Effect.Effect<ReadonlyArray<string>>)].sort()
    // (one more restart, with no limit: the same read back)
    generation = limits.length; yield* restart
    const afterRestart = {
      served: [...(yield* safe(Effect.flatMap(ca(), (x) => inCtx(x.log())), ["<log failed>"], "log") as Effect.Effect<ReadonlyArray<string>>)].sort(),
      sink: [...(yield* safe(Effect.flatMap(inCtx(Actor.client(Sink)()), (x: any) => inCtx(x.log())), ["<log failed>"], "the Sink's log") as Effect.Effect<ReadonlyArray<string>>)].sort()
    }
    return { served, sink: sk, open, settled, afterRestart, skipped, cut, writes: counter.writes, writesAtSettle, killedAt, lastKeys, troubles } satisfies Run
  })
  return yield* Effect.ensuring(body, Effect.suspend(() => Effect.andThen(Effect.andThen(Scope.close(scope, Exit.void), Scope.close(outer, Exit.void)), Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) }))))
}))
/** A run with no crash (its writes set where the kills fall), then the run with the case's kills. */
const memo = new Map<string, Promise<Run>>()
const runOf = (c: CCase, store: StoreName): Effect.Effect<Run> => Effect.suspend(() => {
  const key = `${store}:${JSON.stringify(c)}`
  let t = memo.get(key)
  if (!t) {
    t = Effect.runPromise(Effect.gen(function* () {
      const clean = yield* onStore(c, store, [])
      // (over the writes the work makes, until it settles: the polling after it makes many more, and nothing to cut)
      const total = Math.max(1, clean.writesAtSettle || clean.writes)
      const limits = c.kills.map((f) => 1 + Math.floor(f * total))
      return yield* onStore(c, store, limits)
    }))
    memo.set(key, t)
    if (memo.size > 300) memo.delete(memo.keys().next().value!)
  }
  if (process.env.SHEM_PROPERTY_DEBUG) t.then((x) => console.error(`# ${store}: ${showCase(c)}\n# ${show(x)}`))
  return Effect.promise(() => t!)
})
const STORES: ReadonlyArray<StoreName> = ["SQLite", "memory-durable"]

// ---------------------------------------------------------------- the checks

const multiset = (xs: ReadonlyArray<string>) => { const m = new Map<string, number>(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return m }
/** Whether `got` is `want`, give or take the entries of programs that may or may not have run (`optional`, by program). */
const agrees = (got: ReadonlyArray<string>, want: ReadonlyArray<string>, optional: ReadonlyArray<string>): string | undefined => {
  const g = multiset(got), w = multiset(want), o = multiset(optional)
  for (const [k, n] of w) if ((g.get(k) ?? 0) < n) return `missing ${show(k)}`
  for (const [k, n] of g) if (n > (w.get(k) ?? 0) + (o.get(k) ?? 0)) return `${(w.get(k) ?? 0) + (o.get(k) ?? 0) === 0 ? "unexpected" : "heard twice"} ${show(k)}`
  return undefined
}
// (ADV103-5, once a known cause here, is fixed: a fired timer lost in a crash fails)
const KNOWN: ReadonlyArray<Known> = []
const tally = new Set<string>()
const heard = (c: CCase, r: Run, store: StoreName): Failure | undefined => {
  const key = JSON.stringify(c) + store
  if (!tally.has(key)) { tally.add(key); stats.cases++; stats.kills += r.killedAt.length; stats.secondKills += r.killedAt.length > 1 ? 1 : 0; stats.writes += r.writes }
  const ran = c.progs.filter((p) => !r.skipped.includes(p.n) && !r.cut.includes(p.n))
  const maybe = c.progs.filter((p) => r.cut.includes(p.n))
  const want = reference(ran), extra = reference(maybe)
  const t = `${r.settled ? "" : "; it never settled"}; killed after write${r.killedAt.length > 1 ? "s" : ""} ${r.killedAt.join(" and ")} of ${r.writes} (the last landed: ${r.lastKeys.join(", ")})${r.troubles.length > 0 ? `; troubles: ${r.troubles.join("; ")}` : ""}`
  const s = agrees(r.served, want.served, extra.served)
  if (s !== undefined) return fail(`${store}: A's served heard ${show(r.served)}, the interpreter says ${show(want.served)}${maybe.length > 0 ? ` (and maybe ${show(extra.served)})` : ""}: ${s}${t}`)
  const k = agrees(r.sink, want.sink, extra.sink)
  if (k !== undefined) return fail(`${store}: the Sink heard ${show(r.sink)}, the interpreter says ${show(want.sink)}${maybe.length > 0 ? ` (and maybe ${show(extra.sink)})` : ""}: ${k}${t}`)
  return undefined
}
const closed = (_c: CCase, r: Run, store: StoreName): Failure | undefined =>
  r.open !== 0 ? fail(`${store}: A still serves ${r.open} invocation(s) after its root interrupted every one; killed after write(s) ${r.killedAt.join(", ")}${r.troubles.length > 0 ? `; troubles: ${r.troubles.join("; ")}` : ""}`) : undefined
const durable = (_c: CCase, r: Run, store: StoreName): Failure | undefined => {
  if (r.afterRestart.served.join("\n") !== r.served.join("\n")) return fail(`${store}: after a last restart A's served reads ${show(r.afterRestart.served)}, before it ${show(r.served)}`)
  if (r.afterRestart.sink.join("\n") !== r.sink.join("\n")) return fail(`${store}: after a last restart the Sink reads ${show(r.afterRestart.sink)}, before it ${show(r.sink)}`)
  return undefined
}
const over = (check: (c: CCase, r: Run, s: StoreName) => Failure | undefined) => (c: CCase) =>
  Effect.map(Effect.forEach(STORES, (s) => Effect.map(runOf(c, s), (r) => check(c, r, s))), (fs) => fs.find((f) => f !== undefined))

// ---------------------------------------------------------------- the suite

const one = process.env.SHEM_CRASHES_CASE
const RUNS = runs(12)
const options = { runs: RUNS, maxShrinks: 0, display: showCase, shrink: shrinkCase, limit: "900 seconds" }
const started = Date.now()
if (one !== undefined) Effect.runPromise(Effect.gen(function* () {
  const c = JSON.parse(one) as CCase
  console.log(showCase(c))
  console.log(`# the interpreter: ${show(reference(c.progs))}`)
  for (const s of STORES) console.log(`# ${s}: ${show(yield* runOf(c, s))}`)
  for (const [name, f] of [["a", heard], ["b", closed], ["c", durable]] as const) console.log(`(${name}): ${show(yield* over(f)(c))}`)
})).then(() => process.exit(0))
else finish(Effect.gen(function* () {
  yield* property("(a) SQLite and memory-durable, the provider killed after a generated number of store writes (and again during recovery): A's served and the Sink hear what the interpreter says, once each", cases, over(heard), { ...options, known: KNOWN })
  yield* property("(b) after the crashes, once A's root interrupts what it holds, nothing stays open", cases, over(closed), options)
  yield* property("(c) after the crashes, one more restart reads back the same", cases, over(durable), options)
  console.log(`# ${stats.cases} runs, ${stats.kills} kills (${stats.secondKills} runs killed again during recovery), ${stats.cutSubmissions} submissions cut short, ${stats.writes} store writes in all; ran in ${Date.now() - started} ms`)
}))
