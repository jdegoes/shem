/**
 * Property suite: timer schedules on Effect Cluster (its in-process
 * TestRunner), as code/shem/test/properties/timers.ts checks TestRuntime,
 * memory, SQLite and Http.provider (pattern TM of the bug-pattern plan,
 * decision 284): trees of durable sleeps with durations of 0, small whole
 * and fractional numbers (ties likely), NaN, a negative number, `Infinity`,
 * 2^31 + 7, 4e12, 1e13 and a day either side of the start of 2189, each
 * end setting more, some after slow work, some interrupting a sibling,
 * with the runner and provider rebuilt over the same storage at random
 * points; and calls triggered with `triggerAt(at)` at a past time, now,
 * soon, at one Date for two calls, far ahead, past 2189 and at the latest
 * Date. The oracle is timers.ts's model: a timer's due time is its setting
 * turn's time plus its duration (not above 0 read as 0), none at or past
 * 2189; on the wall clock, every timer due ends once, in any order
 * (decision 293: no order between messages, timers included), none before
 * its due time in the model counted from the program's start (no margin).
 * One run per case: a miss fails it, never run again.
 *
 * Self-contained: the installed `shem` ships only its sources' build, so the
 * runner, the actors and the model are copied from Shem's suites (keep them
 * in step). `SHEM_PROPERTY_RUNS`, `SHEM_PROPERTY_SEED` and
 * `SHEM_PROPERTY_DEBUG` as there.
 */
import { Arbitrary, Cause, Effect, Exit, Layer, Logger, Option, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { inspect } from "node:util"
import { Actor, ShemProvider, Timer, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { inContext } from "./in-context.js"

// ---------------------------------------------------------------- the runner (as code/shem/test/properties/common.ts)

/** Runs for a property: its default, or `SHEM_PROPERTY_RUNS`. */
const runs = (byDefault: number): number => {
  const n = Number(process.env.SHEM_PROPERTY_RUNS)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : byDefault
}
/** Whether a long sweep was asked for (more runs than the defaults). */
const sweeping = (): boolean => Number(process.env.SHEM_PROPERTY_RUNS) > 0
const seed = process.env.SHEM_PROPERTY_SEED ?? "shem"

/** Why a case fails, and the known root cause it is one of, if any. */
interface Failure { readonly reason: string; readonly bucket?: string }
const fail = (reason: string, bucket?: string): Failure => bucket === undefined ? { reason } : { reason, bucket }

/** A known root cause: its bucket name, and what the report says of it. */
interface Known { readonly bucket: string; readonly note: string }

let unknownFailures = 0
const failedAny = () => unknownFailures > 0

/** A value, shown in full (undefined, -0 and NaN as themselves). */
const show = (v: unknown): string => inspect(v, { depth: 12, breakLength: 160, maxArrayLength: 20, maxStringLength: 200 })

interface PropertyOptions<A> {
  readonly runs: number
  readonly size?: number
  readonly maxShrinks?: number
  /** How the report shows a case (default: `show`). */
  readonly display?: (a: A) => string
  /** Root causes already known: each is checked on its own, as a marked (TODO) property. */
  readonly known?: ReadonlyArray<Known>
  /** A time limit per check (default 90 seconds). */
  readonly limit?: string
  /** Simpler cases than this one: after Effect's shrinking, a greedy pass keeps any that still fails the same way. */
  readonly shrink?: (a: A) => ReadonlyArray<A>
}

/**
 * Check `property` over `arbitrary`: once for unknown failures, then once per
 * known root cause. Prints one line per check.
 */
const property = <A, R = never>(name: string, arbitrary: Arbitrary.Arbitrary<A>,
  check: (a: A) => Failure | undefined | Effect.Effect<Failure | undefined, never, R>, options: PropertyOptions<A>): Effect.Effect<void, never, R> =>
  Effect.gen(function* () {
    const display = options.display ?? show
    const asEffect = (a: A) => { const r = check(a); return Effect.isEffect(r) ? r : Effect.succeed(r) }
    /** One check: the cases it counts as failing. */
    const run = (label: string, counts: (f: Failure) => boolean, known?: Known) => Effect.gen(function* () {
      const exit = yield* Effect.exit(Arbitrary.checkEffect(arbitrary, (a) => Effect.flatMap(asEffect(a), (f) => f !== undefined && counts(f) ? Effect.fail(f) : Effect.succeed(true)),
        { runs: options.runs, seed, ...(options.size !== undefined ? { size: options.size } : {}), maxShrinks: options.maxShrinks ?? 200 }).pipe(Effect.timeout((options.limit ?? "90 seconds") as never)))
      const mark = known ? ` # TODO known: ${known.note}` : ""
      if (Exit.isFailure(exit)) {
        if (!known) unknownFailures++
        console.log(`not ok - ${label}${mark}\n  the check itself failed: ${Cause.pretty(exit.cause).split("\n").slice(0, 12).join("\n  ")}`)
        return
      }
      const r = exit.value
      if (r._tag === "Passed") { console.log(`ok - ${label}${known ? ` # TODO known, not met in these runs (once fixed, remove the mark)` : ""}`); return }
      if (r._tag === "Falsified") {
        if (!known) unknownFailures++
        let input = r.shrunkInput
        let failure = r.failure._tag === "PropertyError" ? r.failure.error as Failure : undefined
        let shrinks = r.shrinks
        if (options.shrink) {
          // greedy: the first simpler candidate failing in this check, until none does (bounded)
          for (let tries = 0, moved = true; moved && tries < 400;) {
            moved = false
            for (const c of options.shrink(input)) {
              if (++tries >= 400) break
              const f = yield* asEffect(c)
              if (f !== undefined && counts(f)) { input = c; failure = f; shrinks++; moved = true; break }
            }
          }
        }
        const why = failure ? failure.reason : "returned false"
        console.log(`not ok - ${label}${mark}\n  counterexample (shrunk ${shrinks} times, after ${r.runs} runs): ${display(input).split("\n").join("\n    ")}\n  why: ${why.split("\n").join("\n    ")}`)
        return
      }
      if (!known) unknownFailures++
      console.log(`not ok - ${label}${mark}\n  ${r._tag}: ${show(r)}`)
    })
    yield* run(name, (f) => f.bucket === undefined)
    for (const k of options.known ?? []) yield* run(`${name} [${k.bucket}]`, (f) => f.bucket === k.bucket, k)
  })

/** An Arbitrary choosing among these, the first preferred when shrinking. */
const oneOf = <A>(...arbitraries: ReadonlyArray<Arbitrary.Arbitrary<A>>): Arbitrary.Arbitrary<A> =>
  Arbitrary.flatMap(Arbitrary.schema(Schema.Literals(arbitraries.map((_, i) => i) as never) as never) as Arbitrary.Arbitrary<number>, (i) => arbitraries[i]!)
/** One of these values, the first preferred when shrinking. */
const elementOf = <A>(values: ReadonlyArray<A>): Arbitrary.Arbitrary<A> =>
  Arbitrary.map(Arbitrary.schema(Schema.Literals(values.map((_, i) => i) as never) as never) as Arbitrary.Arbitrary<number>, (i) => values[i]!)
/** An integer in [min, max], shrinking towards min. */
const int = (min: number, max: number): Arbitrary.Arbitrary<number> => elementOf(Array.from({ length: max - min + 1 }, (_, i) => min + i))

/** Ends the process: non-zero if a property failed for a cause not known. */
const finish = (program: Effect.Effect<void, unknown, never>): void => {
  Effect.runPromise(program).then(() => process.exit(failedAny() ? 1 : 0), (e) => { console.error(e); process.exit(1) })
}

/** A JSON value through JSON text, as the wire and the store carry it. */
const viaText = (j: unknown): unknown => { const t = JSON.stringify(j); return t === undefined ? undefined : JSON.parse(t) }
/**
 * Whether two values are the same: primitives by `Object.is`, arrays element
 * by element, objects key by key (own keys, a key holding undefined unlike
 * one missing; prototypes ignored). `nullish`: undefined reads as null;
 * `zero`: -0 reads as 0 (to tell known causes apart).
 */
const same = (a: unknown, b: unknown, ignoring: { readonly nullish?: boolean; readonly zero?: boolean } = {}): boolean => {
  const norm = (x: unknown) => x === undefined && ignoring.nullish ? null : Object.is(x, -0) && ignoring.zero ? 0 : x
  a = norm(a); b = norm(b)
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i], ignoring))
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime())
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
    // (ignoring nullish: a key holding undefined or null reads as missing)
    const held = (o: object) => Object.keys(o).filter((k) => !(ignoring.nullish && ((o as Record<string, unknown>)[k] ?? undefined) === undefined)).sort()
    const ka = held(a), kb = held(b)
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], ignoring))
  }
  return Object.is(a, b)
}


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
const go = (Method.implement as any)(T.methods.go)({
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
  readonly started: ReadonlyMap<number, number>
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

/** Effect Cluster as its TestRunner assembles it, its storage and Shem's store kept across restarts. */
const clusterLayer = (hosted: Layer.Layer<never, never, any>) => Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const store = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer())) as unknown as Layer.Layer<never>, storeScope)
  let scope = yield* Scope.make()
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer()))
  const build = () => Layer.buildWithScope(hosted.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner), Layer.provide(Layer.succeedContext(store)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
  let ctx = yield* build()
  return {
    inCtx: <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>,
    restart: Effect.gen(function* () { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() }),
    close: Effect.suspend(() => Effect.andThen(Scope.close(scope, Exit.void), Scope.close(storeScope, Exit.void)))
  }
})
const onCluster = (c: Case): Effect.Effect<Run> => quiet(Effect.gen(function* () {
  const cl = yield* clusterLayer((ShemProvider.host as any)(tmrs))
  const { inCtx } = cl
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
      else { stats.restarts++; yield* cl.restart }
    }
    const progs = progsOf(c)
    for (let t = 0; t < 3000; t += 10) {
      const st = yield* safe(Effect.flatMap(ct(), (x) => inCtx(x.status())), { endLog: -1, open: -1 }, "status")
      if (st.endLog >= progs.length) break
      yield* Effect.sleep(10)
    }
    yield* Effect.sleep(20)
    yield* safe(Effect.flatMap(ct(), (x) => inCtx(x.stopAll())), 0, "stopAll")
    let open = -1
    for (let t = 0; t < 2000; t += 10) { open = (yield* safe(Effect.flatMap(ct(), (x) => inCtx(x.status())), { endLog: -1, open: -1 }, "status")).open; if (open === 0) break; yield* Effect.sleep(10) }
    const endLog = yield* safe(Effect.flatMap(ct(), (x) => inCtx(x.log())), ["<log failed>"], "log") as Effect.Effect<ReadonlyArray<string>>
    return { heard: byProgram(endLog, progs), started, open, troubles } satisfies Run
  })
  return yield* Effect.ensuring(body, cl.close)
}))
const stats = { restarts: 0, cases: 0, timers: 0, special: 0, ties: 0, cancels: 0, slow: 0, triggerAts: 0 }
type ProviderName = "Effect Cluster"
const memo = new Map<string, Promise<Run>>()
const runOf = (c: Case): Effect.Effect<Run> => Effect.suspend(() => {
  const key = `${JSON.stringify(c)}`
  let t = memo.get(key)
  if (!t) { t = Effect.runPromise(onCluster(c)); memo.set(key, t); if (memo.size > 400) memo.delete(memo.keys().next().value!) }
  if (process.env.SHEM_PROPERTY_DEBUG) t.then((x) => console.error(`# Effect Cluster: ${showCase(c)}\n# ${show(x)}`))
  return Effect.promise(() => t!)
})

// ---------------------------------------------------------------- the checks

const describe = (r: Run) => `${r.troubles.length > 0 ? `; troubles: ${r.troubles.join("; ")}` : ""}`
/**
 * (b) on the wall clock: once each, in any order, never early, judged as Shem's timers.ts judges it, with no margin:
 * a timer may end no sooner than its due time in the model counted from the program's start (`started`, read before
 * its `go` was sent). A timer is due at its setting turn's time plus its duration, the turn's time read as the
 * runner began processing its input; the program's first turn begins after its `go` was sent, and a turn that hears
 * a timer end begins once that timer fired, at or after its due time; so no setting turn's time is below the
 * model's. (Not the time the setting turn's handler read: later than the turn's own reading by however long the
 * turn took to reach it, which a loaded machine makes as long as it likes.)
 */
const onClock = (p: ProviderName, c: Case) => (r: Run): Failure | undefined => {
  for (const prog of progsOf(c)) {
    const t0 = r.started.get(prog.n)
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
/** A wall-clock check: one run, judged as it went (a miss fails the case). */
const clockCheck = (c: Case) => { tally(c); return Effect.map(runOf(c), onClock("Effect Cluster", c)) }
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
type SProvider = "Effect Cluster"
const M_LAYER = (ShemProvider.host as any)(mark)
const onSchedule = (c: SCase, p: SProvider): Effect.Effect<SRun> => quiet(Effect.gen(function* () {
  const cl = yield* clusterLayer(M_LAYER)
  const { inCtx } = cl
  const troubles: Array<string> = []
  const planned: Array<Planned> = []
  let i = 0
  const body = Effect.gen(function* () {
    for (const it of c.script) {
      if (it.s === "wait") { yield* Effect.sleep(it.ms); continue }
      if (it.s === "restart") { yield* cl.restart; continue }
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
    yield* cl.restart
    const landed = yield* Effect.exit(Effect.timeout(inCtx(Actor.client(M)().log()), "3 seconds"))
    if (Exit.isFailure(landed)) troubles.push(`log ended ${String(landed.cause).split("\n")[0]}`)
    return { planned, landed: Exit.isSuccess(landed) ? landed.value as ReadonlyArray<{ label: string; at: number }> : [], troubles } satisfies SRun
  })
  void p
  return yield* Effect.ensuring(body, cl.close)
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
const srunOf = (c: SCase): Effect.Effect<SRun> => Effect.suspend(() => {
  const key = `${JSON.stringify(c)}`
  let t = smemo.get(key)
  if (!t) { t = Effect.runPromise(onSchedule(c, "Effect Cluster")); smemo.set(key, t); if (smemo.size > 300) smemo.delete(smemo.keys().next().value!) }
  if (process.env.SHEM_PROPERTY_DEBUG) t.then((x) => console.error(`# Effect Cluster: ${showS(c)}\n# ${show(x)}`))
  return Effect.promise(() => t!)
})
const triggerAtCheck = (c: SCase) => Effect.gen(function* () {
  return triggeredAt("Effect Cluster")(yield* srunOf(c))
})

// ---------------------------------------------------------------- the suite

const RUNS = runs(20)
const started = Date.now()
finish(Effect.gen(function* () {
  yield* property("(b) Effect Cluster (restarted while timers are pending): each timer due ends once, in any order, none early", cases, clockCheck,
    { runs: RUNS, maxShrinks: 0, display: showCase, shrink: shrinkCase, limit: "900 seconds", known: KNOWN_TIMERS })
  yield* property("(c) triggerAt(at) on Effect Cluster (restarted): past and now land at once, far ones never in the run, each once, in any order", scases, triggerAtCheck,
    { runs: RUNS, maxShrinks: 0, display: showS, shrink: shrinkS, limit: "900 seconds", known: KNOWN_SCHEDULE })
  console.log(`# ${stats.cases} cases, ${stats.timers} timers (${stats.special} of special durations, ${stats.ties} tied with a sibling, ${stats.cancels} cancelling one, ${stats.slow} slow), ${stats.restarts} restarts, ${stats.triggerAts} calls triggered at a time; timers on Effect Cluster ran in ${Date.now() - started} ms`)
}) as Effect.Effect<void>)
