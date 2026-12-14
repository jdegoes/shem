/**
 * Property suite: timer schedules (pattern TM of the bug-pattern plan,
 * decision 284: about 20 bugs were a timer edge: the setTimeout limit,
 * `Infinity`, NaN, past 2189, fractional milliseconds, ties, one clock
 * reading per input processed, the clock after slow work, zero-length loops).
 *
 * A program is a tree of durable sleeps (`Timer.Sleep`, one `Call.many`
 * slot keyed by timer): the invocation's opening turn sets the top-level
 * timers, and each timer's end sets its own children (`then`), after
 * optionally busy-waiting (`slow`, real time spent inside the turn) and
 * interrupting a sibling still pending (`cancel`). Durations are drawn from
 * 0, small whole and fractional numbers (exact ties likely), NaN, a
 * negative number, `Infinity`, 2^31 + 7 (past one setTimeout), 4e12 (past
 * many, before 2189), 1e13 (past 2189), and a day either side of the start
 * of 2189.
 *
 * The oracle is a model of when each timer ends: its due time is its
 * setting turn's time plus its duration (NaN and anything not above 0 read
 * as 0, decision 243); one past the start of 2189 never ends (the guide);
 * ties end in the order set (decisions 235, 236 and 244: "two of one time
 * end in the order they were set"); a timer its parent interrupts first
 * never ends (decision 260). The model is a priority queue over (due time,
 * order set).
 *
 * - (a) TestRuntime (its clock advanced by hand, exact): every program's
 *   ends are exactly the model's, in the model's order, including the far
 *   timers once the clock is advanced 6e12 ms; nothing is left set.
 * - (b) memory and SQLite (restarted at random points while timers are
 *   pending): every timer due within the run ends exactly once, none
 *   other does, in any order (decision 293: no order between messages,
 *   timers included); no timer ends before its due time in the model,
 *   counted from the program's start (see `onClock`: no margin). One run
 *   per case: a miss fails it, never run again.
 * - (c) `triggerAt(at)`: calls triggered from Effect code at a past time,
 *   now, soon, at one Date for two calls (a tie), 4e12 ms ahead, past 2189
 *   and at the latest Date (8.64e15), on memory, SQLite (restarted between
 *   and after) and `Http.provider` (which waits in its process, the guide
 *   says): each one due within the run lands once, the far ones do not,
 *   in any order (decision 293), and none lands before its time.
 *
 * Environment: `SHEM_PROPERTY_RUNS`, `SHEM_PROPERTY_SEED` (common.ts);
 * `SHEM_PROPERTY_SCRATCH` (SQLite's folder); `SHEM_PROPERTY_DEBUG` prints
 * each run on stderr; `SHEM_TIMERS_CASE=<case JSON>` runs one case.
 */
import { Arbitrary, Effect, Exit, Fiber, Layer, Option, Schema, Scope } from "effect"
import { mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Call, Http, Method, ShemProvider, TestRuntime, Timer } from "../../src/shem/index.js"
import type { Failure, Known } from "./common.js"
import { elementOf, fail, finish, property, runs, show, inContext } from "./common.js"
import { Coverage, dimension, product, shapePass } from "./shapes.js"
import { tempDir } from "../temp.js"

// ---------------------------------------------------------------- programs

/** A duration, as a token (NaN and Infinity have no JSON): the actor reads it with `millisOf`. */
type Tok = string
interface TSpec { readonly k: string; readonly d: Tok; readonly slow: number; readonly cancel?: string; readonly then: ReadonlyArray<TSpec> }
interface Prog { readonly n: number; readonly timers: ReadonlyArray<TSpec> }
type Item = { readonly s: "go"; readonly prog: Prog } | { readonly s: "wait"; readonly ms: number } | { readonly s: "restart" }
interface Case { readonly script: ReadonlyArray<Item> }

/** The start of 2189: no timer due then or later is ever set (host.ts `LAST_TIMER`). */
const LAST = Date.UTC(2189, 0, 1)
const DAY = 864e5
/** What a token means, in milliseconds. */
// (the edges from the program's start on the wall clock, `t0`, given with it: read in a handler, the clock would
// differ between turns run at one test-clock time)
const millisOf = (d: Tok, t0: number): number =>
  d === "nan" ? NaN : d === "neg" ? -7 : d === "inf" ? Infinity : d === "big" ? 2 ** 31 + 7 : d === "far" ? 4e12 : d === "past" ? 1e13
    : d === "edge-" ? LAST - t0 - DAY : d === "edge+" ? LAST - t0 + DAY : Number(d)

const SpecS: Schema.Codec<TSpec> = Schema.Struct({ k: Schema.String, d: Schema.String, slow: Schema.Number, cancel: Schema.optionalKey(Schema.String), then: Schema.Array(Schema.suspend((): Schema.Codec<TSpec> => SpecS)) }) as never
const GoArg = Schema.Struct({ n: Schema.Number, timers: Schema.Array(SpecS), expect: Schema.Number, t0: Schema.Number, run: Schema.String })
type GoArgT = { readonly n: number; readonly timers: ReadonlyArray<TSpec>; readonly expect: number; readonly t0: number; readonly run: string }

// ---------------------------------------------------------------- the actors

/**
 * When each turn that set or heard a timer first ran, on the wall clock, by run: handlers are pure and the engine
 * may run one more than once for a turn (the guide), so the time a handler reads is kept from its first run only,
 * outside the state (the test clock's on TestRuntime is not read).
 */
const firstSeen = new Map<string, number>()
const seenAt = (key: string, now: number) => { if (!firstSeen.has(key)) firstSeen.set(key, now) }
/** An end heard: the timer, when its setting turn began, and when it ended (filled in from `firstSeen`). */
interface Heard { readonly k: string; readonly set: number; readonly end: number }
const HeardS = Schema.Struct({ k: Schema.String, set: Schema.Number, end: Schema.Number })
const GoState = Schema.Struct({
  n: Schema.Number, expect: Schema.Number, t0: Schema.Number, run: Schema.String,
  // each pending timer's spec and its setting time
  pending: Schema.Record(Schema.String, Schema.Struct({ spec: SpecS, set: Schema.Number })),
  heard: Schema.Array(HeardS),
  first: Schema.Array(SpecS)
})
type GoSt = { n: number; expect: number; t0: number; run: string; pending: Record<string, { spec: TSpec; set: number }>; heard: ReadonlyArray<Heard>; first: ReadonlyArray<TSpec> }
const T = Actor.define("tmrs", {
  methods: {
    go: { argument: GoArg, result: Schema.String },
    status: { result: Schema.Struct({ endLog: Schema.Number, open: Schema.Number }) },
    stopAll: { result: Schema.Number },
    log: { result: Schema.Array(Schema.String) }
  }
})
/** Set these timers (in this turn, so with one clock reading). */
const setAll = (ctx: any, st: GoSt, specs: ReadonlyArray<TSpec>, now: number): { pending: GoSt["pending"]; out: Array<unknown> } => {
  const pending = { ...st.pending }
  const out: Array<unknown> = []
  for (const s of specs) { seenAt(`${st.run}:set:${s.k}`, now); pending[s.k] = { spec: s, set: now }; out.push(ctx.request.s({ millis: millisOf(s.d, st.t0) }, { key: s.k })) }
  return { pending, out }
}
const busy = (ms: number) => { const until = Date.now() + ms; while (Date.now() < until) { /* real time inside the turn */ } }
const go = (Method.implement(T.methods.go) as any)({
  state: GoState,
  calls: { s: Call.many(Timer.Sleep) },
  on: {
    start: (ctx: any) => {
      const now = Date.now()
      const a = ctx.argument as GoArgT
      const st: GoSt = { n: a.n, expect: a.expect, t0: a.t0, run: a.run, pending: {}, heard: [], first: a.timers }
      const { pending, out } = setAll(ctx, st, st.first, now)
      // (nothing to wait for: no timer that ends)
      if (st.expect === 0) out.push(ctx.succeed(JSON.stringify({ n: st.n, heard: [] })))
      return { state: { ...st, pending, first: [] }, do: out }
    },
    response: {
      s: (ctx: any) => {
        const now = Date.now()
        const st = ctx.state as GoSt
        const k = String(ctx.key)
        const p = st.pending[k]
        if (p === undefined) return { state: { ...st, heard: [...st.heard, { k: `?${k}`, set: 0, end: now }] } }
        seenAt(`${st.run}:end:${k}`, now)
        const { [k]: _gone, ...rest } = st.pending
        const heard = [...st.heard, { k, set: p.set, end: now }]
        if (p.spec.slow > 0) busy(p.spec.slow)
        const out: Array<unknown> = []
        let pending: GoSt["pending"] = rest
        if (p.spec.cancel !== undefined && pending[p.spec.cancel] !== undefined) {
          const h = (ctx.calls.s as Record<string, unknown> | undefined)?.[p.spec.cancel]
          if (h !== undefined) out.push(ctx.interrupt(h))
          const { [p.spec.cancel]: _c, ...left } = pending
          pending = left
        }
        const set = setAll(ctx, { ...st, pending }, p.spec.then, now)
        out.push(...set.out)
        if (heard.length >= st.expect) out.push(ctx.succeed(JSON.stringify({ n: st.n, heard })))
        return { state: { ...st, pending: set.pending, heard }, do: out }
      }
    }
  }
})
const tmrs = (Actor.implement(T) as any)({
  state: Schema.Struct({ endLog: Schema.Array(Schema.String) }),
  methods: {
    go,
    status: ({ state, serving, succeed }: any) => [succeed({ endLog: state.endLog.length, open: Object.keys(serving.go).length })],
    stopAll: ({ serving, interrupt, succeed }: any) => [...Object.values(serving.go).map((h) => interrupt(h)), succeed(Object.keys(serving.go).length)],
    log: ({ state, succeed }: any) => [succeed(state.endLog)]
  },
  on: {
    start: () => ({ state: { endLog: [] } }),
    ended: { go: ({ state, outcome }: any) => ({ state: { endLog: [...state.endLog, Exit.isSuccess(outcome) ? String(outcome.value) : Exit.hasInterrupts(outcome) ? "interrupted" : `error ${String(Option.getOrUndefined(Exit.findErrorOption(outcome)))}`] } }) }
  }
})

/** The target of calls triggered at a time: it notes each label, with when it landed. */
const M = Actor.define("tmrsmark", { methods: { mark: { argument: { label: Schema.String } }, log: { result: Schema.Array(Schema.Struct({ label: Schema.String, at: Schema.Number })) } } })
const mark = (Actor.implement(M) as any)({
  state: Schema.Array(Schema.Struct({ label: Schema.String, at: Schema.Number })), on: { start: () => ({ state: [] }) },
  methods: { mark: ({ state, argument }: any) => ({ state: [...state, { label: argument.label, at: Date.now() }] }), log: ({ state, succeed }: any) => [succeed(state)] }
})

// ---------------------------------------------------------------- the model

interface Ends { readonly k: string; readonly e: number; readonly seq: number; readonly setAt: number; readonly group: string; readonly dur: number }
/**
 * When each timer of a program ends, in order: (due time, order set), a timer's due time its setting turn's
 * time plus its duration, not above 0 read as 0, none at or past the start of 2189 (`t0`: the program's start on
 * the wall clock); `horizon`: ends after it are left out (still pending when a run on the wall clock stops).
 */
const model = (p: Prog, horizon: number, t0: number): ReadonlyArray<Ends> => {
  const q: Array<{ s: TSpec; e: number; seq: number; setAt: number; group: string; dur: number }> = []
  let seq = 0
  const set = (specs: ReadonlyArray<TSpec>, at: number, group: string) => {
    for (const s of specs) {
      const m = millisOf(s.d, t0)
      const dur = m > 0 ? m : 0
      // (the cap is on the wall clock: the program's start plus the setting turn's time plus the duration)
      if (!(t0 + at + dur < LAST)) { seq++; continue }
      q.push({ s, e: at + dur, seq: seq++, setAt: at, group, dur })
    }
  }
  set(p.timers, 0, "root")
  const out: Array<Ends> = []
  for (;;) {
    let best = -1
    for (let i = 0; i < q.length; i++) if (best < 0 || q[i]!.e < q[best]!.e || (q[i]!.e === q[best]!.e && q[i]!.seq < q[best]!.seq)) best = i
    if (best < 0) break
    const x = q.splice(best, 1)[0]!
    if (x.e > horizon) break
    out.push({ k: x.s.k, e: x.e, seq: x.seq, setAt: x.setAt, group: x.group, dur: x.dur })
    if (x.s.cancel !== undefined) { const j = q.findIndex((y) => y.s.k === x.s.cancel); if (j >= 0) q.splice(j, 1) }
    set(x.s.then, x.e, x.s.k)
  }
  return out
}
/** Ends within a run on the wall clock: none of the far timers (2^31 + 7 ms and later). */
const WINDOW = 1e6

// ---------------------------------------------------------------- generating (a seeded PRNG: the case is data)

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const ORDINARY = ["0", "0", "1", "2", "3", "3", "5", "5", "8", "13", "20", "20", "40", "0.5", "1.5", "2.25", "7.75"]
const SPECIAL = ["nan", "neg", "inf", "big", "far", "past", "edge-", "edge+"]
/** Never within a run on the wall clock (or never at all). */
const farTok = (d: Tok) => ["inf", "big", "far", "past", "edge-", "edge+"].includes(d)
const effective = (d: Tok) => farTok(d) ? Infinity : Math.max(0, Number.isNaN(Number(d)) ? 0 : Number(d))
const generate = (seed: number): Case => {
  const r = rng(seed)
  const n = (k: number) => Math.floor(r() * k)
  const pick = <X>(xs: ReadonlyArray<X>): X => xs[n(xs.length)]!
  const progs: Array<Prog> = []
  const count = 1 + n(3)
  for (let i = 0; i < count; i++) {
    let next = 0
    const level = (depth: number): Array<TSpec> => {
      const len = depth === 0 ? 1 + n(5) : n(depth > 2 ? 1 : 3)
      const xs: Array<{ k: string; d: Tok; slow: number; then: Array<TSpec>; cancel?: string }> = []
      for (let j = 0; j < len; j++) {
        const d = r() < 0.2 ? pick(SPECIAL) : pick(ORDINARY)
        // (ties: often the same as a sibling)
        const tied = xs.length > 0 && r() < 0.3 ? xs[n(xs.length)]!.d : d
        xs.push({ k: `p${i + 1}t${next++}`, d: tied, slow: r() < 0.15 ? 2 + n(12) : 0, then: [] })
      }
      for (const x of xs) if (!farTok(x.d) && r() < 0.5) x.then = level(depth + 1)
      // (a cancel: a sibling that ends later by 40 ms or more, or never, or a tie set after it, so that it is still pending on every clock)
      for (const x of xs) {
        if (farTok(x.d) || r() >= 0.25) continue
        const ex = effective(x.d)
        const targets = xs.filter((y) => y !== x && (effective(y.d) >= ex + 40 || (y.d === x.d && xs.indexOf(y) > xs.indexOf(x)) || (effective(y.d) === ex && effective(y.d) === Infinity)))
        if (targets.length > 0) x.cancel = pick(targets).k
      }
      return xs
    }
    progs.push({ n: i + 1, timers: level(0) })
  }
  const script: Array<Item> = []
  for (const prog of progs) {
    script.push({ s: "go", prog })
    const extra = n(3)
    for (let k = 0; k < extra; k++) script.push(r() < 0.5 ? { s: "wait", ms: n(30) } : { s: "restart" })
  }
  const tail = n(4)
  for (let k = 0; k < tail; k++) script.push(r() < 0.5 ? { s: "wait", ms: n(40) } : { s: "restart" })
  return { script }
}
const bytes4 = Arbitrary.array(elementOf(Array.from({ length: 256 }, (_, i) => i)), { minLength: 4, maxLength: 4 })
const seedOf = (bs: ReadonlyArray<number>) => ((bs[0]! << 24) | (bs[1]! << 16) | (bs[2]! << 8) | bs[3]!) >>> 0
const cases: Arbitrary.Arbitrary<Case> = Arbitrary.map(bytes4, (bs) => generate(seedOf(bs)))
/** Whether a timer cancels a sibling of the same duration (the two tie). */
const tiedCancel = (specs: ReadonlyArray<TSpec>): boolean => specs.some((s) => (s.cancel !== undefined && specs.some((t) => t.k === s.cancel && effective(t.d) === effective(s.d))) || tiedCancel(s.then))
const keysOf = (specs: ReadonlyArray<TSpec>): Array<string> => specs.flatMap((s) => [s.k, ...keysOf(s.then)])
const progsOf = (c: Case): ReadonlyArray<Prog> => c.script.flatMap((i) => i.s === "go" ? [i.prog] : [])
const showSpec = (s: TSpec): string => `${s.k}:${s.d}${s.slow > 0 ? `~${s.slow}` : ""}${s.cancel ? `!${s.cancel}` : ""}${s.then.length > 0 ? `(${s.then.map(showSpec).join(" ")})` : ""}`
const showCase = (c: Case) => `${c.script.map((i) => i.s === "go" ? `go#${i.prog.n}[${i.prog.timers.map(showSpec).join(" ")}]` : i.s === "wait" ? `wait ${i.ms}` : "restart").join(", ")}\n    as JSON: ${JSON.stringify(c)}`
/** Simpler cases: an item fewer, a timer fewer (its children with it), no slowness, no cancel. */
const shrinkCase = (c: Case): ReadonlyArray<Case> => {
  const out: Array<Case> = []
  c.script.forEach((it, i) => { if (it.s !== "go" || progsOf(c).length > 1) out.push({ script: [...c.script.slice(0, i), ...c.script.slice(i + 1)] }) })
  const variants = (specs: ReadonlyArray<TSpec>): Array<ReadonlyArray<TSpec>> => {
    const vs: Array<ReadonlyArray<TSpec>> = []
    specs.forEach((s, j) => {
      const drop = [...specs.slice(0, j), ...specs.slice(j + 1)]
      // (a cancel naming the dropped timer goes with it)
      vs.push(drop.map((x) => x.cancel === s.k ? (({ cancel: _c, ...y }) => y)(x) : x))
      if (s.slow > 0) vs.push(specs.map((x, m) => m === j ? { ...x, slow: 0 } : x))
      if (s.cancel !== undefined) vs.push(specs.map((x, m) => m === j ? (({ cancel: _c, ...y }) => y)(x) : x))
      if (s.then.length > 0) for (const t of variants(s.then)) vs.push(specs.map((x, m) => m === j ? { ...x, then: t } : x))
    })
    return vs
  }
  c.script.forEach((it, i) => {
    if (it.s !== "go") return
    for (const timers of variants(it.prog.timers)) if (timers.length > 0) out.push({ script: c.script.map((x, k) => k === i ? { s: "go", prog: { n: it.prog.n, timers } } : x) })
  })
  return out
}

// ---------------------------------------------------------------- running a case

interface Run {
  /** Each program's ends heard, by program (the outcome ended heard, parsed), or why there is none. */
  readonly heard: ReadonlyMap<number, ReadonlyArray<Heard> | string>
  /** When each program was started, by program: the wall clock read before its `go` was sent (and its `t0`). */
  readonly started?: ReadonlyMap<number, number>
  readonly open: number
  readonly timers?: number
  readonly troubles: ReadonlyArray<string>
}
const quiet = <X, E>(body: Effect.Effect<X, E>): Effect.Effect<X, E> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  const keep = () => {}
  console.log = keep; console.error = keep; console.warn = keep; console.info = keep
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
/** The outcomes ended heard, by program (each one's log holds its program's keys). */
const byProgram = (endLog: ReadonlyArray<string>, progs: ReadonlyArray<Prog>): Map<number, ReadonlyArray<Heard> | string> => {
  const m = new Map<number, ReadonlyArray<Heard> | string>()
  for (const s of endLog) {
    let h: ReadonlyArray<Heard> | undefined, n = NaN
    try { const o = JSON.parse(s) as { n: number; heard: ReadonlyArray<Heard> }; h = o.heard; n = o.n } catch { /* not a log */ }
    const run = runIds.get(n)
    if (h) h = h.map((x) => ({ k: x.k, set: firstSeen.get(`${run}:set:${x.k}`) ?? x.set, end: firstSeen.get(`${run}:end:${x.k}`) ?? x.end }))
    if (h && Number.isFinite(n)) m.set(n, m.has(n) ? `heard ended twice: ${show(m.get(n))} and ${s}` : h)
    else m.set(-1 - m.size, `heard ended ${s}`)
  }
  for (const p of progs) if (!m.has(p.n)) m.set(p.n, "never heard ended")
  return m
}
let runs_ = 0
const runIds = new Map<number, string>()
/** A fresh run id for program `n` (its turns' first times are kept under it). */
const runId = (n: number) => { const id = `r${++runs_}`; runIds.set(n, id); return id }
const expectOf = (p: Prog, horizon: number) => model(p, horizon, Date.now()).length
/** memory, or SQLite (restarted by the script). */
const onLayer = (c: Case, sqlite: boolean): Effect.Effect<Run> => quiet(Effect.gen(function* () {
  const dir = sqlite ? tempDir(join(scratch, "shem-timers-")) : undefined
  const platform = (): Layer.Layer<ShemProvider.ShemProvider> => sqlite ? ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(join(dir!, "shem.db")))) as never : ShemProvider.memory
  let scope = yield* Scope.make()
  const build = () => Layer.buildWithScope((ShemProvider.host as any)(tmrs).pipe(Layer.provideMerge(platform())) as unknown as Layer.Layer<never>, scope)
  let ctx = yield* build()
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const ct = () => Effect.succeed(inContext(Actor.client(T)(), inCtx)) as Effect.Effect<any, unknown>
  const troubles: Array<string> = []
  const safe = <X>(e: Effect.Effect<X, unknown>, otherwise: X, what: string): Effect.Effect<X> => Effect.map(Effect.exit(Effect.timeout(e, "3 seconds")), (x) => {
    if (Exit.isSuccess(x)) return x.value
    troubles.push(`${what} ended ${String(x.cause).split("\n")[0]!.slice(0, 200)}`)
    return otherwise
  })
  const started = new Map<number, number>()
  const body = Effect.gen(function* () {
    for (const it of c.script) {
      if (it.s === "go") yield* safe(Effect.flatMap(ct(), (x) => { const t0 = Date.now(); started.set(it.prog.n, t0); return x.go.trigger({ ...it.prog, expect: expectOf(it.prog, WINDOW), t0, run: runId(it.prog.n) }) }), undefined, `go#${it.prog.n}`)
      else if (it.s === "wait") yield* Effect.sleep(it.ms)
      else if (sqlite) { stats.restarts++; yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() }
    }
    const progs = progsOf(c)
    for (let t = 0; t < 3000; t += 10) {
      const st = yield* safe(Effect.flatMap(ct(), (x) => inCtx(x.status())), { endLog: -1, open: -1 }, "status")
      if (st.endLog >= progs.length) break
      yield* Effect.sleep(10)
    }
    // (a little longer: anything heard twice, or late, shows)
    yield* Effect.sleep(20)
    yield* safe(Effect.flatMap(ct(), (x) => inCtx(x.stopAll())), 0, "stopAll")
    let open = -1
    for (let t = 0; t < 2000; t += 10) { open = (yield* safe(Effect.flatMap(ct(), (x) => inCtx(x.status())), { endLog: -1, open: -1 }, "status")).open; if (open === 0) break; yield* Effect.sleep(10) }
    const endLog = yield* safe(Effect.flatMap(ct(), (x) => inCtx(x.log())), ["<log failed>"], "log") as Effect.Effect<ReadonlyArray<string>>
    return { heard: byProgram(endLog, progs), started, open, troubles } satisfies Run
  })
  return yield* Effect.ensuring(body, Effect.suspend(() => Effect.andThen(Scope.close(scope, Exit.void), Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) }))))
}))
/** TestRuntime: its clock advanced by hand (waits advance it; restarts are not offered). */
const onTestRuntime = (c: Case): Effect.Effect<Run> => quiet(Effect.gen(function* () {
  const rt = new TestRuntime().register(tmrs)
  const ca = Actor.methodClient(T)(rt.messageClient(T, Actor.idFor(T)())) as any
  const troubles: Array<string> = []
  for (const it of c.script) {
    if (it.s === "go") { rt.invoke(Actor.idFor(T)(), T.methods.go as never, { ...it.prog, expect: expectOf(it.prog, Infinity), t0: Date.now(), run: runId(it.prog.n) } as never); rt.run() }
    else if (it.s === "wait") rt.advance(it.ms)
  }
  rt.advance(WINDOW)
  rt.advance(6e12)
  const call = <X>(e: Effect.Effect<X, unknown>, otherwise: X, what: string) => Effect.gen(function* () {
    const f = Effect.runFork(e)
    rt.run()
    const x = yield* Fiber.await(f)
    if (Exit.isSuccess(x)) return x.value
    troubles.push(`${what} ended ${String(x.cause).split("\n")[0]}`)
    return otherwise
  })
  yield* call(ca.stopAll(), 0, "stopAll")
  const st = yield* call(ca.status(), { endLog: -1, open: -1 }, "status") as Effect.Effect<{ open: number }>
  const endLog = yield* call(ca.log(), ["<log failed>"], "log") as Effect.Effect<ReadonlyArray<string>>
  return { heard: byProgram(endLog, progsOf(c)), open: st.open, timers: rt.timers.size, troubles }
}))

const stats = { restarts: 0, cases: 0, timers: 0, special: 0, ties: 0, cancels: 0, slow: 0, triggerAts: 0 }
type ProviderName = "TestRuntime" | "memory" | "SQLite"
const memo = new Map<string, Promise<Run>>()
const runOf = (c: Case, p: ProviderName): Effect.Effect<Run> => Effect.suspend(() => {
  const key = `${p}:${JSON.stringify(c)}`
  let t = memo.get(key)
  if (!t) {
    t = Effect.runPromise(p === "TestRuntime" ? onTestRuntime(c) : onLayer(c, p === "SQLite"))
    memo.set(key, t)
    if (memo.size > 400) memo.delete(memo.keys().next().value!)
  }
  if (process.env.SHEM_PROPERTY_DEBUG) t.then((x) => console.error(`# ${p}: ${showCase(c)}\n# ${show(x)}`))
  return Effect.promise(() => t!)
})

// ---------------------------------------------------------------- the checks

const describe = (r: Run) => `${r.troubles.length > 0 ? `; troubles: ${r.troubles.join("; ")}` : ""}`
/** (a) exact, on TestRuntime. */
const exact = (c: Case, r: Run): Failure | undefined => {
  for (const p of progsOf(c)) {
    const want = model(p, Infinity, Date.now()).map((e) => e.k)
    const got = r.heard.get(p.n)
    if (typeof got === "string") return fail(`TestRuntime: program ${p.n} ${got}; the model ends ${show(want)}${describe(r)}`)
    const keys = (got ?? []).map((h) => h.k)
    if (keys.join(" ") !== want.join(" ")) return fail(`TestRuntime: program ${p.n} heard ${show(keys)}, the model says ${show(want)}${describe(r)}`)
  }
  for (const [n, v] of r.heard) if (n < 0) return fail(`TestRuntime: ${v}`)
  if (r.open !== 0) return fail(`TestRuntime: ${r.open} invocation(s) still open after stopAll${describe(r)}`)
  if (r.timers !== 0) return fail(`TestRuntime: ${r.timers} timer(s) still set once every invocation ended`)
  return undefined
}
/**
 * (b) on the wall clock: once each, in any order, never early.
 *
 * Early is judged with no margin, against the earliest each timer may end: its due time in the model counted from
 * the program's start (`started`, read before its `go` was sent). A timer is due at its setting turn's time plus
 * its duration, the turn's time a clock reading made as the turn began (memory and SQLite: the delivery burst's,
 * read when the burst began and again after anything in it that took real time, internal/local.ts `run`). The
 * program's first turn begins after its `go` was sent, so after `started`; a turn that hears a timer end begins
 * once the timer fired, so at or after its due time; so every setting turn's time is at least the model's, and a
 * timer heard before `started` plus its model due time ended early. (Not the time the setting turn's handler read:
 * that is later than the turn's clock reading by however long the turn took to reach it, which a loaded machine
 * makes as long as it likes; adversarial passes 78 and 79 check the burst's clock itself.)
 */
const onClock = (p: ProviderName, c: Case) => (r: Run): Failure | undefined => {
  for (const prog of progsOf(c)) {
    const t0 = r.started?.get(prog.n)
    const want = model(prog, WINDOW, t0 ?? Date.now())
    const got = r.heard.get(prog.n)
    // (a timer that cancels a sibling of the same duration: which ends first is not ordered, decision 293, so
    // what the program hears, and whether it hears as many ends as it waits for, is not either: only that it hears
    // no timer twice and none it never set)
    if (tiedCancel(prog.timers)) {
      if (typeof got === "string") continue
      const ks = (got ?? []).map((h) => h.k)
      if (new Set(ks).size !== ks.length || ks.some((k) => !keysOf(prog.timers).includes(k))) return fail(`${p}: program ${prog.n} heard ${show(ks)}${describe(r)}`)
      continue
    }
    if (typeof got === "string") return fail(`${p}: program ${prog.n} ${got}; the model ends ${show(want.map((e) => e.k))}${describe(r)}`)
    const keys = (got ?? []).map((h) => h.k)
    const sortedGot = [...keys].sort().join(" "), sortedWant = want.map((e) => e.k).sort().join(" ")
    if (sortedGot !== sortedWant) return fail(`${p}: program ${prog.n} heard ${show(keys)}, the model ends ${show(want.map((e) => e.k))} (once each)${describe(r)}`)
    for (const h of got ?? []) {
      const w = want.find((e) => e.k === h.k)!
      if (t0 !== undefined && h.end < t0 + w.e) return fail(`${p}: program ${prog.n}'s ${h.k} ended ${h.end - t0} ms after the program was started, ${t0 + w.e - h.end} ms before the earliest it may (its due time, ${w.e} ms from the start)${describe(r)}`)
    }
  }
  for (const [n, v] of r.heard) if (n < 0) return fail(`${p}: ${v}`)
  if (r.open !== 0) return fail(`${p}: ${r.open} invocation(s) still open after stopAll${describe(r)}`)
  return undefined
}
const KNOWN_TIMERS: ReadonlyArray<Known> = []
const exactCheck = (c: Case) => Effect.map(runOf(c, "TestRuntime"), (r) => { tally(c); return exact(c, r) })
/** A wall-clock check: one run, judged as it went (a miss fails the case). */
const clockCheck = (p: ProviderName) => (c: Case) => Effect.map(runOf(c, p), onClock(p, c))
const tallied = new Set<string>()
const tally = (c: Case) => {
  const key = JSON.stringify(c)
  if (tallied.has(key)) return
  tallied.add(key)
  stats.cases++
  const walk = (specs: ReadonlyArray<TSpec>) => {
    const ds = specs.map((s) => s.d)
    stats.ties += ds.filter((d, i) => ds.indexOf(d) !== i).length
    for (const s of specs) { stats.timers++; if (SPECIAL.includes(s.d)) stats.special++; if (s.cancel) stats.cancels++; if (s.slow > 0) stats.slow++; walk(s.then) }
  }
  for (const p of progsOf(c)) walk(p.timers)
}

// ---------------------------------------------------------------- (c) triggerAt(at)

type When = "past" | "now" | "soon" | "tie" | "far" | "past2189" | "max" | "trigger"
interface SOp { readonly when: When; readonly ms: number }
type SItem = { readonly s: "op"; readonly op: SOp } | { readonly s: "wait"; readonly ms: number } | { readonly s: "restart" }
interface SCase { readonly script: ReadonlyArray<SItem> }
const genS = (seed: number): SCase => {
  const r = rng(seed)
  const n = (k: number) => Math.floor(r() * k)
  const whens: ReadonlyArray<When> = ["past", "now", "soon", "soon", "soon", "tie", "tie", "far", "past2189", "max", "trigger"]
  const script: Array<SItem> = []
  const len = 1 + n(7)
  for (let i = 0; i < len; i++) {
    script.push({ s: "op", op: { when: whens[n(whens.length)]!, ms: [0, 1, 5, 10, 20, 40, 60][n(7)]! } })
    if (r() < 0.3) script.push(r() < 0.6 ? { s: "wait", ms: n(30) } : { s: "restart" })
  }
  if (r() < 0.5) script.push({ s: "restart" })
  return { script }
}
const scases: Arbitrary.Arbitrary<SCase> = Arbitrary.map(bytes4, (bs) => genS(seedOf(bs)))
const showS = (c: SCase) => c.script.map((i) => i.s === "op" ? `${i.op.when}${["soon", "tie"].includes(i.op.when) ? ` ${i.op.ms}` : ""}` : i.s === "wait" ? `wait ${i.ms}` : "restart").join(", ")
const shrinkS = (c: SCase): ReadonlyArray<SCase> => c.script.map((_, i) => ({ script: [...c.script.slice(0, i), ...c.script.slice(i + 1)] })).filter((x) => x.script.some((i) => i.s === "op"))
interface Planned { readonly label: string; readonly due: number | undefined; readonly at: number | undefined; readonly issued: number; readonly returned: number; readonly tieOf?: string }
interface SRun { readonly planned: ReadonlyArray<Planned>; readonly landed: ReadonlyArray<{ label: string; at: number }>; readonly troubles: ReadonlyArray<string> }
type SProvider = "memory" | "SQLite" | "Http.provider"
const onSchedule = (c: SCase, p: SProvider): Effect.Effect<SRun> => quiet(Effect.gen(function* () {
  const dir = p === "SQLite" ? tempDir(join(scratch, "shem-timers-s-")) : undefined
  const platform = (): Layer.Layer<ShemProvider.ShemProvider> => p === "SQLite" ? ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(join(dir!, "shem.db")))) as never : ShemProvider.memory
  let scope = yield* Scope.make()
  const server = () => (ShemProvider.host as any)(mark).pipe(Layer.provideMerge(platform())) as Layer.Layer<never>
  const build = () => p !== "Http.provider" ? Layer.buildWithScope(server(), scope) : Effect.gen(function* () {
    const sctx = yield* Layer.buildWithScope(server(), scope)
    const handle = yield* Effect.provide(Http.handler(M) as Effect.Effect<(r: Request) => Promise<Response>, never, any>, sctx) as Effect.Effect<(r: Request) => Promise<Response>>
    return yield* Layer.buildWithScope((ShemProvider.remote as any)({ actors: [M] }).pipe(Layer.provideMerge(Http.provider("http://shem.test", { fetch: ((input: string, init: RequestInit) => handle(new Request(input, init))) as never }))) as unknown as Layer.Layer<never>, scope)
  })
  let ctx = yield* build()
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const troubles: Array<string> = []
  const planned: Array<Planned> = []
  let i = 0
  const body = Effect.gen(function* () {
    for (const it of c.script) {
      if (it.s === "wait") { yield* Effect.sleep(it.ms); continue }
      if (it.s === "restart") { if (p === "SQLite") { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() } continue }
      const now = Date.now()
      const at = (w: When, ms: number): Date | undefined => w === "past" ? new Date(now - 5000) : w === "now" ? new Date(now) : w === "soon" || w === "tie" ? new Date(now + ms)
        : w === "far" ? new Date(now + 4e12) : w === "past2189" ? new Date(Date.UTC(2200, 0, 1)) : w === "max" ? new Date(8.64e15) : undefined
      const date = at(it.op.when, it.op.ms)
      const labels = it.op.when === "tie" ? [`s${i}a`, `s${i}b`] : [`s${i}`]
      i++
      for (const label of labels) {
        stats.triggerAts++
        const issued = Date.now()
        const r = yield* Effect.exit(Effect.timeout(Effect.suspend(() => { const m: any = Actor.client(M)(); return inCtx(date === undefined ? m.mark.trigger({ label }) : m.mark.triggerAt(date, { label })) }), "3 seconds"))
        if (Exit.isFailure(r)) troubles.push(`${label} (${it.op.when}) was refused: ${String(r.cause).split("\n")[0]}`)
        const due = date === undefined ? issued : date.getTime() > 1e14 || date.getTime() - now > WINDOW ? undefined : Math.max(issued, date.getTime())
        planned.push({ label, due, at: date?.getTime(), issued, returned: Date.now(), ...(it.op.when === "tie" && labels.length === 2 && label.endsWith("b") ? { tieOf: labels[0]! } : {}) })
      }
    }
    const last = Math.max(0, ...planned.map((x) => x.due ?? 0))
    for (let t = 0; t < 3000; t += 10) {
      const got = yield* Effect.exit(Effect.timeout(inCtx(Actor.client(M)().log()), "3 seconds"))
      if (Exit.isSuccess(got) && (got.value as ReadonlyArray<unknown>).length >= planned.filter((x) => x.due !== undefined).length && Date.now() > last) break
      yield* Effect.sleep(10)
    }
    yield* Effect.sleep(30)
    if (p === "SQLite") { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() }
    const landed = yield* Effect.exit(Effect.timeout(inCtx(Actor.client(M)().log()), "3 seconds"))
    if (Exit.isFailure(landed)) troubles.push(`log ended ${String(landed.cause).split("\n")[0]}`)
    return { planned, landed: Exit.isSuccess(landed) ? landed.value as ReadonlyArray<{ label: string; at: number }> : [], troubles } satisfies SRun
  })
  return yield* Effect.ensuring(body, Effect.suspend(() => Effect.andThen(Scope.close(scope, Exit.void), Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) }))))
}))
const triggeredAt = (p: SProvider) => (r: SRun): Failure | undefined => {
  const t = r.troubles.length > 0 ? `; troubles: ${r.troubles.join("; ")}` : ""
  const labels = r.landed.map((x) => x.label)
  const want = r.planned.filter((x) => x.due !== undefined)
  for (const x of r.planned) {
    const n = labels.filter((l) => l === x.label).length
    if (x.due === undefined && n > 0) return fail(`${p}: ${x.label}, triggered for beyond the run, landed (${show(labels)})${t}`)
    if (x.due !== undefined && n !== 1) return fail(`${p}: ${x.label} landed ${n} times (${show(labels)}), once expected${t}`)
  }
  // (no margin: a call lands in a turn begun once it was due, its time or its triggering, whichever is later, and
  // `at` is read in that turn's handler, later still)
  for (const x of r.landed) {
    const w = want.find((y) => y.label === x.label)
    if (w && x.at < w.due!) return fail(`${p}: ${x.label} landed ${w.due! - x.at} ms before its time${t}`)
  }
  return undefined
}
const KNOWN_SCHEDULE: ReadonlyArray<Known> = []
const smemo = new Map<string, Promise<SRun>>()
const srunOf = (c: SCase, p: SProvider): Effect.Effect<SRun> => Effect.suspend(() => {
  const key = `${p}:${JSON.stringify(c)}`
  let t = smemo.get(key)
  if (!t) { t = Effect.runPromise(onSchedule(c, p)); smemo.set(key, t); if (smemo.size > 300) smemo.delete(smemo.keys().next().value!) }
  if (process.env.SHEM_PROPERTY_DEBUG) t.then((x) => console.error(`# ${p}: ${showS(c)}\n# ${show(x)}`))
  return Effect.promise(() => t!)
})
const triggerAtCheck = (c: SCase) => Effect.gen(function* () {
  for (const p of ["memory", "SQLite", "Http.provider"] as const) {
    const f = triggeredAt(p)(yield* srunOf(c, p))
    if (f !== undefined) return f
  }
  return undefined
})

// ---------------------------------------------------------------- the suite

const one = process.env.SHEM_TIMERS_CASE
const RUNS = runs(25)
const options = { runs: RUNS, maxShrinks: 0, display: showCase, shrink: shrinkCase, limit: "900 seconds", known: KNOWN_TIMERS }
const started = Date.now()
if (one !== undefined) Effect.runPromise(Effect.gen(function* () {
  const c = JSON.parse(one) as Case
  console.log(showCase(c))
  for (const p of progsOf(c)) console.log(`# the model, program ${p.n}: ${show(model(p, Infinity, Date.now()).map((e) => `${e.k}@${e.e}`))}`)
  for (const p of ["TestRuntime", "memory", "SQLite"] as const) console.log(`# ${p}: ${show(yield* runOf(c, p))}`)
  console.log(`(a): ${show(yield* exactCheck(c))}`)
  for (const p of ["memory", "SQLite"] as const) console.log(`(b) ${p}: ${show(yield* clockCheck(p)(c))}`)
})).then(() => process.exit(0))
else finish(Effect.gen(function* () {
  yield* property("(a) TestRuntime: each program's timers end exactly as the model says (due time, then the order set; NaN and non-positive as 0; past 2189 never), and none is left set", cases, exactCheck, options)
  // (decision 289: every duration token × how the timer stands among its siblings, exact on TestRuntime, beside the random programs)
  {
    const dims = [dimension("duration", [...new Set([...ORDINARY, ...SPECIAL])]), dimension("relation", ["alone", "tied with a sibling", "cancels a sibling", "slow", "with a child"] as const)]
    const caseOf = (row: Record<string, string>): Case => {
      const d = row["duration"]!
      const x: TSpec = { k: "p1t0", d, slow: row["relation"] === "slow" ? 3 : 0, then: row["relation"] === "with a child" ? [{ k: "p1t2", d: "1", slow: 0, then: [] }] : [],
        ...(row["relation"] === "cancels a sibling" ? { cancel: "p1t1" } : {}) }
      const sibling: ReadonlyArray<TSpec> = row["relation"] === "tied with a sibling" ? [{ k: "p1t1", d, slow: 0, then: [] }] : row["relation"] === "cancels a sibling" ? [{ k: "p1t1", d: "past", slow: 0, then: [] }] : []
      return { script: [{ s: "go", prog: { n: 1, timers: [x, ...sibling] } }] }
    }
    const coverage = new Coverage("timers", dims)
    yield* shapePass("(a) TestRuntime: each program's timers end exactly as the model says (due time, then the order set; NaN and non-positive as 0; past 2189 never), and none is left set", coverage, product(dims), caseOf, exactCheck, showCase)
    coverage.report()
  }
  yield* property("(b) memory and SQLite (restarted while timers are pending): each timer due ends once, in any order, none early", cases,
    (c: Case) => Effect.gen(function* () { tally(c); return (yield* clockCheck("memory")(c)) ?? (yield* clockCheck("SQLite")(c)) }), options)
  yield* property("(c) triggerAt(at) on memory, SQLite (restarted) and Http.provider: past and now land at once, far ones never in the run, each once, in any order", scases, triggerAtCheck,
    { runs: RUNS, maxShrinks: 0, display: showS, shrink: shrinkS, limit: "900 seconds", known: KNOWN_SCHEDULE })
  console.log(`# ${stats.cases} cases, ${stats.timers} timers (${stats.special} of special durations, ${stats.ties} tied with a sibling, ${stats.cancels} cancelling one, ${stats.slow} slow), ${stats.restarts} SQLite restarts, ${stats.triggerAts} calls triggered at a time; ran in ${Date.now() - started} ms`)
}))
