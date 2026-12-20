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
 * - (a) A's ended heard exactly the interpreter's ends and the Sink its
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
import { Arbitrary, Context, Effect, Exit, Layer, Option, Schema, Scope } from "effect"
import { mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Call, Fn, Method, ShemProvider, Timer } from "../../src/shem/index.js"
import type { Failure, Known } from "./common.js"
import { elementOf, fail, finish, property, runs, show, inContext } from "./common.js"
import { tempDir } from "../temp.js"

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
    status: { result: Schema.Struct({ endLog: Schema.Number, open: Schema.Number }) },
    stopAll: { result: Schema.Number },
    log: { result: Schema.Array(Schema.String) }
  }
})

/** What F answers for x: its result, `e<error>`, or `i` (it dies: the call ends interrupted). */
const fOf = (x: number): string => x % 5 === 4 ? `ef${x}` : x % 7 === 6 ? "i" : `${2 * x + 1}`
const outcome = (exit: Exit.Exit<unknown, unknown>): string =>
  Exit.isSuccess(exit) ? (exit.value === undefined ? "u" : String(exit.value)) : Exit.hasInterrupts(exit) ? "i" : `e${String(Option.getOrUndefined(Exit.findErrorOption(exit)))}`

const Logged = Schema.Struct({ seen: Schema.Array(Schema.String), log: Schema.Array(Schema.String) })
/** A one-turn note, applied once per caller handle (a resend after a restart carries the same handle). */
const noted = ({ state, argument, caller }: any) => state.seen.includes(caller.id) ? [] : { state: { seen: [...state.seen, caller.id], log: [...state.log, argument.s] } }
const sink = (Actor.implement(Sink) as any)({
  state: Logged, on: { start: () => ({ state: { seen: [], log: [] } }) },
  methods: { note: noted, log: ({ state, succeed }: any) => [succeed(state.log)] }
})
const kid = (Actor.implement(Kid) as any)({ state: Schema.Number, on: { start: ({ argument }: any) => ({ state: argument.start }) }, methods: { value: ({ state, succeed }: any) => [succeed(state * 10)] } })
const b = (Actor.implement(B) as any)({
  state: Logged, on: { start: () => ({ state: { seen: [], log: [] } }) },
  methods: {
    note: noted,
    read: ({ state, succeed }: any) => [succeed(state.log.join(","))],
    work: (Method.implement(B.methods.work) as any)({
      state: Schema.Struct({ x: Schema.Number, r: Schema.Number }),
      calls: { f: Call.one(F), z: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }: any) => ({ state: { x: argument.x, r: 0 }, do: [request.f({ x: argument.x })] }),
        response: {
          f: ({ state, response, request, fail }: any) => Exit.isSuccess(response) ? { state: { x: state.x, r: response.value }, do: [request.z({ millis: state.x % 4 })] } : [fail(`bw${state.x}`)],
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
  const bId = Actor.idFor(B)({ k: String(st.n) })
  const tell = (s: string) => ctx.trigger.note({ s }, Actor.idFor(Sink)())
  while (st.pc < st.steps.length) {
    const s = st.steps[st.pc]!
    st.pc++
    switch (s.t) {
      case "fn": out.push(ctx.request.f({ x: s.x })); return { state: st, do: out }
      case "sleep": out.push(ctx.request.z({ millis: s.x })); return { state: st, do: out }
      case "work": out.push(ctx.request.w({ x: s.x }, bId)); return { state: st, do: out }
      case "note": out.push(ctx.request.nt({ s: `s${s.x}` }, bId)); return { state: st, do: out }
      case "read": out.push(ctx.request.r(undefined, bId)); return { state: st, do: out }
      case "mode": out.push(s.x % 2 === 0 ? ctx.enter("dbl", { x: s.x }) : ctx.enter("neg", { x: s.x })); return { state: st, do: out }
      case "many": {
        if (s.xs.length === 0) { st.log = [...st.log, "M:"]; continue }
        for (const x of s.xs) out.push(ctx.request.many({ x }))
        st.pending = s.xs.length; st.got = []
        return { state: st, do: out }
      }
      case "spawn": out.push(ctx.request.mk({ start: s.x })); return { state: st, do: out }
      case "cancel": out.push(ctx.request.l({ millis: NEVER }), ctx.request.cf({ x: s.x })); return { state: st, do: out }
      case "tell": out.push(tell(`${st.n}:t${s.x}`)); continue
      case "crash": throw new Error("planned crash")
      case "fail": out.push(ctx.fail(`${st.n}|${st.log.join(" ")}`)); return { state: st, do: out }
      case "hold": out.push(tell(`${st.n}:held:${st.log.join(" ")}`), ctx.request.z({ millis: NEVER })); return { state: st, do: out }
    }
  }
  out.push(ctx.succeed(`${st.n}|${st.log.join(" ")}`))
  return { state: st, do: out }
}
const go = (Method.implement(A.methods.go) as any)({
  state: GoState,
  calls: {
    f: Call.one(F), z: Call.one(Timer.Sleep), w: Call.one(B.methods.work), nt: Call.one(B.methods.note), r: Call.one(B.methods.read),
    many: Call.many(F), mk: Call.one(Actor.create(Kid)), kv: Call.one(Kid.methods.value),
    l: Call.one(Timer.Sleep), cf: Call.one(F), note: Call.one(Sink.methods.note)
  },
  modes: { dbl: Double, neg: Negate },
  on: {
    start: (ctx: any) => proceed(ctx, { n: ctx.argument.n, steps: ctx.argument.steps, pc: 0, log: [], got: [], pending: 0 }, []),
    response: {
      f: (ctx: any) => proceed(ctx, ctx.state, [`f:${outcome(ctx.response)}`]),
      z: (ctx: any) => proceed(ctx, ctx.state, ["z"]),
      w: (ctx: any) => proceed(ctx, ctx.state, [`w:${outcome(ctx.response)}`]),
      nt: (ctx: any) => proceed(ctx, ctx.state, [`n:${outcome(ctx.response)}`]),
      r: (ctx: any) => proceed(ctx, ctx.state, [`r:${outcome(ctx.response)}`]),
      dbl: (ctx: any) => proceed(ctx, ctx.state, [`m:${outcome(ctx.response)}`]),
      neg: (ctx: any) => proceed(ctx, ctx.state, [`m:${outcome(ctx.response)}`]),
      many: (ctx: any) => {
        const st = ctx.state as GoSt
        const got = [...st.got, outcome(ctx.response)]
        if (st.pending > 1) return { state: { ...st, got, pending: st.pending - 1 } }
        return proceed(ctx, { ...st, got: [], pending: 0 }, [`M:${[...got].sort().join(",")}`])
      },
      mk: (ctx: any) => Exit.isSuccess(ctx.response) ? [ctx.request.kv(undefined, ctx.response.value)] : proceed(ctx, ctx.state, [`k:${outcome(ctx.response)}`]),
      kv: (ctx: any) => proceed(ctx, ctx.state, [`k:${outcome(ctx.response)}`]),
      // (the long timer is interrupted by its parent, which then hears nothing of it: heard, it is logged as `L`)
      l: (ctx: any) => ({ state: { ...ctx.state, log: [...ctx.state.log, `L:${outcome(ctx.response)}`] } }),
      cf: (ctx: any) => proceed(ctx, ctx.state, [`c:${outcome(ctx.response)}`], ctx.calls.l ? [ctx.interrupt(ctx.calls.l)] : [])
    }
  }
})
const a = (Actor.implement(A) as any)({
  state: Schema.Struct({ endLog: Schema.Array(Schema.String) }),
  methods: {
    go,
    status: ({ state, serving, succeed }: any) => [succeed({ endLog: state.endLog.length, open: Object.keys(serving.go).length })],
    stopAll: ({ serving, interrupt, succeed }: any) => [...Object.values(serving.go).map((h) => interrupt(h)), succeed(Object.keys(serving.go).length)],
    log: ({ state, succeed }: any) => [succeed(state.endLog)]
  },
  on: { start: () => ({ state: { endLog: [] } }), ended: { go: ({ state, outcome: o }: any) => ({ state: { endLog: [...state.endLog, outcome(o)] } }) } }
})

const functions = Layer.mergeAll(
  (Fn.implement(F) as any)(({ x }: { x: number }) => x % 5 === 4 ? Effect.fail(`f${x}`) : x % 7 === 6 ? Effect.die(new Error("planned defect")) : Effect.as(Effect.sleep(`${(x % 3) * 2} millis`), 2 * x + 1)),
  (Fn.implement(Double) as any)(({ x }: { x: number }) => Effect.succeed(2 * x)),
  (Fn.implement(Negate) as any)(({ x }: { x: number }) => Effect.succeed(-x))) as unknown as Layer.Layer<never>

// ---------------------------------------------------------------- the reference interpreter

interface Expected { readonly endLog: ReadonlyArray<string>; readonly sink: ReadonlyArray<string>; readonly holds: number }
const reference = (progs: ReadonlyArray<Prog>): Expected => {
  const endLog: Array<string> = [], sink: Array<string> = []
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
        case "fail": endLog.push(`e${p.n}|${log.join(" ")}`); ended = true; break
        case "hold": sink.push(`${p.n}:held:${log.join(" ")}`); holds++; ended = true; break
      }
      if (ended) break
    }
    if (!ended) { commit(); endLog.push(`${p.n}|${log.join(" ")}`) }
  }
  return { endLog: [...endLog].sort(), sink: [...sink].sort(), holds }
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
const dying = (inner: StoreService, limit: number | undefined, counter: { writes: number; last: string }, onDeath: () => void, neverKill = false): StoreService => {
  let dead = false
  const write = <A extends Array<unknown>>(f: ((...a: A) => Effect.Effect<void, unknown>) | undefined, what?: string) => f && ((...a: A) => Effect.suspend(() => {
    if (dead) return Effect.void
    // (the mutant, `neverKill`: a kill that should fall and does not, which the check must catch)
    if (limit !== undefined && counter.writes >= limit && !neverKill) { dead = true; onDeath(); return Effect.void }
    counter.writes++
    counter.last = what ?? (a.length === 1 ? "~clients" : String(a[0]))
    if (process.env.SHEM_CRASHES_TRACE) process.stderr.write(`# write ${counter.writes}${limit !== undefined ? ` (limit ${limit})` : ""}: ${String(a[0]).slice(0, 60)} ${String(a[1] ?? "").slice(0, 400)}\n`)
    return f(...a)
  }))
  return {
    ...inner,
    save: write(inner.save.bind(inner))!,
    ...(inner.saveClients ? { saveClients: write(inner.saveClients.bind(inner)) } : {}),
    // (a removal is a write too: a fired timer's, an applied triggered request's entry, since pass 104)
    ...(inner.remove ? { remove: write((id: string) => inner.remove!(id), "~remove") } : {})
  } as StoreService
}
/** A store in this process: a provider's store across providers (as the memory store, built once). */
const mapStore = (): StoreService => {
  const m = new Map<string, string>()
  let clients: string | undefined
  return { save: (id, s) => Effect.sync(() => { m.set(id, s) }), load: (id) => m.get(id), ids: () => [...m.keys()], saveClients: (j) => Effect.sync(() => { clients = j }), loadClients: () => clients } as StoreService
}

// ---------------------------------------------------------------- running a case

interface Run {
  readonly endLog: ReadonlyArray<string>; readonly sink: ReadonlyArray<string>; readonly open: number; readonly settled: boolean
  readonly afterRestart: { readonly endLog: ReadonlyArray<string>; readonly sink: ReadonlyArray<string> }
  /** Programs never submitted (the provider was dead), and those whose submission the kill cut short. */
  readonly skipped: ReadonlyArray<number>; readonly cut: ReadonlyArray<number>
  readonly writes: number
  /** The writes made until everything settled (the work, without the polling after it). */
  readonly writesAtSettle: number
  readonly killedAt: ReadonlyArray<number>
  /** Whether the run without a crash, over whose writes the kills were drawn, settled (`runOf`). */
  readonly cleanSettled?: boolean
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
const stats = { cases: 0, kills: 0, secondKills: 0, killsMidFlight: 0, cutSubmissions: 0, writes: 0, redrawn: 0 }
/** One run: `limits` the writes each provider in turn may make before it dies (undefined: never). */
const onStore = (c: CCase, store: StoreName, limits: ReadonlyArray<number | undefined>, neverKill = false): Effect.Effect<Run> => quiet(Effect.gen(function* () {
  const dir = store === "SQLite" ? tempDir(join(scratch, "shem-crashes-")) : undefined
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
    const s = dying(inner, limit === undefined ? undefined : counter.writes + limit, counter, () => { dead = true; killedAt.push(counter.writes); lastKeys.push(counter.last) }, neverKill)
    return Layer.buildWithScope(app.pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, s))) as unknown as Layer.Layer<never>, scope)
  }
  let ctx = yield* build()
  const restart = Effect.gen(function* () {
    yield* Scope.close(scope, Exit.void)
    generation++; dead = false
    scope = yield* Scope.make(); ctx = yield* build()
  })
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const ca = () => Effect.succeed(inContext(Actor.client(A)(), inCtx)) as Effect.Effect<any, unknown>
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
      const st = yield* safe(Effect.flatMap(ca(), (x) => inCtx(x.status())), { endLog: -1, open: -1 }, "status")
      const sk = yield* safe(inCtx(Actor.client(Sink)().log()), [] as ReadonlyArray<string>, "the Sink's log")
      const optional = cut.length
      if (st.endLog >= want.endLog.length - optional && sk.length >= want.sink.length - optional * 8 && st.open <= want.holds + optional && !dead) { settled = true; writesAtSettle = counter.writes; break }
      yield* Effect.sleep(10)
    }
    yield* wait(30)
    yield* safe(Effect.flatMap(ca(), (x) => inCtx(x.stopAll())), 0, "stopAll")
    let open = -1
    for (let t = 0; t < 2000; t += 10) { if (dead) yield* restart; open = (yield* safe(Effect.flatMap(ca(), (x) => inCtx(x.status())), { endLog: -1, open: -1 }, "status")).open; if (open === 0) break; yield* Effect.sleep(10) }
    const endLog = [...(yield* safe(Effect.flatMap(ca(), (x) => inCtx(x.log())), ["<log failed>"], "log") as Effect.Effect<ReadonlyArray<string>>)].sort()
    const sk = [...(yield* safe(inCtx(Actor.client(Sink)().log()), ["<log failed>"], "the Sink's log") as Effect.Effect<ReadonlyArray<string>>)].sort()
    // (one more restart, with no limit: the same read back)
    generation = limits.length; yield* restart
    const afterRestart = {
      endLog: [...(yield* safe(Effect.flatMap(ca(), (x) => inCtx(x.log())), ["<log failed>"], "log") as Effect.Effect<ReadonlyArray<string>>)].sort(),
      sink: [...(yield* safe(inCtx(Actor.client(Sink)().log()), ["<log failed>"], "the Sink's log") as Effect.Effect<ReadonlyArray<string>>)].sort()
    }
    return { endLog, sink: sk, open, settled, afterRestart, skipped, cut, writes: counter.writes, writesAtSettle, killedAt, lastKeys, troubles } satisfies Run
  })
  return yield* Effect.ensuring(body, Effect.suspend(() => Effect.andThen(Effect.andThen(Scope.close(scope, Exit.void), Scope.close(outer, Exit.void)), Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) }))))
}))
/**
 * A run with no crash (its writes set where the kills fall), then the run with the case's kills. Two runs of one case
 * need not make the same number of writes: settling is polled through the actor (`status`, the Sink's `log`), each
 * poll a turn that writes, and a loaded machine polls more times before the work settles (ticket 87: a clean run
 * settled after more writes than the killed run made in all, so a kill at 0.995 of them never fell). A killed run in
 * which no kill fell, having made fewer writes than the first kill's point, ran without a crash: its own writes are
 * then the ones the kills are drawn over, and it runs again (up to `REDRAWS` times; each counted, said at the end). A
 * kill that should have fallen (the run made the writes) and did not is never redrawn: the check fails on it.
 */
const REDRAWS = 3
const memo = new Map<string, Promise<Run>>()
const killedRun = (c: CCase, store: StoreName, neverKill = false): Effect.Effect<Run> => Effect.gen(function* () {
  const clean = yield* onStore(c, store, [])
  // (over the writes the work makes, until it settles: the polling after it makes many more, and nothing to cut)
  const drawn = (r: Run) => { const total = Math.max(1, r.writesAtSettle || r.writes); return c.kills.map((f) => 1 + Math.floor(f * total)) }
  let limits = drawn(clean)
  let run = yield* onStore(c, store, limits, neverKill)
  for (let i = 0; i < REDRAWS && c.kills.length > 0 && run.killedAt.length === 0 && run.writes < limits[0]!; i++) {
    stats.redrawn++
    limits = drawn(run)
    run = yield* onStore(c, store, limits, neverKill)
  }
  return { ...run, cleanSettled: clean.settled }
})
const runOf = (c: CCase, store: StoreName): Effect.Effect<Run> => Effect.suspend(() => {
  const key = `${store}:${JSON.stringify(c)}`
  let t = memo.get(key)
  if (!t) {
    t = Effect.runPromise(killedRun(c, store))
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
  // (a clean run that never settled drew its kills over its polling too, and a kill that never fell tested no crash)
  if (r.cleanSettled === false) return fail(`${store}: the run without a crash never settled in 4 s, so its kills could not be drawn over its work${t}`)
  if (c.kills.length > 0 && r.killedAt.length === 0) return fail(`${store}: the kill never fell: ${c.kills.length} planned, none came before the run settled${t}`)
  const s = agrees(r.endLog, want.endLog, extra.endLog)
  if (s !== undefined) return fail(`${store}: A's ended heard ${show(r.endLog)}, the interpreter says ${show(want.endLog)}${maybe.length > 0 ? ` (and maybe ${show(extra.endLog)})` : ""}: ${s}${t}`)
  const k = agrees(r.sink, want.sink, extra.sink)
  if (k !== undefined) return fail(`${store}: the Sink heard ${show(r.sink)}, the interpreter says ${show(want.sink)}${maybe.length > 0 ? ` (and maybe ${show(extra.sink)})` : ""}: ${k}${t}`)
  return undefined
}
const closed = (_c: CCase, r: Run, store: StoreName): Failure | undefined =>
  r.open !== 0 ? fail(`${store}: A still serves ${r.open} invocation(s) after its root interrupted every one; killed after write(s) ${r.killedAt.join(", ")}${r.troubles.length > 0 ? `; troubles: ${r.troubles.join("; ")}` : ""}`) : undefined
const durable = (_c: CCase, r: Run, store: StoreName): Failure | undefined => {
  if (r.afterRestart.endLog.join("\n") !== r.endLog.join("\n")) return fail(`${store}: after a last restart A's ended reads ${show(r.afterRestart.endLog)}, before it ${show(r.endLog)}`)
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
  // (the mutant, ticket 87: a store whose kill never falls must fail (a) by its name, on each store, redraws or not: a
  // missed kill would otherwise pass as a run that tested no crash)
  const mutantCase: CCase = { progs: [{ n: 1, steps: [{ t: "many", x: 3, xs: [4] }, { t: "note", x: 1, xs: [] }] }], waits: [5], kills: [0.5] }
  for (const s of STORES) {
    const f = heard(mutantCase, yield* killedRun(mutantCase, s, true), s)
    if (f === undefined || !f.reason.includes("the kill never fell")) throw new Error(`CRASHES-MUTANT ${s}: a kill that never fell was not caught: ${f?.reason ?? "no failure"}`)
  }
  console.log("# CRASHES-MUTANT a store whose kill never falls fails (a) as the kill never fell, on SQLite and memory-durable")
  yield* property("(a) SQLite and memory-durable, the provider killed after a generated number of store writes (and again during recovery): A's ended and the Sink hear what the interpreter says, once each", cases, over(heard), { ...options, known: KNOWN })
  yield* property("(b) after the crashes, once A's root interrupts what it holds, nothing stays open", cases, over(closed), options)
  yield* property("(c) after the crashes, one more restart reads back the same", cases, over(durable), options)
  console.log(`# ${stats.cases} runs, ${stats.kills} kills (${stats.secondKills} runs killed again during recovery), ${stats.cutSubmissions} submissions cut short, ${stats.writes} store writes in all, ${stats.redrawn} kills redrawn over a run that wrote less than its clean run (ticket 87); ran in ${Date.now() - started} ms`)
}))
