/**
 * Property suite: durable actor programs across restarts. Random actor
 * programs run on memory, on SQLite restarted at random points while they
 * run, and on TestRuntime; what each actor heard once everything settled
 * must be what a reference interpreter (a few lines of plain code) says,
 * so the three agree.
 *
 * A program is data, the argument of actor A's `go` method, an invocation
 * that runs its steps one at a time (each waiting for what it started):
 *
 * - `fn x`: a function call (F answers 2x+1, fails for x ≡ 4 mod 5, dies
 *   for x ≡ 6 mod 7; on memory and SQLite it takes a few milliseconds);
 * - `sleep ms`: a durable timer (`Timer.Sleep`);
 * - `work x`: a call to B's `work` (an invocation of its own, calling F,
 *   then sleeping), B keyed by the program;
 * - `note x`, `read`: one-turn calls to B (a note B keeps, deduplicated by
 *   its caller's handle, as a resend after a restart carries it; its log);
 * - `mode x`: a modes child entering a function mode (Double or Negate);
 * - `many xs`: calls to F at once (`Call.many`), all awaited;
 * - `spawn x`: an actor created (`Call.one(Actor.create(Kid))`), then
 *   called;
 * - `cancel x`: a long timer started beside a call to F, interrupted when
 *   F answers (a parent hears nothing of a child it ends itself);
 * - `tell x`: a fire-and-forget send to the Sink actor (deduplicated by
 *   its caller's handle), within the turn;
 * - and an end: `fail`, `crash` (the handler throws: the turn is undone,
 *   its sends with it, and the invocation removed, no `ended` running,
 *   decision 167), `hold` (a timer that never ends, after telling the Sink
 *   what it holds), or the end of the steps (succeed with the log).
 *
 * The caller's script triggers the programs (fire and forget), waits, and,
 * on SQLite, restarts the provider (closes its Layer, builds a new one on
 * the same store) at random points, while calls, timers, sends, creations
 * and children are in flight. Once A's `ended` and the Sink hold what the
 * interpreter says they will (or 8 seconds pass), A's root interrupts every
 * invocation still held, and the run checks:
 *
 * - (a) A's `ended` heard exactly the interpreter's ends (each program's
 *   log, in order), and the Sink exactly its tells, once each;
 * - (b) nothing stays open: A serves no invocation after the interrupts
 *   (and TestRuntime holds no timer: an interrupted timer is gone);
 * - (c) on SQLite, a last restart reads back the same (state is durable);
 *   on TestRuntime, every actor's encoded log replays to the state it holds.
 *
 * And (d), every shape rather than random programs: a streaming function
 * call an actor forwards, cut by one to three restarts (each before any
 * element, after some, or after every element but before its end) and run
 * again from the start each time, on the memory store and SQLite. Its
 * caller hears one run's elements and that run's end, or interruption once
 * a later run began after it heard an element (ticket 27's rule, decision
 * 391), as a reference says. A run again need not yield the same: later
 * runs yield the same stream or an empty one, so the request is lost by a
 * later run's element (mid-way or in the last process) or by its end. And
 * once the request is lost, in that process and every later one, and once
 * the caller has its outcome, no run is left running (the later run is
 * interrupted at once: before, it went on unheard until the provider
 * stopped) and the system keeps nothing of the call: no function port,
 * pending request, element count or kept element. Coverage checks every
 * store, length (0, 1, 3), later runs, number of restarts, cut, outcome
 * and where the request is lost.
 *
 * Exclusions (behaviour the guide or DECISIONS intend): requests are
 * re-sent after a restart at least once with the same handle and key
 * (decision 166), so B and the Sink deduplicate by handle, and F is pure;
 * no order between different programs is compared (their entries are
 * sorted).
 *
 * Environment: `SHEM_PROPERTY_RUNS`, `SHEM_PROPERTY_SEED` (common.ts);
 * `SHEM_PROPERTY_SCRATCH` (the SQLite files' folder); `SHEM_PROPERTY_DEBUG`
 * prints each run on stderr; `SHEM_RESTARTS_CASE=<case JSON>` runs one case.
 */
import { Arbitrary, Context, Effect, Exit, Layer, Option, Schema, Scope } from "effect"
import { mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Invocation, Method, ShemProvider, TestRuntime, Timer } from "../../src/shem/index.js"
import { SYSTEM } from "../../src/shem/internal/launch.js"
import type { LocalSystem } from "../../src/shem/internal/local.js"
import type { Failure } from "./common.js"
import { elementOf, fail, finish, property, runs, show, inContext } from "./common.js"
import { Coverage, dimension, shapePass } from "./shapes.js"
import { tempDir } from "../temp.js"

// ---------------------------------------------------------------- programs

type StepKind = "fn" | "sleep" | "work" | "note" | "read" | "mode" | "many" | "spawn" | "cancel" | "tell" | "crash" | "fail" | "hold"
interface Step { readonly t: StepKind; readonly x: number; readonly xs: ReadonlyArray<number> }
interface Prog { readonly n: number; readonly steps: ReadonlyArray<Step> }
type Item = { readonly s: "go"; readonly prog: Prog } | { readonly s: "wait"; readonly ms: number } | { readonly s: "restart" }
interface Case { readonly script: ReadonlyArray<Item> }

const StepS = Schema.Struct({ t: Schema.String, x: Schema.Number, xs: Schema.Array(Schema.Number) })
const ProgS = Schema.Struct({ n: Schema.Number, steps: Schema.Array(StepS) })

// ---------------------------------------------------------------- the actors

const F = Fn.define("rsf", { argument: { x: Schema.Number }, result: Schema.Number, error: Schema.String })
const Double = Fn.define("rsdbl", { argument: { x: Schema.Number }, result: Schema.Number })
const Negate = Fn.define("rsneg", { argument: { x: Schema.Number }, result: Schema.Number })
const Kid = Actor.define("rskid", { make: { start: Schema.Number }, methods: { value: { result: Schema.Number } } })
const Sink = Actor.define("rssink", { methods: { note: { argument: { s: Schema.String } }, log: { result: Schema.Array(Schema.String) } } })
const B = Actor.define("rsb", {
  make: { k: Schema.String },
  methods: {
    note: { argument: { s: Schema.String } },
    read: { result: Schema.String },
    work: { argument: { x: Schema.Number }, result: Schema.Number, error: Schema.String }
  }
})
const A = Actor.define("rsa", {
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
const progsOf = (c: Case): ReadonlyArray<Prog> => c.script.flatMap((i) => i.s === "go" ? [i.prog] : [])

// ---------------------------------------------------------------- generating (a seeded PRNG: the case is data)

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const generate = (seed: number): Case => {
  const r = rng(seed)
  const n = (k: number) => Math.floor(r() * k)
  const pick = <T>(xs: ReadonlyArray<T>): T => xs[n(xs.length)]!
  const progs: Array<Prog> = []
  const count = 1 + n(4)
  for (let i = 0; i < count; i++) {
    const steps: Array<Step> = []
    let cancelled = false
    const len = n(8)
    for (let j = 0; j < len; j++) {
      const t = pick<StepKind>(["fn", "fn", "sleep", "sleep", "work", "note", "note", "read", "mode", "many", "spawn", "cancel", "tell", "tell"])
      // (one cancel per program: its slot is reused only after the interrupt has landed)
      if (t === "cancel" && cancelled) continue
      if (t === "cancel") cancelled = true
      steps.push({ t, x: t === "sleep" ? n(25) : n(30), xs: t === "many" ? Array.from({ length: n(4) }, () => n(30)) : [] })
    }
    const end = pick<StepKind | "end">(["end", "end", "end", "fail", "crash", "hold"])
    if (end !== "end") steps.push({ t: end, x: 0, xs: [] })
    progs.push({ n: i + 1, steps })
  }
  const script: Array<Item> = []
  for (const prog of progs) {
    script.push({ s: "go", prog })
    const extra = n(4)
    for (let k = 0; k < extra; k++) script.push(r() < 0.5 ? { s: "wait", ms: n(20) } : { s: "restart" })
  }
  // (and while they run)
  const tail = n(6)
  for (let k = 0; k < tail; k++) script.push(r() < 0.5 ? { s: "wait", ms: n(30) } : { s: "restart" })
  return { script }
}
const cases: Arbitrary.Arbitrary<Case> = Arbitrary.map(Arbitrary.array(elementOf(Array.from({ length: 256 }, (_, i) => i)), { minLength: 4, maxLength: 4 }),
  (bs) => generate(((bs[0]! << 24) | (bs[1]! << 16) | (bs[2]! << 8) | bs[3]!) >>> 0))
const showStep = (s: Step) => s.t === "many" ? `many[${s.xs.join(",")}]` : ["read", "crash", "fail", "hold"].includes(s.t) ? s.t : `${s.t} ${s.x}`
const showCase = (c: Case) => `${c.script.map((i) => i.s === "go" ? `go#${i.prog.n}(${i.prog.steps.map(showStep).join("; ")})` : i.s === "wait" ? `wait ${i.ms}` : "restart").join(", ")}\n    as JSON: ${JSON.stringify(c)}`
/** Simpler cases: an item fewer, a step fewer, a value simplified. */
const shrinkCase = (c: Case): ReadonlyArray<Case> => {
  const out: Array<Case> = []
  c.script.forEach((it, i) => { if (it.s !== "go" || progsOf(c).length > 1) out.push({ script: [...c.script.slice(0, i), ...c.script.slice(i + 1)] }) })
  c.script.forEach((it, i) => {
    if (it.s !== "go") return
    it.prog.steps.forEach((s, j) => {
      const with_ = (steps: ReadonlyArray<Step>): Case => ({ script: c.script.map((x, k) => k === i ? { s: "go", prog: { n: it.prog.n, steps } } : x) })
      out.push(with_([...it.prog.steps.slice(0, j), ...it.prog.steps.slice(j + 1)]))
      if (s.x !== 0 && s.t !== "many") out.push(with_(it.prog.steps.map((y, k) => k === j ? { ...y, x: 0 } : y)))
      if (s.t === "many" && s.xs.length > 1) out.push(with_(it.prog.steps.map((y, k) => k === j ? { ...y, xs: s.xs.slice(1) } : y)))
    })
  })
  return out
}

// ---------------------------------------------------------------- running a case

interface Driver {
  readonly go: (p: Prog) => Effect.Effect<void>
  readonly status: () => Effect.Effect<{ endLog: number; open: number }>
  readonly stopAll: () => Effect.Effect<number>
  readonly log: () => Effect.Effect<ReadonlyArray<string>>
  readonly sink: () => Effect.Effect<ReadonlyArray<string>>
  readonly wait: (ms: number) => Effect.Effect<void>
  readonly restart?: Effect.Effect<void>
  readonly timers?: () => number
}
interface Run { readonly replayed?: string; readonly endLog: ReadonlyArray<string>; readonly sink: ReadonlyArray<string>; readonly settled: boolean; readonly open: number; readonly timers?: number; readonly afterRestart?: { readonly endLog: ReadonlyArray<string>; readonly sink: ReadonlyArray<string> }; readonly troubles: ReadonlyArray<string> }

const sorted = (xs: ReadonlyArray<string>) => [...xs].sort()
const script = (c: Case, d: Driver, deadline: number): Effect.Effect<Run> => Effect.gen(function* () {
  const troubles: Array<string> = []
  const safe = <X>(e: Effect.Effect<X, unknown>, otherwise: X, what: string): Effect.Effect<X> => Effect.map(Effect.exit(Effect.timeout(e, "3 seconds")), (x) => {
    if (Exit.isSuccess(x)) return x.value
    troubles.push(`${what} ended ${String(x.cause).split("\n")[0]!.slice(0, 200)}`)
    return otherwise
  })
  for (const it of c.script) {
    if (it.s === "go") yield* safe(d.go(it.prog), undefined, `go#${it.prog.n}`)
    else if (it.s === "wait") yield* d.wait(it.ms)
    else if (d.restart) yield* d.restart
  }
  const want = reference(progsOf(c))
  // settle: ended and the Sink as the interpreter says, and only held invocations open (or the deadline)
  let settled = false
  for (let t = 0; t < deadline; t += 10) {
    const st = yield* safe(d.status(), { endLog: -1, open: -1 }, "status")
    const sk = yield* safe(d.sink(), [], "the Sink's log")
    if (st.endLog >= want.endLog.length && sk.length >= want.sink.length && st.open <= want.holds) { settled = true; break }
    yield* d.wait(10)
  }
  // (a little longer: anything heard twice, or late, shows)
  yield* d.wait(20)
  yield* safe(d.stopAll(), 0, "stopAll")
  let open = -1
  for (let t = 0; t < 2000; t += 10) { open = (yield* safe(d.status(), { endLog: -1, open: -1 }, "status")).open; if (open === 0) break; yield* d.wait(10) }
  const endLog = sorted(yield* safe(d.log(), ["<log failed>"], "log"))
  const sk = sorted(yield* safe(d.sink(), ["<log failed>"], "the Sink's log"))
  let afterRestart: Run["afterRestart"]
  if (d.restart) {
    yield* d.restart
    afterRestart = { endLog: sorted(yield* safe(d.log(), ["<log failed>"], "log")), sink: sorted(yield* safe(d.sink(), ["<log failed>"], "the Sink's log")) }
  }
  return { endLog, sink: sk, settled, open, ...(d.timers ? { timers: d.timers() } : {}), ...(afterRestart ? { afterRestart } : {}), troubles }
})

/** Console output (the providers' defect lines) kept, not printed, while a case runs. */
const quiet = <X, E>(body: Effect.Effect<X, E>): Effect.Effect<X, E> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  const keep = () => {}
  console.log = keep; console.error = keep; console.warn = keep; console.info = keep
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})

const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
const app = Layer.mergeAll((ShemProvider.host as any)(a).pipe(Layer.provide(functions)), (ShemProvider.host as any)(b).pipe(Layer.provide(functions)),
  (ShemProvider.host as any)(sink), (ShemProvider.host as any)(kid)) as unknown as Layer.Layer<never, never, ShemProvider.ShemProvider>
/** memory, or SQLite (restarted by the script). */
const onLayer = (c: Case, sqlite: boolean): Effect.Effect<Run> => quiet(Effect.gen(function* () {
  const dir = sqlite ? tempDir(join(scratch, "shem-restarts-")) : undefined
  const platform = (): Layer.Layer<ShemProvider.ShemProvider> => sqlite ? ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(join(dir!, "shem.db")))) as never : ShemProvider.memory
  let scope = yield* Scope.make()
  const build = () => Layer.buildWithScope(app.pipe(Layer.provideMerge(platform())) as unknown as Layer.Layer<never>, scope)
  let ctx = yield* build()
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const ca = () => Effect.succeed(inContext(Actor.client(A)(), inCtx)) as Effect.Effect<any, unknown>
  const d: Driver = {
    go: (p) => Effect.flatMap(ca(), (x) => x.go.trigger(p)) as Effect.Effect<void>,
    status: () => Effect.flatMap(ca(), (x) => inCtx(x.status())) as never,
    stopAll: () => Effect.flatMap(ca(), (x) => inCtx(x.stopAll())) as never,
    log: () => Effect.flatMap(ca(), (x) => inCtx(x.log())) as never,
    sink: () => inCtx(Actor.client(Sink)().log()) as never,
    wait: (ms) => Effect.sleep(ms),
    ...(sqlite ? { restart: Effect.gen(function* () {
      // (counted: a restart while A serves invocations, cutting off what they wait on)
      const st = yield* Effect.exit(Effect.timeout(Effect.flatMap(ca(), (x) => inCtx(x.status())), "1 second"))
      stats.restarts++
      if (Exit.isSuccess(st) && (st.value as { open: number }).open > 0) stats.midFlight++
      yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build()
    }) } : {})
  }
  return yield* Effect.ensuring(script(c, d, 8000), Effect.suspend(() => Effect.andThen(Scope.close(scope, Exit.void), Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) }))))
}))
/** TestRuntime: its clock advanced by hand. */
const onTestRuntime = (c: Case): Effect.Effect<Run> => quiet(Effect.gen(function* () {
  const rt = new TestRuntime().register(a).register(b).register(sink).register(kid)
    .provide(F, ((p: { x: number }) => { if (p.x % 5 !== 4 && p.x % 7 === 6) throw new Error("planned defect"); return p.x % 5 === 4 ? { ok: false, error: `f${p.x}` } : { ok: true, result: 2 * p.x + 1 } }) as never)
    .provide(Double, ((p: { x: number }) => ({ ok: true, result: 2 * p.x })) as never)
    .provide(Negate, ((p: { x: number }) => ({ ok: true, result: -p.x })) as never)
  const aid = Actor.idFor(A)()
  const ca = Actor.methodClient(A)(rt.messageClient(A, aid)) as any
  const cs = Actor.methodClient(Sink)(rt.messageClient(Sink, Actor.idFor(Sink)())) as any
  const d: Driver = {
    go: (p) => Effect.sync(() => { rt.invoke(aid, A.methods.go as never, p as never); rt.run() }),
    status: () => ca.status(), stopAll: () => ca.stopAll(), log: () => ca.log(), sink: () => cs.log(),
    wait: (ms) => Effect.sync(() => rt.advance(ms)),
    timers: () => rt.timers.size
  }
  const r = yield* script(c, d, 3000)
  // (c) every actor's state rebuilt from its encoded log (`replay`) is the state it holds
  let replayed: string | undefined
  for (const id of rt.ids()) {
    stats.replays++
    let back: unknown
    try { back = rt.replay(id) } catch (e) { replayed = `${id.actor}/${id.key}: its log does not replay: ${String(e).split("\n")[0]}`; break }
    if (JSON.stringify(back) !== JSON.stringify(rt.state(id))) { replayed = `${id.actor}/${id.key}: replayed ${JSON.stringify(back).slice(0, 300)}, holds ${JSON.stringify(rt.state(id)).slice(0, 300)}`; break }
  }
  return replayed === undefined ? r : { ...r, replayed }
}))

const stats = { restarts: 0, midFlight: 0, replays: 0 }
type ProviderName = "memory" | "SQLite" | "TestRuntime"
const memo = new Map<string, Promise<Run>>()
const runOf = (c: Case, p: ProviderName): Effect.Effect<Run> => Effect.suspend(() => {
  const key = `${p}:${JSON.stringify(c)}`
  let t = memo.get(key)
  if (!t) {
    t = Effect.runPromise(p === "TestRuntime" ? onTestRuntime(c) : onLayer(c, p === "SQLite"))
    memo.set(key, t)
    if (memo.size > 600) memo.delete(memo.keys().next().value!)
  }
  if (process.env.SHEM_PROPERTY_DEBUG) t.then((x) => console.error(`# ${p}: ${showCase(c)}\n# ${show(x)}`))
  return Effect.promise(() => t!)
})
const PROVIDERS: ReadonlyArray<ProviderName> = ["memory", "SQLite", "TestRuntime"]

// ---------------------------------------------------------------- the checks

const sameList = (x: ReadonlyArray<string>, y: ReadonlyArray<string>) => x.length === y.length && x.every((v, i) => v === y[i])
const firstDiff = (got: ReadonlyArray<string>, want: ReadonlyArray<string>): string => {
  const extra = got.filter((g, i) => got.indexOf(g) === i && got.filter((x) => x === g).length > want.filter((x) => x === g).length)
  const missing = want.filter((w, i) => want.indexOf(w) === i && want.filter((x) => x === w).length > got.filter((x) => x === w).length)
  return `${extra.length > 0 ? `extra ${show(extra)}` : ""}${extra.length > 0 && missing.length > 0 ? "; " : ""}${missing.length > 0 ? `missing ${show(missing)}` : ""}`
}
const over = (check: (c: Case, r: Run, p: ProviderName) => Failure | undefined) => (c: Case) =>
  Effect.map(Effect.forEach(PROVIDERS, (p) => Effect.map(runOf(c, p), (r) => check(c, r, p))), (fs) => fs.find((f) => f !== undefined))
// (a) what A's ended and the Sink heard
const heard = (c: Case, r: Run, p: ProviderName): Failure | undefined => {
  const want = reference(progsOf(c))
  if (!sameList(r.endLog, want.endLog)) return fail(`${p}: A's ended heard ${show(r.endLog)}, the interpreter says ${show(want.endLog)} (${firstDiff(r.endLog, want.endLog)})${r.settled ? "" : "; it never settled"}${r.troubles.length > 0 ? `; troubles: ${r.troubles.join("; ")}` : ""}`)
  if (!sameList(r.sink, want.sink)) return fail(`${p}: the Sink heard ${show(r.sink)}, the interpreter says ${show(want.sink)} (${firstDiff(r.sink, want.sink)})${r.settled ? "" : "; it never settled"}${r.troubles.length > 0 ? `; troubles: ${r.troubles.join("; ")}` : ""}`)
  return undefined
}
// (b) nothing open
const closed = (_c: Case, r: Run, p: ProviderName): Failure | undefined => {
  if (r.open !== 0) return fail(`${p}: A still serves ${r.open} invocation(s) after its root interrupted every one${r.troubles.length > 0 ? `; troubles: ${r.troubles.join("; ")}` : ""}`)
  if (r.timers !== undefined && r.timers !== 0) return fail(`${p}: ${r.timers} timer(s) still set once every invocation ended`)
  return undefined
}
// (c) durable
const durable = (_c: Case, r: Run, p: ProviderName): Failure | undefined => {
  if (r.replayed !== undefined) return fail(`${p}: ${r.replayed}`)
  if (!r.afterRestart) return undefined
  if (!sameList(r.afterRestart.endLog, r.endLog)) return fail(`${p}: after a last restart A's ended reads ${show(r.afterRestart.endLog)}, before it ${show(r.endLog)}`)
  if (!sameList(r.afterRestart.sink, r.sink)) return fail(`${p}: after a last restart the Sink reads ${show(r.afterRestart.sink)}, before it ${show(r.sink)}`)
  return undefined
}

// ---------------------------------------------------------------- (d) a function call run again: one run heard

// Ticket 27's rule, on every provider (decision 391): a function call re-sent after a restart runs again from the
// start, and a run again need not yield the same elements; its caller hears exactly one run's elements and that run's
// end, or, when a later run begins after it heard an element, interruption, once. Actor `rrfwd` forwards the stream of
// function `rrstream` (each element `r<run>:<i>`, the result `r<run>`); each process ends at a cut of the case, the run
// it holds having yielded what the cut lets it (none, some, or every element but not its end), and a last process lets
// its run finish and re-attaches the receipt. Every shape is run (no sampling): the stream's length, the number of
// restarts, and each restart's cut, on the memory store and on SQLite.
const CUTS = ["before any element", "after some elements", "after every element, before the end"] as const
type Cut = (typeof CUTS)[number]
/** How a run again differs from the first: the same stream, or an empty one (a run again need not yield the same). */
const LATER = ["the same", "empty"] as const
type Later = (typeof LATER)[number]
/** Where the caller's request is lost (a later run began after it heard an element), and by which answer of that run. */
const LOST = ["not lost", "by an element, mid-way", "by an element, in the last process", "by an end, in the last process"] as const
type Lost = (typeof LOST)[number]
interface RerunCase { readonly store: "memory store" | "SQLite"; readonly length: number; readonly later: Later; readonly cuts: ReadonlyArray<Cut> }
/** How many elements run `run` of a case yields in all. */
const lengthOf = (c: RerunCase, run: number): number => run === 1 || c.later === "the same" ? c.length : 0
/** How many elements a run of `length` yields before its process ends at `cut`. */
const yieldsAt = (cut: Cut, length: number): number => Math.min(length, cut === "before any element" ? 0 : cut === "after some elements" ? Math.max(1, length - 1) : length)
/** The cuts a stream of `length` elements has (some elements, short of all, need two). */
const cutsFor = (length: number): ReadonlyArray<Cut> => CUTS.filter((c) => (c !== "after some elements" || length >= 2) && (c === "before any element" || length >= 1))
/** The reference: what each process runs (whether the call is still pending as it starts, a run then begun), what
 *  the receipt hears, and where the request is lost (the process from which nothing of the call may be left). */
const rerunReference = (c: RerunCase): { readonly runsIn: ReadonlyArray<boolean>; readonly heard: string; readonly outcome: "one run whole" | "interruption"; readonly lost: Lost; readonly lostIn: number | undefined } => {
  let heard: { run: number; n: number } | undefined
  let pending = true
  let run = 0
  let lost: Lost = "not lost"
  let lostIn: number | undefined
  const runsIn: Array<boolean> = []
  for (const [i, cut] of c.cuts.entries()) {
    runsIn.push(pending)
    if (!pending) continue
    run++
    const k = yieldsAt(cut, lengthOf(c, run))
    // (an element of a later run, after one heard: the request ends interrupted, and is pending no more; a run cut
    // mid-way waits before its end, so only an element can lose it there)
    if (heard !== undefined && k >= 1) { pending = false; lost = "by an element, mid-way"; lostIn = i }
    else if (heard === undefined && k >= 1) heard = { run, n: k }
  }
  runsIn.push(pending)
  if (pending) {
    run++
    if (heard !== undefined) { lost = lengthOf(c, run) >= 1 ? "by an element, in the last process" : "by an end, in the last process"; lostIn = c.cuts.length }
  }
  if (heard !== undefined) return { runsIn, heard: `${Array.from({ length: heard.n }, (_, i) => `r${heard!.run}:${i + 1}`).join(" ")} -> interrupted`, outcome: "interruption", lost, lostIn }
  return { runsIn, heard: `${Array.from({ length: lengthOf(c, run) }, (_, i) => `r${run}:${i + 1}`).join(" ")} -> result r${run}`, outcome: "one run whole", lost, lostIn }
}
const rerunCases = (): ReadonlyArray<RerunCase> => {
  const out: Array<RerunCase> = []
  for (const store of ["memory store", "SQLite"] as const) for (const length of [0, 1, 3]) for (const later of LATER) {
    // (an empty stream again is the same stream when the first is empty)
    if (later === "empty" && length === 0) continue
    const cuts = cutsFor(length)
    // (every cut of an empty run is the same one: it waits before its end)
    const cutsAfter: ReadonlyArray<Cut> = later === "empty" ? ["before any element"] : cuts
    const grow = (prefix: ReadonlyArray<Cut>): void => {
      if (prefix.length > 0) out.push({ store, length, later, cuts: prefix })
      if (prefix.length < 3) for (const k of prefix.length === 0 ? cuts : cutsAfter) grow([...prefix, k])
    }
    grow([])
  }
  return out
}
let rrAllow = 0
let rrLengths: (run: number) => number = () => 0
let rrRuns = 0
let rrYielded = 0
/** The runs that have ended (returned, failed or been interrupted), by number. */
let rrEnded = new Set<number>()
const RrStream = Fn.define("rrstream", { argument: { x: Schema.String }, emits: Schema.String, result: Schema.String })
const rrStream = Fn.implement(RrStream)(() => Ch.suspend(() => {
  const run = ++rrRuns
  const allow = rrAllow, length = rrLengths(run), cut = rrCutBeforeEnd
  rrYielded = 0
  return Ch.ensuring(Ch.fromAsyncIterable((async function* () {
    for (let i = 1; i <= length; i++) {
      if (i > allow) await new Promise<never>(() => {})
      rrYielded = i
      yield `r${run}:${i}`
    }
    // (every element yielded, its process to end before its end: it waits)
    if (cut) await new Promise<never>(() => {})
    return `r${run}`
  })(), (e) => e as never), Effect.sync(() => { rrEnded.add(run) }))
}))
let rrCutBeforeEnd = false
const RrFwd = Actor.define("rrfwd", { methods: { relay: { argument: { x: Schema.String }, emits: Schema.String, result: Schema.String } } })
const rrFwd = Actor.implement(RrFwd)({
  methods: {
    relay: Method.implement(RrFwd.methods.relay)({
      calls: { s: Call.one(RrStream) },
      on: {
        start: ({ argument, request }) => [request.s(argument)],
        emitted: { s: ({ element, emit }) => [emit(element)] },
        response: { s: ({ response, succeed, interrupt, caller }) => [Exit.isSuccess(response) ? succeed(response.value) : interrupt(caller)] }
      }
    })
  }
})
/** What the system still keeps about the call once its request is over: a run not ended (waited for up to 2 seconds:
 *  a run interrupted ends as its interruption is delivered), a function port, a request the actor waits on, an element
 *  count, or elements kept for a callee or a caller. Empty: nothing. */
const rrLeft = (ctx: Context.Context<never>): Effect.Effect<string> => Effect.gen(function* () {
  const live = () => Array.from({ length: rrRuns }, (_, i) => i + 1).filter((r) => !rrEnded.has(r))
  for (let i = 0; i < 200 && live().length > 0; i++) yield* Effect.sleep(10)
  const sys = (Context.get(ctx as Context.Context<any>, ShemProvider.ShemProvider as any) as unknown as Record<symbol, LocalSystem>)[SYSTEM]!
  const maps = sys as unknown as Record<string, Map<string, unknown>>
  const left: Array<string> = live().map((r) => `run ${r} still running`)
  for (const name of ["functionPorts", "got", "sent", "gotIn", "emitted"]) if ((maps[name]?.size ?? 0) > 0) left.push(`${name} holds ${maps[name]!.size}`)
  for (const [k, h] of (sys as unknown as { hosts: Map<string, { pendingCalls(): ReadonlyArray<unknown> }> }).hosts) if (h.pendingCalls().length > 0) left.push(`${k} waits on ${h.pendingCalls().length} request(s)`)
  return left.join(", ")
})
const rerunRun = (c: RerunCase): Effect.Effect<{ readonly heard: string; readonly left: ReadonlyArray<string> }> => quiet(Effect.scoped(Effect.gen(function* () {
  rrLengths = (run) => lengthOf(c, run)
  rrRuns = 0
  rrEnded = new Set()
  const ref = rerunReference(c)
  const dir = c.store === "SQLite" ? tempDir(join(scratch, "shem-rerun-")) : undefined
  yield* Effect.addFinalizer(() => Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) }))
  const store = Layer.succeedContext(yield* Layer.build(dir ? ShemProvider.sqliteStore(join(dir, "shem.db")) : ShemProvider.memoryStore))
  const boot = () => ShemProvider.host(rrFwd).pipe(Layer.provide(rrStream), Layer.provideMerge(ShemProvider.persistent), Layer.provide(store))
  let receipt: unknown
  const left: Array<string> = []
  for (const [i, cut] of c.cuts.entries()) {
    const before = rrRuns
    rrAllow = yieldsAt(cut, lengthOf(c, before + 1))
    rrCutBeforeEnd = true
    yield* Effect.scoped(Effect.gen(function* () {
      const ctx = yield* Layer.build(boot())
      if (i === 0) receipt = yield* Effect.provide(Actor.client(RrFwd)().relay.submit({ x: "x" }), ctx)
      if (ref.runsIn[i]) {
        // (its run yields what the cut lets it, or, its caller's request lost, is interrupted)
        for (let t = 0; t < 500 && !(rrRuns > before && (rrYielded >= rrAllow || rrEnded.has(rrRuns))); t++) yield* Effect.sleep(10)
        yield* Effect.sleep(40)
      } else yield* Effect.sleep(60)
      // (once the request is lost, nothing of the call is left while the provider is up)
      if (ref.lostIn !== undefined && i >= ref.lostIn) { const l = yield* rrLeft(ctx); if (l !== "") left.push(`process ${i + 1}: ${l}`) }
    }))
  }
  // (the last process lets its run finish, unless it is to lose the request by an element: then the run waits before
  // its end, so one not interrupted would be left running)
  rrAllow = Number.POSITIVE_INFINITY
  rrCutBeforeEnd = ref.lost === "by an element, in the last process"
  const heard: Array<string> = []
  const exit = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(boot())
    const call = yield* Effect.provide(Invocation.attach(RrFwd)(receipt as never), ctx)
    const exit = yield* Effect.exit(Effect.provide(Effect.timeout(Ch.runForEach(call as never, (e: string) => Effect.sync(() => { heard.push(e) })) as Effect.Effect<string>, "5 seconds"), ctx))
    // (and once the caller has its outcome, however it ended, nothing of the call is left while the provider is up)
    const l = yield* rrLeft(ctx)
    if (l !== "") left.push(`the last process: ${l}`)
    return exit
  }))
  return { heard: `${heard.join(" ")} -> ${Exit.isSuccess(exit) ? `result ${exit.value}` : Exit.hasInterrupts(exit) ? "interrupted" : `failed ${String(exit.cause).split("\n")[0]}`}`, left }
})) as Effect.Effect<{ readonly heard: string; readonly left: ReadonlyArray<string> }>)
/** The rule itself, apart from the reference: one run's elements, each once and in order, then that run's end with all
 *  of them, or interruption. */
const oneRun = (heard: string, length: number): string | undefined => {
  const [els, out] = heard.split(" -> ") as [string, string]
  const xs = els === "" ? [] : els.split(" ")
  const runsHeard = new Set(xs.map((x) => x.split(":")[0]))
  if (runsHeard.size > 1) return `elements of ${runsHeard.size} runs: ${heard}`
  if (xs.some((x, i) => x.split(":")[1] !== String(i + 1))) return `elements not each once, in order: ${heard}`
  if (out === "interrupted") return xs.length > 0 ? undefined : `interruption, yet no element heard: ${heard}`
  if (!out.startsWith("result ")) return `neither an end nor interruption: ${heard}`
  const r = out.slice("result ".length)
  if (xs.length !== length || (xs.length > 0 && !runsHeard.has(r))) return `an end of run ${r} after ${xs.length} of ${length} elements: ${heard}`
  return undefined
}
const rerunCheck = (c: RerunCase): Effect.Effect<Failure | undefined> => Effect.map(rerunRun(c), ({ heard, left }) => {
  const ref = rerunReference(c)
  if (left.length > 0) return fail(`${c.store}: the call is over, yet some of it is left: ${left.join("; ")} (heard ${heard})`)
  // (a whole run's length: the last run's, which an empty later run makes 0)
  const rule = oneRun(heard, ref.outcome === "one run whole" ? lengthOf(c, 2) : c.length)
  if (rule !== undefined) return fail(`${c.store}: the rule is broken: ${rule}`)
  if (heard !== ref.heard) return fail(`${c.store}: heard ${heard}, the reference says ${ref.heard}`)
  return undefined
})

// ---------------------------------------------------------------- the suite

const one = process.env.SHEM_RESTARTS_CASE
const RUNS = runs(30)
const options = { runs: RUNS, maxShrinks: 0, display: showCase, shrink: shrinkCase, limit: "900 seconds" }
const started = Date.now()
if (one !== undefined) Effect.runPromise(Effect.gen(function* () {
  const c = JSON.parse(one) as Case
  console.log(showCase(c))
  console.log(`# the interpreter: ${show(reference(progsOf(c)))}`)
  for (const p of PROVIDERS) console.log(`# ${p}: ${show(yield* runOf(c, p))}`)
  for (const [name, f] of [["a", heard], ["b", closed], ["c", durable]] as const) console.log(`(${name}): ${show(yield* over(f)(c))}`)
})).then(() => process.exit(0))
else finish(Effect.gen(function* () {
  yield* property("(a) memory, SQLite restarted at random points, and TestRuntime: A's ended and the Sink hear exactly what the interpreter says, once each", cases, over(heard), options)
  yield* property("(b) once A's root interrupts what it holds, nothing stays open (no invocation; on TestRuntime, no timer)", cases, over(closed), options)
  yield* property("(c) on SQLite, a last restart reads back the same state; on TestRuntime, each actor's log replays to its state", cases, over(durable), options)
  console.log(`# ${stats.restarts} SQLite restarts, ${stats.midFlight} of them while A served invocations; ${stats.replays} TestRuntime replays; restarts ran in ${Date.now() - started} ms`)
  // (d) every shape of a function call cut by restarts and run again
  const rerunStarted = Date.now()
  const rrCov = new Coverage("restarts / a function call run again", [
    dimension("store", ["memory store", "SQLite"] as const), dimension("length", ["0", "1", "3"] as const),
    dimension("restarts", ["1", "2", "3"] as const), dimension("cut", CUTS), dimension("heard", ["one run whole", "interruption"] as const),
    dimension("later runs", LATER), dimension("lost", LOST)])
  // (each case a row: its store, length, later runs, number of restarts, what the reference says it hears and where it
  // is lost; its cuts seen one by one)
  const rrRows = rerunCases().map((c) => ({ store: c.store, length: String(c.length), "later runs": c.later, restarts: String(c.cuts.length), heard: rerunReference(c).outcome, lost: rerunReference(c).lost, case: JSON.stringify(c) }))
  yield* shapePass("(d) memory store and SQLite: a streaming function call cut by restarts runs again from the start, and its caller hears one run's elements and its end, or interruption once a later run began after it heard an element, never two runs spliced; once the call is over (a later run interrupted), no run is left running and nothing of it is kept",
    rrCov, rrRows, (row) => { const c = JSON.parse(row["case"]!) as RerunCase; for (const k of c.cuts) rrCov.see("cut", k); return c },
    rerunCheck, (c) => `${c.store}, ${c.length} element(s), later runs ${c.later}, cut ${c.cuts.join(" / ")}`)
  rrCov.report()
  console.log(`# (d) ${rrRows.length} cases, ran in ${Date.now() - rerunStarted} ms`)
}))
