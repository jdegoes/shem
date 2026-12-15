/**
 * Property suite: combined faults (pass 108). The programs, actors and reference interpreter are `restarts.ts`'s
 * (copied, as `crashes.ts` copies them: that file runs its suite when loaded; keep them in step), with one more step
 * kind, `feed x`: a call to B's `feed`, a stream whose elements come one per turn (each after a 1 ms timer) before
 * its end, so a fault can fall between two elements, or between the last element and the end.
 *
 * Each case runs under a fault schedule whose shapes are enumerated (decision 289): one fault, or two, of
 *
 * - `restart`: the process dies (every later store write lost) and a new provider is built over the same store;
 * - `refuse`: the store refuses one write (full or busy: it throws);
 * - `interrupt`: the client's awaited call of the latest program still running is interrupted;
 * - `delay`: the network delays and reorders (local: the next function answers each wait 0 to 25 ms more; Http: the
 *   next requests each wait 0 to 25 ms before they reach the server);
 * - `failed send` (Http only): the next request fails in the network, lost before the server (the request) or after
 *   it (the response), at random;
 *
 * each at a point of the same shapes: `mid-turn` (at a write a turn holds before its snapshot: a triggered request's,
 * a timer's or a creation's entry), `between save and send` (at an actor's snapshot: a `refuse` refuses that save, a
 * `restart` dies just after it lands, before what the turn sends is stored anywhere), `during recovery` (at a write a
 * provider makes while it is built after a restart, or in the 30 ms after: every such case restarts once halfway).
 * The fault falls at a write drawn within the shape (a fraction of the eligible writes a run without faults makes).
 *
 * Checks, once everything settled, A's root interrupted what it holds, and one more restart (no fault) read back:
 *
 * - (a) the interpreter's outcome: every program no fault perturbed is heard ended exactly as the interpreter's end, and the
 *   Sink holds its tells once each (re-sent requests are at least once, deduplicated by handle as in `restarts.ts`);
 *   a program a fault perturbed (an `interrupt`, a `refuse` of a request's turn: its caller hears interruption, a
 *   `failed send` of its call) is heard ended at most once, and the Sink holds only its tells;
 * - no element after an end: a `feed`'s elements and end are logged together, so a lost, repeated or late element
 *   shows in its log entry;
 * - durable: the last restart reads back the same;
 * - no leaked store entry once quiescent: no `~timer/` (an interrupted sleep's timer included), no `~triggered/`,
 *   and no actor's snapshot keeps `emitted` elements of an invocation it no longer serves.
 *
 * Pass 110: a `twins x` step (two sleeps set in one turn) and a store that cannot list its ids (`memory-durable, cannot
 * list ids`: timers and triggered requests each in one entry, `~timers` and `~triggered`, checked for leaks too).
 *
 * Pass 111: an `frecv x` step (a request node to a function that receives, its opening turn sending the element) and a
 * third fault target, `a sending turn`: a `restart` or `refuse` falls at the snapshot of a turn that opens a request and
 * sends it an element (`request`, `frecv`), so a restart dies just after it lands, before the element goes anywhere.
 *
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_SCRATCH` (SQLite's folder), `SHEM_PROPERTY_DEBUG` prints each run
 * on stderr, `SHEM_FAULTS_ONLY=local|http`, `SHEM_FAULTS_CASE=<case JSON>` runs one case (`SHEM_FAULTS_LOUD`: with the
 * providers' log).
 */
import { Cause, Context, Effect, Exit, Fiber, Layer, Option, Schema, Scope } from "effect"
import { mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Call, Fn, Http, Invocation, Method, ShemProvider, Timer } from "../../src/shem/index.js"
import type { Failure } from "./common.js"
import { fail, finish, seed, show, inContext } from "./common.js"
import type { Row } from "./shapes.js"
import { combinations, Coverage, dimension, fastMode, pick, rng, seedOf, shapePass } from "./shapes.js"
import { tempDir } from "../temp.js"

// ---------------------------------------------------------------- programs (restarts.ts's, and `feed`)

type StepKind = "fn" | "sleep" | "work" | "note" | "read" | "mode" | "many" | "spawn" | "cancel" | "tell" | "feed" | "cut" | "crash" | "fail" | "hold"
  | "linked" | "request" | "stopping" | "emitFor" | "succeedFor" | "failFor" | "hsched" | "htrig" | "twins" | "frecv"
interface Step { readonly t: StepKind; readonly x: number; readonly xs: ReadonlyArray<number> }
interface Prog { readonly n: number; readonly steps: ReadonlyArray<Step> }
const StepS = Schema.Struct({ t: Schema.String, x: Schema.Number, xs: Schema.Array(Schema.Number) })
const ProgS = Schema.Struct({ n: Schema.Number, steps: Schema.Array(StepS) })

// ---------------------------------------------------------------- the actors

const F = Fn.define("flf", { argument: { x: Schema.Number }, result: Schema.Number, error: Schema.String })
const Double = Fn.define("fldbl", { argument: { x: Schema.Number }, result: Schema.Number })
const Negate = Fn.define("flneg", { argument: { x: Schema.Number }, result: Schema.Number })
/** Effect code a handler runs through a function (handlers have no `triggerAt` or `trigger` of their own): a scheduled
 *  call, 2 ms ahead, and a trigger, each of the Sink's `note` (pass 109). */
const HSched = Fn.define("flhsched", { argument: { s: Schema.String } })
const HTrig = Fn.define("flhtrig", { argument: { s: Schema.String } })
/** A function that receives (pass 111): a request node's opening turn sends it one element, 4; it answers 4 * 10 + 2. */
const FRecv = Fn.define("flfrecv", { argument: { x: Schema.Number }, receives: Schema.Number, result: Schema.Number })
const Kid = Actor.define("flkid", { make: { start: Schema.Number }, methods: { value: { result: Schema.Number } } })
const Sink = Actor.define("flsink", { methods: { note: { argument: { s: Schema.String } }, log: { result: Schema.Array(Schema.String) } } })
const B = Actor.define("flb", {
  make: { k: Schema.String },
  methods: {
    note: { argument: { s: Schema.String } },
    read: { result: Schema.String },
    work: { argument: { x: Schema.Number }, result: Schema.Number, error: Schema.String },
    feed: { argument: { x: Schema.Number }, emits: Schema.Number, result: Schema.Number },
    burst: { argument: { x: Schema.Number }, emits: Schema.Number, result: Schema.Number },
    // (pass 109) a linked child; a request node sending an element (`send`, `received`); a stopping turn; an
    // invocation another method ends (`emitFor`, `succeedFor`, `failFor`), and that method
    lnk: { argument: { x: Schema.Number }, result: Schema.Number },
    recv: { argument: { x: Schema.Number }, receives: Schema.Number, result: Schema.Number },
    stp: { argument: { x: Schema.Number }, emits: Schema.Number, result: Schema.Number },
    wait: { argument: { x: Schema.Number, how: Schema.String }, emits: Schema.Number, result: Schema.Number, error: Schema.String },
    poke: { argument: { x: Schema.Number, how: Schema.String } }
  }
})
const A = Actor.define("fla", {
  methods: {
    go: { argument: ProgS, result: Schema.String, error: Schema.String },
    status: { result: Schema.Struct({ endLog: Schema.Number, open: Schema.Number }) },
    stopAll: { result: Schema.Number },
    log: { result: Schema.Array(Schema.String) }
  }
})

const fOf = (x: number): string => x % 5 === 4 ? `ef${x}` : x % 7 === 6 ? "i" : `${2 * x + 1}`
const outcome = (exit: Exit.Exit<unknown, unknown>): string =>
  Exit.isSuccess(exit) ? (exit.value === undefined ? "u" : String(exit.value)) : Exit.hasInterrupts(exit) ? "i" : `e${String(Option.getOrUndefined(Exit.findErrorOption(exit)))}`
/** How many elements `feed x` emits, and the log entry its call makes. */
const feedCount = (x: number) => 1 + (x % 3)
const feedEntry = (x: number) => `d:${Array.from({ length: feedCount(x) }, (_, i) => x * 10 + i).join(",")}:${feedCount(x)}`

const Logged = Schema.Struct({ seen: Schema.Array(Schema.String), log: Schema.Array(Schema.String) })
// (a note a function sends, triggered at a time or at once, is deduplicated by its content: the function runs at least once,
// each run a new caller, pass 109)
const noted = ({ state, argument, caller }: any) => state.seen.includes(caller.id) || (/:[hg]\d/.test(argument.s) && state.log.includes(argument.s)) ? [] : { state: { seen: [...state.seen, caller.id], log: [...state.log, argument.s] } }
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
    }),
    // (two elements in its first turn, then a sleep that never ends: its caller ends it on the first element)
    burst: (Method.implement(B.methods.burst) as any)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ argument, emit, request }: any) => [emit(argument.x * 10), emit(argument.x * 10 + 1), request.t({ millis: NEVER })], response: { t: ({ succeed }: any) => [succeed(0)] } }
    }),
    // (pass 109) a linked sleep that never ends, removed with the invocation once its function answers
    lnk: (Method.implement(B.methods.lnk) as any)({
      calls: { w: Call.linked(Timer.Sleep), f: Call.one(F) },
      startWith: { w: () => ({ millis: NEVER }) },
      on: { start: ({ argument, request }: any) => [request.f({ x: argument.x })], response: { f: ({ response, succeed }: any) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    }),
    // (the element its caller's request node sends, received: the answer)
    recv: (Method.implement(B.methods.recv) as any)({ on: { received: ({ element, succeed }: any) => [succeed(Number(element) * 10 + 1)] } }),
    // (a linked sleep of 1 to 3 ms: once it ends, the invocation's stopping turn emits and answers)
    stp: (Method.implement(B.methods.stp) as any)({
      calls: { w: Call.linked(Timer.Sleep) },
      startWith: { w: (a: { x: number }) => ({ millis: 1 + (a.x % 3) }) },
      on: { stop: ({ argument, reason, emit, succeed }: any) => reason.kind === "child" ? [emit(argument.x), succeed(argument.x + 100)] : [] }
    }),
    // (an invocation with nothing of its own to do: it pokes its own actor, whose `poke` ends it)
    wait: (Method.implement(B.methods.wait) as any)({
      calls: { poke: Call.one(B.methods.poke) },
      on: { start: ({ argument, self, trigger }: any) => [trigger.poke({ x: argument.x, how: argument.how }, self)] }
    }),
    poke: ({ serving, argument, emitFor, succeedFor, failFor }: any) => Object.values(serving.wait).flatMap((h) =>
      argument.how === "emitFor" ? [emitFor(h, argument.x), succeedFor(h, argument.x + 7)] : argument.how === "succeedFor" ? [succeedFor(h, argument.x + 7)] : [failFor(h, `pf${argument.x}`)]),
    // (one element per turn, each after a 1 ms timer, then the end after one more)
    // (for an odd x, a quiet turn, sending nothing, after each element: the callee saves once its caller holds them all)
    feed: (Method.implement(B.methods.feed) as any)({
      state: Schema.Struct({ x: Schema.Number, i: Schema.Number, q: Schema.Boolean }),
      calls: { t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }: any) => ({ state: { x: argument.x, i: 0, q: false }, do: [request.t({ millis: 1 })] }),
        response: {
          t: ({ state, emit, request, succeed }: any) => state.x % 2 === 1 && state.i > 0 && !state.q
            ? { state: { ...state, q: true }, do: [request.t({ millis: 1 })] }
            : state.i < feedCount(state.x)
            ? { state: { x: state.x, i: state.i + 1, q: false }, do: [emit(state.x * 10 + state.i), request.t({ millis: 1 })] }
            : [succeed(feedCount(state.x))]
        }
      }
    })
  }
})

const GoState = Schema.Struct({ n: Schema.Number, steps: Schema.Array(StepS), pc: Schema.Number, log: Schema.Array(Schema.String), got: Schema.Array(Schema.String), pending: Schema.Number })
type GoSt = { n: number; steps: ReadonlyArray<Step>; pc: number; log: ReadonlyArray<string>; got: ReadonlyArray<string>; pending: number }
const NEVER = 1e9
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
      case "feed": st.got = []; out.push(ctx.request.fd({ x: s.x }, bId)); return { state: st, do: out }
      case "cut": out.push(ctx.request.u({ x: s.x }, bId)); return { state: st, do: out }
      case "crash": throw new Error("planned crash")
      case "fail": out.push(ctx.fail(`${st.n}|${st.log.join(" ")}`)); return { state: st, do: out }
      case "hold": out.push(tell(`${st.n}:held:${st.log.join(" ")}`), ctx.request.z({ millis: NEVER })); return { state: st, do: out }
      case "linked": out.push(ctx.request.lk({ x: s.x }, bId)); return { state: st, do: out }
      case "request": out.push(ctx.request.rq({ x: s.x }, bId)); return { state: st, do: out }
      case "frecv": out.push(ctx.request.fq({ x: s.x })); return { state: st, do: out }
      case "stopping": out.push(ctx.request.sp({ x: s.x }, bId)); return { state: st, do: out }
      case "emitFor": case "succeedFor": case "failFor": out.push(ctx.request.wt({ x: s.x, how: s.t }, bId)); return { state: st, do: out }
      case "hsched": out.push(ctx.request.hs({ s: `${st.n}:h${s.x}` })); return { state: st, do: out }
      case "htrig": out.push(ctx.request.hg({ s: `${st.n}:g${s.x}` })); return { state: st, do: out }
      // (pass 110) two sleeps set in one turn (a store that cannot list its ids kept only the last)
      case "twins": out.push(ctx.request.zz({ millis: 1 + (s.x % 5) }), ctx.request.zz({ millis: 2 + (s.x % 7) })); st.pending = 2; return { state: st, do: out }
    }
  }
  out.push(ctx.succeed(`${st.n}|${st.log.join(" ")}`))
  return { state: st, do: out }
}
const go = (Method.implement(A.methods.go) as any)({
  state: GoState,
  modes: { dbl: Double, neg: Negate },
  calls: {
    f: Call.one(F), z: Call.one(Timer.Sleep), w: Call.one(B.methods.work), nt: Call.one(B.methods.note), r: Call.one(B.methods.read),
    many: Call.many(F), mk: Call.one(Actor.create(Kid)), kv: Call.one(Kid.methods.value),
    l: Call.one(Timer.Sleep), cf: Call.one(F), fd: Call.one(B.methods.feed), u: Call.one(B.methods.burst),
    lk: Call.one(B.methods.lnk), sp: Call.one(B.methods.stp), wt: Call.one(B.methods.wait), hs: Call.one(HSched), hg: Call.one(HTrig),
    zz: Call.many(Timer.Sleep), note: Call.one(Sink.methods.note),
    // (a request node: its opening turn sends the callee one element, 4)
    rq: Call.one((Call.handled as any)(B.methods.recv, { on: { start: ({ callee, send }: any) => [send(callee, 4)] } })),
    // (pass 111: the same, to a function that receives)
    fq: Call.one((Call.handled as any)(FRecv, { on: { start: ({ callee, send }: any) => [send(callee, 4)] } }))
  },
  on: {
    start: (ctx: any) => proceed(ctx, { n: ctx.argument.n, steps: ctx.argument.steps, pc: 0, log: [], got: [], pending: 0 }, []),
    emitted: {
      fd: (ctx: any) => ({ state: { ...ctx.state, got: [...ctx.state.got, String(ctx.element)] } }),
      // (the first element ends the request: the caller interrupts it, the callee's second element and its sleep with it)
      u: (ctx: any) => ctx.calls.u ? proceed(ctx, ctx.state, [`u:${String(ctx.element)}`], [ctx.interrupt(ctx.calls.u)]) : undefined
    },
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
      zz: (ctx: any) => {
        const st = ctx.state as GoSt
        if (st.pending > 1) return { state: { ...st, pending: st.pending - 1 } }
        return proceed(ctx, { ...st, pending: 0 }, ["Z"])
      },
      mk: (ctx: any) => Exit.isSuccess(ctx.response) ? [ctx.request.kv(undefined, ctx.response.value)] : proceed(ctx, ctx.state, [`k:${outcome(ctx.response)}`]),
      kv: (ctx: any) => proceed(ctx, ctx.state, [`k:${outcome(ctx.response)}`]),
      l: (ctx: any) => ({ state: { ...ctx.state, log: [...ctx.state.log, `L:${outcome(ctx.response)}`] } }),
      cf: (ctx: any) => proceed(ctx, ctx.state, [`c:${outcome(ctx.response)}`], ctx.calls.l ? [ctx.interrupt(ctx.calls.l)] : []),
      fd: (ctx: any) => proceed(ctx, { ...ctx.state, got: [] }, [`d:${ctx.state.got.join(",")}:${outcome(ctx.response)}`]),
      // (heard only if it ended before an element: refused, say)
      u: (ctx: any) => proceed(ctx, ctx.state, [`u:${outcome(ctx.response)}`]),
      lk: (ctx: any) => proceed(ctx, ctx.state, [`l:${outcome(ctx.response)}`]),
      rq: (ctx: any) => proceed(ctx, ctx.state, [`q:${outcome(ctx.response)}`]),
      fq: (ctx: any) => proceed(ctx, ctx.state, [`fq:${outcome(ctx.response)}`]),
      // (a stream's elements are not checked here: whether one arriving after its end is delivered is not decided yet)
      sp: (ctx: any) => proceed(ctx, ctx.state, [`p:${outcome(ctx.response)}`]),
      wt: (ctx: any) => proceed(ctx, ctx.state, [`w:${outcome(ctx.response)}`]),
      hs: (ctx: any) => proceed(ctx, ctx.state, [`h:${outcome(ctx.response)}`]),
      hg: (ctx: any) => proceed(ctx, ctx.state, [`g:${outcome(ctx.response)}`])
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

/** The network's delay on function answers (the `delay` fault): how many answers still wait, and the run's random
 *  stream their lengths are drawn from (`onCase` sets it, from the seed and the case: a failing case replays). */
const slow = { left: 0, rand: rng(0) }
const extra = () => slow.left > 0 ? (slow.left--, Math.floor(slow.rand() * 26)) : 0
const functions = Layer.mergeAll(
  (Fn.implement(F) as any)(({ x }: { x: number }) => Effect.andThen(Effect.sleep(extra()),
    x % 5 === 4 ? Effect.fail(`f${x}`) : x % 7 === 6 ? Effect.die(new Error("planned defect")) : Effect.as(Effect.sleep(`${(x % 3) * 2} millis`), 2 * x + 1))),
  (Fn.implement(Double) as any)(({ x }: { x: number }) => Effect.as(Effect.sleep(extra()), 2 * x)),
  (Fn.implement(Negate) as any)(({ x }: { x: number }) => Effect.as(Effect.sleep(extra()), -x)),
  // (Effect code a handler runs through a function: its provider's own client, triggered for 2 ms ahead, or at once)
  (Fn.implement(HSched) as any)(({ s }: { s: string }) => Actor.client(Sink)().note.triggerAt(new Date(Date.now() + 2), { s })),
  (Fn.implement(HTrig) as any)(({ s }: { s: string }) => Actor.client(Sink)().note.trigger({ s })),
  (Fn.implement(FRecv) as any)(() => Fn.fold(0, (_: number, n: number) => Cause.Done(n * 10 + 2)))) as unknown as Layer.Layer<never>

// ---------------------------------------------------------------- the reference interpreter

interface Expected { readonly endLog: ReadonlyArray<string>; readonly sink: ReadonlyArray<string>; readonly holds: number; readonly tells: ReadonlyArray<string> }
/** What one program does: its end (if ended hears one), the Sink's entries, whether it holds; and its tells, in order. */
/** One program: its ended entry (none if it crashes or holds), its Sink entries, and its tells in order; `refused`:
 *  the step whose request the store refused (its caller hears interruption: the step's outcome is `i`). */
interface One { readonly endLog?: string; readonly sink: ReadonlyArray<string>; readonly tells: ReadonlyArray<string>; readonly holds: boolean }
/** `ranBefore`: the refused step is a call triggered at a time or a trigger (`hsched`, `htrig`) whose function ran once and
 *  sent its call, its answer then lost with a restart (the caller's turn applying it refused, say); re-sent at least
 *  once (the guide's "re-sending unfinished requests ... at least once"), the run again had its store write refused,
 *  so the caller hears interruption while the first run's call still lands (pass 117). */
const referenceOne = (p: Prog, refused?: number, ranBefore = false): One => {
  const log: Array<string> = [], blog: Array<string> = [], sink: Array<string> = [], tells: Array<string> = []
  let turn: Array<string> = []
  const commit = () => { sink.push(...turn); tells.push(...turn); turn = [] }
  let endLog: string | undefined, holds = false, ended = false
  p.steps.forEach((s, j) => {
    if (ended) return
    if (s.t !== "tell" && s.t !== "crash" && !(s.t === "many" && s.xs.length === 0)) commit()
    const i = j === refused
    switch (s.t) {
      case "fn": log.push(`f:${fOf(s.x)}`); break
      case "sleep": log.push("z"); break
      case "work": { const r = fOf(s.x); log.push(i ? "w:i" : `w:${r.startsWith("e") || r === "i" ? `ebw${s.x}` : r}`); break }
      case "note": if (!i) blog.push(`s${s.x}`); log.push(i ? "n:i" : "n:u"); break
      case "read": log.push(i ? "r:i" : `r:${blog.join(",")}`); break
      case "mode": log.push(`m:${s.x % 2 === 0 ? 2 * s.x : -s.x}`); break
      case "many": log.push(`M:${s.xs.map(fOf).sort().join(",")}`); break
      case "spawn": log.push(i ? "k:i" : `k:${s.x * 10}`); break
      case "cancel": log.push(`c:${fOf(s.x)}`); break
      case "tell": turn.push(`${p.n}:t${s.x}`); break
      case "feed": log.push(i ? "d::i" : feedEntry(s.x)); break
      case "cut": log.push(i ? "u:i" : `u:${s.x * 10}`); break
      case "crash": turn = []; ended = true; break
      case "fail": endLog = `e${p.n}|${log.join(" ")}`; ended = true; break
      case "hold": sink.push(`${p.n}:held:${log.join(" ")}`); holds = true; ended = true; break
      case "linked": { const r = fOf(s.x); log.push(i ? "l:i" : `l:${r.startsWith("e") || r === "i" ? -1 : r}`); break }
      case "request": log.push(i ? "q:i" : "q:41"); break
      case "frecv": log.push("fq:42"); break
      case "stopping": log.push(i ? "p:i" : `p:${s.x + 100}`); break
      case "emitFor": case "succeedFor": log.push(i ? "w:i" : `w:${s.x + 7}`); break
      case "failFor": log.push(i ? "w:i" : `w:epf${s.x}`); break
      // (sent by the function, not by the turn: kept whatever the program does next)
      // (a store refusing the write that keeps the call triggered at a time or the trigger fails it, and the function with it:
      // its caller hears interruption, and nothing reaches the Sink, pass 111)
      case "hsched": if (i) { log.push("h:i"); if (ranBefore) { sink.push(`${p.n}:h${s.x}`); tells.push(`${p.n}:h${s.x}`) } break } log.push("h:u"); sink.push(`${p.n}:h${s.x}`); tells.push(`${p.n}:h${s.x}`); break
      case "htrig": if (i) { log.push("g:i"); if (ranBefore) { sink.push(`${p.n}:g${s.x}`); tells.push(`${p.n}:g${s.x}`) } break } log.push("g:u"); sink.push(`${p.n}:g${s.x}`); tells.push(`${p.n}:g${s.x}`); break
      case "twins": log.push("Z"); break
    }
  })
  if (!ended) { commit(); endLog = `${p.n}|${log.join(" ")}` }
  return { ...(endLog !== undefined ? { endLog } : {}), sink, tells, holds }
}
/** The steps whose request goes to an actor (a turn the store may refuse, its caller then hearing interruption). */
const REQUESTS: ReadonlyArray<StepKind> = ["work", "note", "read", "spawn", "feed", "cut", "linked", "request", "stopping", "emitFor", "succeedFor", "failFor"]
/** And the steps whose function writes to the store from Effect code (the timer of a call triggered at a time, a trigger kept until
 *  applied, pass 111): a refused write fails the function, its caller hearing interruption. */
const REFUSABLE: ReadonlyArray<StepKind> = [...REQUESTS, "hsched", "htrig"]
const reference = (progs: ReadonlyArray<Prog>): Expected => {
  const ones = progs.map((p) => referenceOne(p))
  return {
    endLog: ones.flatMap((o) => o.endLog !== undefined ? [o.endLog] : []).sort(), sink: ones.flatMap((o) => o.sink).sort(),
    holds: ones.filter((o) => o.holds).length, tells: ones.flatMap((o) => o.tells)
  }
}

// ---------------------------------------------------------------- the fault schedule

const LOCAL_FAULTS = ["restart", "refuse", "interrupt", "delay"] as const
const HTTP_FAULTS = ["restart", "refuse", "interrupt", "delay", "failed send"] as const
type FaultKind = (typeof HTTP_FAULTS)[number]
const POINTS = ["mid-turn", "between save and send", "during recovery"] as const
type Point = (typeof POINTS)[number]
const KINDS = ["fn", "sleep", "work", "note", "read", "mode", "many", "spawn", "cancel", "tell", "feed", "cut", "linked", "request", "stopping", "emitFor", "succeedFor", "failFor", "hsched", "htrig", "twins", "frecv"] as const
const ENDS = ["end", "fail", "crash", "hold"] as const
type Where = "memory-durable" | "memory-durable, cannot list ids" | "SQLite" | "Http"
/** A fault, at its `at`-th eligible write; a `refuse` aimed at `an element's turn` falls at the `at`-th turn applying
 *  a stream's element (a caller's snapshot whose element count moved), whatever the point. */
interface Fault { readonly kind: FaultKind; readonly at: number; readonly target?: "element" | "sending" }
/** (pass 111) `a sending turn`: a `restart` or `refuse` falls at the `at`-th snapshot of a turn that opens a request and
 *  sends it an element (`request`, `frecv`): a restart dies just after it lands, before what it sends goes anywhere. */
const TARGETS = ["the eligible write", "an element's turn", "a sending turn"] as const
interface Case { readonly where: Where; readonly progs: ReadonlyArray<Prog>; readonly waits: ReadonlyArray<number>; readonly point: Point; readonly faults: ReadonlyArray<Fault> }

/** A program with step `kind` and end `end`, and 0 to 2 more steps (the representative within the shape). */
const progOf = (r: () => number, n: number, kind: StepKind, end: string): Prog => {
  const k = (m: number) => Math.floor(r() * m)
  const stepOf = (t: StepKind): Step => ({ t, x: t === "sleep" ? k(25) : k(30), xs: t === "many" ? Array.from({ length: k(4) }, () => k(30)) : [] })
  const steps: Array<Step> = []
  let cancelled = kind === "cancel"
  const more = k(3)
  for (let i = 0; i < more; i++) {
    const t = pick(r, ["fn", "sleep", "note", "tell", "feed", "cut", "cancel", "work", "linked", "request", "stopping", "emitFor", "failFor", "hsched", "htrig", "twins", "frecv"] as const)
    if (t === "cancel" && cancelled) continue
    if (t === "cancel") cancelled = true
    steps.push(stepOf(t))
  }
  steps.splice(k(steps.length + 1), 0, stepOf(kind))
  if (end !== "end") steps.push({ t: end as StepKind, x: 0, xs: [] })
  // (a program's tells each distinct: the Sink's entries are checked once each, and two tells of one value read as one
  // told twice, pass 110)
  const told = new Set<number>()
  return { n, steps: steps.map((s) => { if (s.t !== "tell") return s; let x = s.x; while (told.has(x)) x = (x + 1) % 30; told.add(x); return { ...s, x } }) }
}

// ---------------------------------------------------------------- the store that fails

type StoreService = ShemProvider.Store["Service"]
/** What a run's faults do, and what they did. */
interface Injector {
  readonly point: Point
  readonly faults: ReadonlyArray<Fault>
  /** eligible writes so far (the faults fall at their `at`-th), and turns applying an element so far */
  count: number
  elements: number
  /** turns that opened a request and sent it an element so far, and each actor's last such openings */
  sending: number
  readonly opened: Map<string, number>
  /** each actor's last element counts (`got`), to tell a turn applying an element */
  readonly got: Map<string, string>
  fired: Array<string>
  dead: boolean
  recovering: boolean
  /** the actions a fired fault takes beside the store (an interrupt, a delay, a failed send) */
  readonly act: (kind: FaultKind) => void
}
const isSnapshot = (key: string) => !key.startsWith("~") && !key.startsWith("shem-init:")
const eligible = (inj: Injector, key: string, op: "save" | "remove" | "clients"): boolean =>
  // (a store that cannot list its ids keeps them all in one entry each, `~triggered` and `~timers`, pass 110)
  inj.point === "mid-turn" ? op === "save" && (key.startsWith("~triggered/") || key.startsWith("~timer/") || key === "~triggered" || key === "~timers" || key.startsWith("shem-init:"))
  : inj.point === "between save and send" ? op === "save" && isSnapshot(key)
  : inj.recovering
/** A store over `inner` whose faults fall at their eligible writes. */
const faulty = (inner: StoreService, inj: Injector): StoreService => {
  const write = <X extends Array<unknown>>(f: ((...a: X) => Effect.Effect<void, unknown>) | undefined, op: "save" | "remove" | "clients", keyOf: (...a: Array<any>) => string) => f && ((...a: X) => Effect.suspend(() => {
    if (inj.dead) return Effect.void
    const key = keyOf(...a)
    let refuse = false, die = false
    // (a turn applying an element: the caller's snapshot holds a new element count)
    if (op === "save" && isSnapshot(key)) {
      const v = String(a[1] ?? "")
      const at = v.indexOf("\"got\":")
      const got = at < 0 ? "" : v.slice(at, v.indexOf("}", at) + 1)
      if (got !== "" && got !== (inj.got.get(key) ?? "")) {
        inj.elements++
        for (const fl of inj.faults) if (fl.target === "element" && fl.at === inj.elements) { inj.fired.push(`refuse at an element's turn of ${key.slice(0, 40)}`); refuse = true }
      }
      // (only once stored: a refused turn's count is not the actor's)
      if (!refuse) inj.got.set(key, got)
      // (a turn that opened a request to a receiving callee, which its opening turn sends an element)
      const opens = (v.match(/"name":"(recv|flfrecv)"/g) ?? []).length
      if (opens > (inj.opened.get(key) ?? 0)) {
        inj.sending++
        for (const fl of inj.faults) if (fl.target === "sending" && fl.at === inj.sending) {
          inj.fired.push(`${fl.kind} at a sending turn of ${key.slice(0, 40)}`)
          if (fl.kind === "refuse") refuse = true; else if (fl.kind === "restart") die = true
        }
      }
      if (!refuse) inj.opened.set(key, opens)
    }
    if (eligible(inj, key, op)) {
      inj.count++
      for (const fl of inj.faults) if (fl.target !== "element" && fl.at === inj.count) {
        inj.fired.push(`${fl.kind} at ${op} ${key.slice(0, 40)}`)
        if (fl.kind === "refuse") refuse = true
        else if (fl.kind === "restart") die = true
        else inj.act(fl.kind)
      }
    }
    if (process.env.SHEM_FAULTS_TRACE) process.stderr.write(`# ${refuse ? "refused" : die ? "died at" : "write"} ${op} ${key.slice(0, 40)} ${String(a[1] ?? "").replace(/[0-9a-f-]{36}/g, "H").slice(0, 300)}\n`)
    if (refuse) throw Object.assign(new Error(`the store is full (writing ${key})`), { code: "SQLITE_FULL" })
    return Effect.tap(f(...a), () => Effect.sync(() => { if (die) inj.dead = true }))
  }))
  return {
    ...inner,
    save: write(inner.save.bind(inner), "save", (k: string) => k)!,
    ...(inner.saveClients ? { saveClients: write(inner.saveClients.bind(inner), "clients", () => "~clients") } : {}),
    ...(inner.remove ? { remove: write((id: string) => inner.remove!(id), "remove", (k: string) => k) } : {})
  } as StoreService
}
/** A store in memory; `listing`: whether it lists its ids (and removes), or keeps timers and triggered requests each in
 *  one entry (pass 110). */
const mapStore = (listing = true): StoreService & { readonly map: Map<string, string> } => {
  const m = new Map<string, string>()
  let clients: string | undefined
  return { map: m, save: (id: string, s: string) => Effect.sync(() => { m.set(id, s) }), load: (id: string) => m.get(id), ...(listing ? { ids: () => [...m.keys()], remove: (id: string) => Effect.sync(() => { m.delete(id) }) } : {}), saveClients: (j: string) => Effect.sync(() => { clients = j }), loadClients: () => clients } as never
}

// ---------------------------------------------------------------- running a case

interface Run {
  readonly endLog: ReadonlyArray<string>; readonly sink: ReadonlyArray<string>; readonly rawSink: ReadonlyArray<string>
  readonly open: number; readonly settled: boolean
  readonly afterRestart: { readonly endLog: ReadonlyArray<string>; readonly sink: ReadonlyArray<string> }
  /** programs a fault interrupted (their invocation, through the client); programs whose start a fault cut (a
   *  submission refused or cut short by a death, a call cut by a restart or lost in the network: run once or not);
   *  refusals that fell (each may refuse one request's turn, its caller hearing interruption); and how each program's
   *  client call stood when everything settled */
  readonly interrupted: ReadonlyArray<number>; readonly cut: ReadonlyArray<number>; readonly refusals: number
  readonly heard: Readonly<Record<number, string>>
  readonly elements: number
  readonly sending: number
  readonly leaks: ReadonlyArray<string>
  readonly fired: ReadonlyArray<string>
  readonly eligible: number
  readonly troubles: ReadonlyArray<string>
}
const quiet = <X, E>(body: Effect.Effect<X, E>): Effect.Effect<X, E> => process.env.SHEM_FAULTS_LOUD ? body : Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  const keep = () => {}
  console.log = keep; console.error = keep; console.warn = keep; console.info = keep
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
// (the Sink hosted once, and given to the functions too: the handler's triggerAt and trigger reach it through a client)
const sinkHost = (ShemProvider.host as any)(sink) as Layer.Layer<never, never, any>
const hostedFunctions = functions.pipe(Layer.provideMerge(sinkHost)) as unknown as Layer.Layer<never, never, any>
const app = Layer.mergeAll((ShemProvider.host as any)(a).pipe(Layer.provide(hostedFunctions)), (ShemProvider.host as any)(b).pipe(Layer.provide(hostedFunctions)),
  sinkHost, (ShemProvider.host as any)(kid)) as unknown as Layer.Layer<never, never, ShemProvider.ShemProvider>
const stats = { runs: 0, fired: new Map<string, number>(), perturbed: 0, variants: 0 }

/** One run of `c` (`clean`: no fault falls, only counted). */
const onCase = (c: Case, clean: boolean): Effect.Effect<Run> => quiet(Effect.gen(function* (): Generator<any, Run, any> {
  // (the run's randomness, the network's delays and whether a lost request reached the server, from a stream of the
  // seed and the case: a failing case replays, SHEM_FAULTS_CASE included)
  const rand = rng(seedOf(`${seed}:faults:run:${clean ? "clean" : "faulted"}:${JSON.stringify(c)}`))
  slow.rand = rand
  const http = c.where === "Http"
  const dir = c.where === "SQLite" ? tempDir(join(scratch, "shem-faults-")) : undefined
  const outer = yield* Scope.make()
  const inner: StoreService & { readonly map?: Map<string, string> } = c.where === "SQLite"
    ? Context.get(yield* Layer.buildWithScope(ShemProvider.sqliteStore(join(dir!, "shem.db")) as unknown as Layer.Layer<ShemProvider.Store>, outer), ShemProvider.Store) as StoreService
    : mapStore(c.where !== "memory-durable, cannot list ids")
  const interrupted = new Set<number>()
  /** how each program's client call ended, so far (local: its attached receipt) */
  const heard = new Map<number, string>()
  const running = new Map<number, Fiber.Fiber<unknown, unknown>>()
  const cut = new Set<number>()
  /** Http: the network's state (requests to delay, a request to fail) */
  const net = { delay: 0, fail: 0 }
  const inj: Injector = {
    point: c.point, faults: clean ? [] : c.faults, count: 0, elements: 0, sending: 0, opened: new Map(), got: new Map(), fired: [], dead: false, recovering: false,
    act: (kind) => {
      if (kind === "interrupt") {
        // (the latest program whose call still runs; interrupted from outside the store's write)
        const last = [...running.keys()].pop()
        if (last === undefined) return
        interrupted.add(last)
        const f = running.get(last)!
        setTimeout(() => { Effect.runFork(Fiber.interrupt(f)) }, 0)
      } else if (kind === "delay") { slow.left = 6; net.delay = 6 }
      else if (kind === "failed send") net.fail = 1
    }
  }
  const store = faulty(inner, inj)
  const server = () => app.pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store))) as unknown as Layer.Layer<never>
  let scope = yield* Scope.make()
  const build = (): Effect.Effect<Context.Context<never>> => !http ? Layer.buildWithScope(server(), scope) as never : Effect.gen(function* () {
    const sctx = yield* Layer.buildWithScope(server(), scope)
    const handle = yield* Effect.provide(Http.handler(A, Sink) as Effect.Effect<(r: Request) => Promise<Response>, never, any>, sctx) as Effect.Effect<(r: Request) => Promise<Response>>
    const fetch = async (input: string, init: RequestInit) => {
      if (net.delay > 0) { net.delay--; await new Promise((res) => setTimeout(res, Math.floor(rand() * 26))) }
      if (net.fail > 0 && String(input).includes("/go")) {
        net.fail--
        const raw = init?.body as unknown
        const body = typeof raw === "string" ? raw : raw instanceof Uint8Array || raw instanceof ArrayBuffer ? new TextDecoder().decode(raw) : ""
        const n = (() => { try { const j = JSON.parse(body) as { n?: number; argument?: { n?: number } }; return j.n ?? j.argument?.n } catch { return undefined } })()
        // (the program whose call it was may have run or not)
        if (n !== undefined) cut.add(n); else lostUnknown++
        // (lost before the server, or its answer lost after it)
        if (rand() < 0.5) throw new TypeError("fetch failed (the request was lost)")
        await handle(new Request(input, init))
        throw new TypeError("fetch failed (the response was lost)")
      }
      return handle(new Request(input, init))
    }
    return yield* Layer.buildWithScope((ShemProvider.remote as any)({ actors: [A, Sink] }).pipe(Layer.provideMerge(Http.provider("http://faults.test", { fetch: fetch as never }))) as unknown as Layer.Layer<never>, scope)
  }) as never
  let lostUnknown = 0
  let ctx = yield* build()
  /** Local: each program's receipt (submitted, durable), re-attached after a restart; Http: calls, which a restart
   *  cuts (not durable: the program may run or not, once at most). */
  const receipts = new Map<number, unknown>()
  const attach = (n: number) => Effect.gen(function* () {
    const fiber = yield* Effect.forkDetach(Effect.exit(Effect.flatMap(inCtx(Invocation.attach(A)(receipts.get(n) as never) as never), (call: any) => inCtx(call))))
    running.set(n, fiber as never)
    heard.delete(n)
    // (ended: no more to interrupt, unless a stop ended it, when it is attached again after the restart)
    Effect.runFork(Effect.flatMap(Fiber.await(fiber), (x) => Effect.sync(() => {
      if (running.get(n) !== (fiber as never)) return
      running.delete(n)
      const e = Exit.isSuccess(x) ? x.value as Exit.Exit<unknown, unknown> : undefined
      heard.set(n, e === undefined ? "lost" : Exit.isSuccess(e) ? "ended" : Exit.hasInterrupts(e) ? "interrupted" : "ended")
    })))
  })
  const restart = Effect.gen(function* () {
    const attached = [...running.keys()]
    if (http) for (const n of attached) cut.add(n)
    yield* Scope.close(scope, Exit.void)
    inj.dead = false; inj.recovering = true
    scope = yield* Scope.make(); ctx = yield* build()
    if (!http) for (const n of attached) yield* attach(n)
    else running.clear()
    yield* Effect.sleep(30)
    inj.recovering = false
  })
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const ca = () => Effect.succeed(inContext(Actor.client(A)(), inCtx)) as Effect.Effect<any, unknown>
  const troubles: Array<string> = []
  const safe = <X>(e: Effect.Effect<X, unknown>, otherwise: X, what: string): Effect.Effect<X> => Effect.map(Effect.exit(Effect.timeout(e, "3 seconds")), (x) => {
    if (Exit.isSuccess(x)) return x.value
    troubles.push(`${what} ended ${String(x.cause).split("\n")[0]!.slice(0, 200)}`)
    return otherwise
  })
  /** A read, tried again a few times: a refused write may refuse a read's own turn (its caller hears interruption). */
  const reading = <X>(e: () => Effect.Effect<X, unknown>, otherwise: X, what: string): Effect.Effect<X> => Effect.gen(function* () {
    for (let i = 0; i < 4; i++) {
      const x = yield* Effect.exit(Effect.timeout(e(), "3 seconds"))
      if (Exit.isSuccess(x)) return x.value
      yield* Effect.sleep(250)
    }
    return yield* safe(e(), otherwise, what)
  })
  const wait = (ms: number) => Effect.gen(function* () {
    for (let t = 0; t <= ms; t += 2) { if (inj.dead) yield* restart; yield* Effect.sleep(2) }
    if (inj.dead) yield* restart
  })
  // (a recovery to fall in: one restart halfway, in the run without faults too, so the eligible writes are counted)
  const forcedRestart = c.point === "during recovery"
  const body = Effect.gen(function* (): Generator<any, Run, any> {
    for (let i = 0; i < c.progs.length; i++) {
      const p = c.progs[i]!
      if (inj.dead) yield* restart
      if (http) {
        const fiber = yield* Effect.forkDetach(Effect.tap(Effect.exit(Effect.flatMap(ca(), (x) => inCtx(x.go(p)))), (e) => Effect.sync(() => {
          running.delete(p.n)
          // (answered after the process died, before the restart: the dead process ran on in memory, as a real one
          // would not, and answered a turn whose writes are lost; such a program may have run or not, pass 110)
          if (inj.dead) cut.add(p.n)
          heard.set(p.n, Exit.isSuccess(e) ? "ended" : Exit.hasInterrupts(e) ? "interrupted" : "failed")
        })))
        running.set(p.n, fiber as never)
      } else {
        const receipt = yield* Effect.exit(Effect.timeout(Effect.flatMap(ca(), (x) => inCtx(x.go.submit(p))), "3 seconds"))
        // (a submission the store refused, or one a death cut short, may have run or not)
        if (Exit.isFailure(receipt) || inj.dead) cut.add(p.n)
        if (Exit.isSuccess(receipt)) { receipts.set(p.n, receipt.value); if (!inj.dead) yield* attach(p.n) }
      }
      // (the recovery while the first program is surely in flight: its requests re-sent, its timers re-armed)
      yield* wait(forcedRestart && i === 0 ? 3 : c.waits[i]!)
      if (forcedRestart && i === 0) yield* restart
    }
    const want = reference(c.progs)
    let settled = false
    for (let t = 0; t < 6000; t += 10) {
      if (inj.dead) yield* restart
      const st = yield* safe(Effect.flatMap(ca(), (x) => inCtx(x.status())), { endLog: -1, open: -1 }, "status")
      const sk = yield* safe(inCtx(Actor.client(Sink)().log()), [] as ReadonlyArray<string>, "the Sink's log")
      const slack = inj.fired.length + cut.size + lostUnknown
      // (and every program that does not hold has ended, as its client heard: a refused turn retried later is waited for)
      // (one that holds is waited for until it tells the Sink it holds: a refused turn retried later delayed it, and A's
      // root interrupted it before it got there, a flaw of the test, not of Shem, pass 115)
      const waiting = c.progs.some((p) => running.has(p.n) && (!p.steps.some((x) => x.t === "hold") || !sk.some((x) => x.startsWith(`${p.n}:held:`))))
      if (!waiting && st.endLog >= want.endLog.length - slack && sk.length >= want.sink.length - slack * 8 && st.open <= want.holds + slack && !inj.dead) { settled = true; break }
      yield* Effect.sleep(10)
    }
    yield* wait(250)
    // (how the client calls stood before A's root interrupts what it holds: a call still running is a program waiting)
    const heardAtSettle = Object.fromEntries(c.progs.map((p) => [p.n, heard.get(p.n) ?? (running.has(p.n) ? "running" : "none")]))
    yield* reading(() => Effect.flatMap(ca(), (x) => inCtx(x.stopAll())), 0, "stopAll")
    let open = -1
    for (let t = 0; t < 2000; t += 10) { if (inj.dead) yield* restart; open = (yield* safe(Effect.flatMap(ca(), (x) => inCtx(x.status())), { endLog: -1, open: -1 }, "status")).open; if (open === 0) break; yield* Effect.sleep(10) }
    yield* wait(250)
    const endLog = [...(yield* reading(() => Effect.flatMap(ca(), (x) => inCtx(x.log())), ["<log failed>"], "log") as Effect.Effect<ReadonlyArray<string>>)].sort()
    const rawSink = yield* reading(() => inCtx(Actor.client(Sink)().log()), ["<log failed>"], "the Sink's log") as Effect.Effect<ReadonlyArray<string>>
    // (one more restart, no fault: the same read back, and what the store holds once quiet)
    const faults = inj.faults
    ;(inj as { faults: ReadonlyArray<Fault> }).faults = []
    yield* restart
    yield* Effect.sleep(250)
    const afterRestart = {
      endLog: [...(yield* reading(() => Effect.flatMap(ca(), (x) => inCtx(x.log())), ["<log failed>"], "log") as Effect.Effect<ReadonlyArray<string>>)].sort(),
      sink: [...(yield* reading(() => inCtx(Actor.client(Sink)().log()), ["<log failed>"], "the Sink's log") as Effect.Effect<ReadonlyArray<string>>)].sort()
    }
    ;(inj as { faults: ReadonlyArray<Fault> }).faults = faults
    const leaks: Array<string> = []
    for (const k of inner.ids?.() ?? [...(inner.map?.keys() ?? [])]) {
      if (k.startsWith("~timer/") || k.startsWith("~triggered/")) { const v = inner.load(k); if (v) leaks.push(`${k.split("/")[0]} entry ${v.slice(0, 160)}`) }
      else if (k === "~timers" || k === "~triggered") { const v = inner.load(k); if (v && v !== "[]") leaks.push(`${k} entry ${v.slice(0, 160)}`) }
      else if (isSnapshot(k)) {
        const v = inner.load(k)
        if (v && v.includes("\"emitted\"")) leaks.push(`${k}'s snapshot keeps emitted elements: ${v.slice(v.indexOf("\"emitted\""), v.indexOf("\"emitted\"") + 160)}`)
      }
    }
    // (a request lost in the network whose program is not known: every program may have been it)
    if (lostUnknown > 0) for (const p of c.progs) cut.add(p.n)
    return { endLog, sink: [...rawSink].sort(), rawSink, open, settled, afterRestart, interrupted: [...interrupted], cut: [...cut],
      refusals: inj.fired.filter((f) => f.startsWith("refuse")).length, heard: heardAtSettle, elements: inj.elements, sending: inj.sending, leaks, fired: inj.fired, eligible: inj.count, troubles }
  })
  return yield* Effect.ensuring(body, Effect.suspend(() => Effect.andThen(Effect.andThen(Scope.close(scope, Exit.void), Scope.close(outer, Exit.void)), Effect.sync(() => { slow.left = 0; if (dir) rmSync(dir, { recursive: true, force: true }) }))))
}) as Effect.Effect<Run, never, never>) as Effect.Effect<Run>

// ---------------------------------------------------------------- the checks

const multiset = (xs: ReadonlyArray<string>) => { const m = new Map<string, number>(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return m }
const ofProg = (entry: string): number | undefined => { const m = /^e?(\d+)[|:]/.exec(entry); return m ? Number(m[1]) : undefined }
const check = (c: Case, r: Run): Failure | undefined => {
  const t = `; faults fired: ${r.fired.join(", ") || "none"} (of ${r.eligible} eligible writes, ${r.elements} element turns)${r.interrupted.length > 0 ? `; interrupted programs ${r.interrupted.join(", ")}` : ""}${r.cut.length > 0 ? `; cut programs ${r.cut.join(", ")}` : ""}; client calls ${JSON.stringify(r.heard)}${r.settled ? "" : "; it never settled"}${r.troubles.length > 0 ? `; troubles: ${r.troubles.slice(0, 3).join("; ")}` : ""}`
  const sg = multiset(r.sink)
  for (const [k, n] of sg) if (n > 1) return fail(`(a) the Sink holds ${show(k)} ${n} times${t}`)
  // (an invocation its client interrupted is heard ended "i": each such entry is one interrupted program's)
  const ins = r.endLog.filter((x) => x === "i").length
  if (ins > r.interrupted.length + r.cut.length) return fail(`(a) A's ended heard ${ins} interrupted invocation(s), and the faults interrupted ${r.interrupted.length} (${show(r.endLog)})${t}`)
  let refusals = r.refusals
  for (const p of c.progs) {
    const want = referenceOne(p)
    const mine = r.endLog.filter((x) => ofProg(x) === p.n)
    const sink = r.sink.filter((x) => ofProg(x) === p.n)
    if (mine.length > 1) return fail(`(a) program ${p.n} was heard ended ${mine.length} times: ${show(mine)}${t}`)
    // (one whose start a fault cut: run once, or not; one its client interrupted: run to its end, or interrupted)
    if (r.cut.includes(p.n)) continue
    const restarted = r.fired.some((f) => f.startsWith("restart"))
    const variants = [want, ...p.steps.flatMap((s, j) => REFUSABLE.includes(s.t) ? [referenceOne(p, j), ...(restarted && (s.t === "hsched" || s.t === "htrig") ? [referenceOne(p, j, true)] : [])] : [])]
    const tellsOk = (o: One) => sink.every((x) => o.sink.includes(x) || (x.includes(":held:") && o.holds))
    if (r.interrupted.includes(p.n)) {
      if (mine.length === 1 && mine[0] !== want.endLog && !(refusals > 0 && variants.some((v) => v.endLog === mine[0]))) return fail(`(a) program ${p.n}, interrupted by its client, was heard ended ${show(mine[0])}, the interpreter says ${show(want.endLog)}${t}`)
      if (!tellsOk(want) && !(refusals > 0 && variants.some(tellsOk))) return fail(`(a) program ${p.n}, interrupted by its client, told the Sink ${show(sink)}, the interpreter says ${show(want.sink)}${t}`)
      continue
    }
    // exactly the interpreter's, or (a refusal falling on one of its requests' turns) its variant with that request
    // interrupted; heard ended (unless it crashes or holds), and the Sink holding its tells
    const fits = (o: One) => (o.endLog === undefined ? mine.length === 0 : mine.length === 1 && mine[0] === o.endLog) && sink.length === o.sink.length && o.sink.every((x) => sink.includes(x))
    // (checked first: a program that crashes as planned is heard ended with nothing and its client hears interruption, as one
    // whose first turn a refusal fell on; taken for the latter, it used up the refusal another program's request had)
    if (fits(want)) continue
    // (a refusal of its first turn: its client heard interruption, and it never ran)
    if (mine.length === 0 && sink.length === 0 && refusals > 0 && r.heard[p.n] === "interrupted") { refusals--; continue }
    const v = refusals > 0 ? variants.find(fits) : undefined
    if (v !== undefined) { refusals--; stats.variants++; continue }
    return fail(`(a) program ${p.n} was heard ended ${show(mine)} and told the Sink ${show(sink)}, the interpreter says ${show(want.endLog ?? "nothing")} and ${show(want.sink)}${r.refusals > 0 ? " (or one request of it interrupted by a refusal)" : ""}${t}`)
  }
  // (no order between a program's tells is checked: decision 293 keeps none between messages)
  if (r.open !== 0) return fail(`(b) A still serves ${r.open} invocation(s) after its root interrupted every one${t}`)
  if (r.afterRestart.endLog.join("\n") !== r.endLog.join("\n")) return fail(`(c) after a last restart A's ended reads ${show(r.afterRestart.endLog)}, before it ${show(r.endLog)}${t}`)
  if (r.afterRestart.sink.join("\n") !== r.sink.join("\n")) return fail(`(c) after a last restart the Sink reads ${show(r.afterRestart.sink)}, before it ${show(r.sink)}${t}`)
  if (r.leaks.length > 0) return fail(`(d) once quiet, the store keeps ${r.leaks.length} leaked entr${r.leaks.length === 1 ? "y" : "ies"}: ${r.leaks.slice(0, 3).join("; ")}${t}`)
  return undefined
}

// ---------------------------------------------------------------- the suite

// (each case from a stream of its own, from the seed, its suite and its index: a case never depends on the cases before
// it, so a shard of the file, shards.ts, makes the whole run's cases; each suite's rows are picked from a stream of
// their own)
const toCase = (row: Row, faults: ReadonlyArray<string>, r: () => number): Case => {
  const where = row["where"] as Where
  const progs = [progOf(r, 1, row["step"] as StepKind, row["end"]!), ...(r() < 0.6 ? [progOf(r, 2, pick(r, KINDS), pick(r, ["end", "end", "fail", "hold"]))] : [])]
  const kinds = [row["first fault"]!, ...(row["second fault"] !== "none" ? [row["second fault"]!] : [])] as Array<FaultKind>
  void faults
  // (`at` is a fraction for now: made a write number from a clean run's count, `runOf`)
  // (a refusal aimed at an element's turn: the program gets a stream to apply)
  const element = row["refuse target"] === "an element's turn" && kinds.includes("refuse")
  if (element && !progs[0]!.steps.some((x) => x.t === "feed")) progs[0] = { n: 1, steps: [{ t: "feed", x: Math.floor(r() * 30), xs: [] }, ...progs[0]!.steps] }
  // (a restart or refusal aimed at a sending turn: the program gets a request sending an element, to an actor or a
  // function, pass 111)
  const sending = row["refuse target"] === "a sending turn" && kinds.some((k) => k === "restart" || k === "refuse")
  if (sending && !progs[0]!.steps.some((x) => x.t === "request" || x.t === "frecv")) progs[0] = { n: 1, steps: [{ t: r() < 0.5 ? "request" : "frecv", x: Math.floor(r() * 30), xs: [] }, ...progs[0]!.steps] }
  let aimed = false
  return { where, progs, waits: progs.map(() => 5 + Math.floor(r() * 25)), point: row["point"] as Point,
    faults: kinds.map((kind) => {
      const f: Fault = { kind, at: r(), ...(element && kind === "refuse" && !aimed ? { target: "element" as const } : sending && (kind === "restart" || kind === "refuse") && !aimed ? { target: "sending" as const } : {}) }
      if (f.target) aimed = true
      return f
    }) }
}
const memo = new Map<string, Promise<{ readonly run: Run; readonly c: Case }>>()
/** The case's faults placed: a clean run counts the eligible writes, and each fault falls at a fraction of them. */
const runOf = (c0: Case): Effect.Effect<{ readonly run: Run; readonly c: Case }> => Effect.suspend(() => {
  const key = JSON.stringify(c0)
  let t = memo.get(key)
  if (!t) {
    t = Effect.runPromise(Effect.gen(function* () {
      const clean = yield* onCase(c0, true)
      const total = Math.max(1, clean.eligible), elements = Math.max(1, clean.elements), sending = Math.max(1, clean.sending)
      const c: Case = { ...c0, faults: c0.faults.map((f) => ({ ...f, at: 1 + Math.floor(f.at * (f.target === "element" ? elements : f.target === "sending" ? sending : total)) })) }
      stats.runs++
      const run = yield* onCase(c, false)
      for (const f of run.fired) { const k = f.split(" at ")[0]!; stats.fired.set(k, (stats.fired.get(k) ?? 0) + 1) }
      if (run.interrupted.length > 0 || run.cut.length > 0) stats.perturbed++
      return { run, c }
    }))
    memo.set(key, t)
  }
  if (process.env.SHEM_PROPERTY_DEBUG) t.then((x) => console.error(`# ${showCase(x.c)}\n# ${show(x.run)}`))
  return Effect.promise(() => t!)
})
const showStep = (s: Step) => s.t === "many" ? `many[${s.xs.join(",")}]` : ["read", "crash", "fail", "hold"].includes(s.t) ? s.t : `${s.t} ${s.x}`
const showCase = (c: Case) => `${c.where}: ${c.progs.map((p, i) => `go#${p.n}(${p.steps.map(showStep).join("; ")}), wait ${c.waits[i]}`).join(", ")}; ${c.faults.map((f) => `${f.kind} at eligible write ${typeof f.at === "number" && f.at < 1 ? f.at.toFixed(3) : f.at}`).join(" and ")} (${c.point})\n    as JSON: ${JSON.stringify(c)}`

const suite = (name: string, wheres: ReadonlyArray<string>, faults: ReadonlyArray<string>) => Effect.gen(function* () {
  const dims = [
    dimension("where", wheres), dimension("first fault", faults), dimension("second fault", ["none", ...faults]),
    dimension("point", POINTS), dimension("step", KINDS), dimension("end", ENDS), dimension("refuse target", TARGETS)
  ]
  const cov = new Coverage(name, dims)
  // (and which faults really fell, at each point: a fault placed past the writes its run made never falls)
  const firedCov = new Coverage(`${name} / fired`, [dimension("fault at point", [...faults.flatMap((f) => POINTS.map((p) => `${f} @ ${p}`)), "refuse @ an element's turn", "restart @ a sending turn", "refuse @ a sending turn"])])
  const rows = combinations(dims, 120, rng(seedOf(`${seed}:faults:${name}:rows`)))
  yield* shapePass(`${name}: generated programs under every fault and pair of faults at every point: the interpreter's outcome, durable, nothing leaked`, cov, rows,
    (row, i) => ({ row, c: toCase(row, faults, rng(seedOf(`${seed}:faults:${name}:${i}`))) }),
    ({ c }) => Effect.map(runOf(c), ({ run, c: placed }) => {
      for (const x of run.fired) {
        if (x.includes("an element's turn")) firedCov.see("fault at point", "refuse @ an element's turn")
        else if (x.includes("a sending turn")) firedCov.see("fault at point", `${x.split(" at ")[0]} @ a sending turn`)
        else firedCov.see("fault at point", `${x.split(" at ")[0]} @ ${placed.point}`)
      }
      const f = check(placed, run); return f === undefined ? undefined : fail(`${f.reason}\n    case: ${showCase(placed)}`)
    }),
    ({ row }) => `${Object.values(row).join(" / ")}`)
  cov.report()
  // (the fast variant, each shape once, cannot make every fault fall at every point: it says which fell, and the full
  // run requires them all)
  if (fastMode()) firedCov.reportOptional(`${name} / fired (fast variant, not required): fault-at-point shapes that did not fall`)
  else firedCov.report()
})

const only = process.env.SHEM_FAULTS_ONLY
const one = process.env.SHEM_FAULTS_CASE
const started = Date.now()
if (one !== undefined) Effect.runPromise(Effect.gen(function* () {
  const c = JSON.parse(one) as Case
  console.log(showCase(c))
  console.log(`# the interpreter: ${show(reference(c.progs))}`)
  const run = yield* onCase(c, false)
  console.log(`# ${show(run)}`)
  console.log(`check: ${show(check(c, run))}`)
})).then(() => process.exit(0))
else finish(Effect.gen(function* () {
  if (only !== "http") yield* suite("faults / local", ["memory-durable", "memory-durable, cannot list ids", "SQLite"], LOCAL_FAULTS)
  if (only !== "local") yield* suite("faults / Http", ["Http"], HTTP_FAULTS)
  console.log(`# ${stats.runs} runs; faults fired: ${[...stats.fired].map(([k, n]) => `${k} ${n}`).join(", ")}; ${stats.perturbed} runs interrupted or cut a program; ${stats.variants} programs heard a refused request as interrupted; ran in ${Date.now() - started} ms`)
}))
