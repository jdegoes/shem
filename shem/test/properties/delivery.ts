/**
 * Property suite: delivery (decision 289's second category, recast by
 * decision 293: Shem keeps no order between messages, only that each is
 * applied, at least once or once as documented, none lost, none twice).
 * Passes 103 to 108 checked per-sender order here; decision 293 dropped it.
 *
 * Two senders, each to one receiver (`ordrecv`, which logs what it applies):
 *
 * - a handler sender (`ordsend`'s `go` invocation), whose turns send by
 *   every kind a handler has: a triggered request (`trigger`), a request it
 *   awaits (`request`), a request whose reply it records (`reply`), a
 *   request to a method that emits (`emit`: the child's elements and its
 *   end reach the parent), and a durable timer whose end sends a triggered
 *   request (`timer`); the plan's segments are its turns (each next one
 *   after a 0 ms timer), so two sends are in one turn or in two;
 * - Effect code (`fx`), by every kind a client has: `call` (awaited),
 *   `trigger`, and `triggerAt(at)` in the past, now and 60 ms ahead.
 *
 * Every send is stamped with its sender's sequence number when it is sent
 * (a timer's when it ends), and the receiver logs `sender:seq`. The property,
 * for each (sender, receiver) pair, in whatever order they arrive:
 *
 * - each send is applied exactly once (at least once where a restart may
 *   re-run it: decision 286's triggered requests and timers after a crash),
 *   and nothing never sent is applied;
 * - each reply comes back once; each child's elements each arrive, and the
 *   child ends;
 * - each of Effect code's calls, triggers and calls triggered at a time is applied.
 *
 * Providers reachable in-process: TestRuntime (handler sends; Effect code as
 * `invoke`, its clock advanced by hand), memory, SQLite (also restarted while
 * sends are in flight), and `Http.provider` over `Http.handler` (on memory),
 * also with network delay per request (5 ms each, or 0 to 20 ms of jitter).
 * Effect Cluster and Cloudflare have their own files (shem-cluster's
 * `properties-delivery.ts`, shem-cloudflare's `properties-delivery.mjs`).
 *
 * Generation (decision 289): the dimensions are where (provider and
 * perturbation), the first and second handler kinds, whether they share a
 * turn, and the first and second Effect-code kinds; the rows cover every
 * pair of shapes of every two dimensions (shapes.ts), each with a random
 * tail of further sends (a representative); coverage is reported per shape
 * and a shape never generated fails the file.
 *
 * Environment: `SHEM_PROPERTY_SEED`, `SHEM_PROPERTY_SCRATCH` (SQLite's
 * folder); `SHEM_PROPERTY_DEBUG` prints each run on stderr;
 * `SHEM_ORDERING_CASE=<case JSON>` runs one case.
 */
import { Effect, Exit, Fiber, Layer, Schema, Scope } from "effect"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Call, Http, Method, Mode, ShemProvider, TestRuntime, Timer } from "../../src/shem/index.js"
import type { Failure } from "./common.js"
import { fail, finish, inContext, markFailed, seed, show } from "./common.js"
import { combinations, Coverage, dimension, pick, rng, seedOf, shapePass } from "./shapes.js"

// ---------------------------------------------------------------- the actors (plain, so the providers' files copy them)

/** The receiver and the handler sender, given Shem's modules (copied by shem-cloudflare's properties-delivery.mjs). */
export const makeDefinitions = (Schema: any, Actor: any, Call: any, Method: any, Mode: any, Timer: any) => {
  // (a response or outcome, an Effect Exit, read by its tags: the factory is given no Effect module)
  const succeeded = (e: any): boolean => e._tag === "Success"
  const interrupted = (e: any): boolean => e._tag === "Failure" && e.cause.reasons.some((r: any) => r._tag === "Interrupt")
  const errorOf = (e: any): unknown => e.cause.reasons.find((r: any) => r._tag === "Fail")?.error
  const Entry = Schema.Struct({ from: Schema.String, seq: Schema.Number })
  const Recv = Actor.define("ordrecv", {
    make: { r: Schema.String },
    methods: {
      mark: { argument: Entry },
      echo: { argument: Entry, result: Schema.Number },
      feed: { argument: Schema.Struct({ from: Schema.String, seq: Schema.Number, count: Schema.Number }), emits: Schema.Number, result: Schema.Number },
      log: { result: Schema.Array(Schema.String) }
    }
  })
  const recv = Actor.implement(Recv)({
    state: Schema.Array(Schema.String), methods: {
      mark: ({ state, argument }: any) => ({ state: [...state, `${argument.from}:${argument.seq}`] }),
      echo: ({ state, argument, succeed }: any) => ({ state: [...state, `${argument.from}:${argument.seq}`], do: [succeed(argument.seq)] }),
      feed: ({ state, argument, emit, succeed }: any) => ({
        state: [...state, `${argument.from}:${argument.seq}`],
        do: [...Array.from({ length: argument.count }, (_, i) => emit(argument.seq * 100 + i)), succeed(argument.count)]
      }),
      log: ({ state, succeed }: any) => [succeed(state)]
    },
  on: { start: () => ({ state: [] }) }
  })
  const Plan = Schema.Array(Schema.Array(Schema.String))
  // (the callee of the callee-to-caller kinds: its own type, so the receiver above stays as the providers' files copy it)
  const Recv2 = Actor.define("ordcallee", {
    make: { r: Schema.String },
    methods: { back: { argument: Schema.Struct({ r: Schema.String, plan: Plan, end: Schema.String }), emits: Schema.Number, result: Schema.Number, error: Schema.String } }
  })
  const Recv2Method = Recv2.methods.back
  const Send = Actor.define("ordsend", {
    make: { r: Schema.String },
    methods: { go: { argument: Schema.Struct({ plan: Plan }), result: Schema.String }, report: { result: Schema.Array(Schema.String) } }
  })
  const GoState = Schema.Struct({
    r: Schema.String, plan: Plan, seg: Schema.Number, seq: Schema.Number, open: Schema.Number,
    echoSent: Schema.Array(Schema.Number), replies: Schema.Array(Schema.Number), elements: Schema.Array(Schema.String)
  })
  type St = { r: string; plan: ReadonlyArray<ReadonlyArray<string>>; seg: number; seq: number; open: number; echoSent: ReadonlyArray<number>; replies: ReadonlyArray<number>; elements: ReadonlyArray<string> }
  const recvId = (st: St) => Actor.idFor(Recv)({ r: st.r })
  /** One turn's sends (the plan's segment `st.seg`), then the timer to the next segment, or the end. */
  const segment = (ctx: any, st0: St): { state: St; do: Array<unknown> } => {
    let st = { ...st0 }
    const out: Array<unknown> = []
    for (const k of st.plan[st.seg] ?? []) {
      const seq = st.seq
      if (k === "trigger") { out.push(ctx.trigger.mark({ from: "snd", seq }, recvId(st))); st = { ...st, seq: seq + 1 } }
      else if (k === "request") { out.push(ctx.request.req({ from: "snd", seq }, recvId(st))); st = { ...st, seq: seq + 1, open: st.open + 1 } }
      else if (k === "reply") { out.push(ctx.request.echo({ from: "snd", seq }, recvId(st))); st = { ...st, seq: seq + 1, open: st.open + 1, echoSent: [...st.echoSent, seq] } }
      else if (k === "emit") { out.push(ctx.request.feed({ from: "snd", seq, count: 3 }, recvId(st))); st = { ...st, seq: seq + 1, open: st.open + 1 } }
      else if (k === "timer") { out.push(ctx.request.t({ millis: 0 })); st = { ...st, open: st.open + 1 } }
    }
    if (st.seg + 1 < st.plan.length) { out.push(ctx.request.next({ millis: 0 })); st = { ...st, open: st.open + 1 } }
    return { state: st, do: out }
  }
  const report = (st: St) => JSON.stringify({ sent: st.seq, echoSent: st.echoSent, replies: st.replies, elements: st.elements })
  /** A child ended: one fewer open, and the end once nothing is open and every segment has run. */
  const ended = (ctx: any, st: St, more: Array<unknown> = []) => {
    const next = { ...st, open: st.open - 1 }
    return { state: next, do: next.open === 0 && next.seg + 1 >= next.plan.length ? [...more, ctx.succeed(report(next))] : more }
  }
  const go = Method.implement(Send.methods.go)({
    state: GoState,
    calls: {
      req: Call.many(Recv.methods.mark), echo: Call.many(Recv.methods.echo), feed: Call.many(Recv.methods.feed),
      t: Call.many(Timer.Sleep), next: Call.many(Timer.Sleep), mark: Call.one(Recv.methods.mark)
    },
    on: {
      start: (ctx: any) => {
        const st: St = { r: JSON.parse(ctx.self.key.replace(/^arg:/, "")).r as string, plan: ctx.argument.plan, seg: 0, seq: 0, open: 0, echoSent: [], replies: [], elements: [] }
        const s = segment(ctx, st)
        return s.state.open === 0 ? { state: s.state, do: [...s.do, ctx.succeed(report(s.state))] } : s
      },
      response: {
        req: (ctx: any) => ended(ctx, ctx.state),
        echo: (ctx: any) => ended(ctx, { ...ctx.state, replies: [...ctx.state.replies, succeeded(ctx.response) ? ctx.response.value : -1] }),
        feed: (ctx: any) => ended(ctx, { ...ctx.state, elements: [...ctx.state.elements, `end:${succeeded(ctx.response) ? ctx.response.value : "x"}`] }),
        t: (ctx: any) => {
          const st = ctx.state as St
          const seq = st.seq
          return ended(ctx, { ...st, seq: seq + 1 }, [ctx.trigger.mark({ from: "snd", seq }, recvId(st))])
        },
        next: (ctx: any) => {
          const st = ctx.state as St
          const s = segment(ctx, { ...st, seg: st.seg + 1 })
          const after = ended(ctx, s.state)
          return { state: after.state, do: [...s.do, ...after.do] }
        }
      },
      emitted: { feed: (ctx: any) => ({ state: { ...ctx.state, elements: [...ctx.state.elements, `el:${String(ctx.element)}`] } }) }
    }
  })
  // the callee to its caller (pass 107): `ordrecv`'s `back` sends its caller (`ordback`) triggered requests, requests
  // and elements, in the turns its plan lists, then ends with a reply or a failure; the caller logs all of it in one
  // log (its actor-level child `back`, and its `note` method)
  const Back = Actor.define("ordback", {
    make: { r: Schema.String },
    methods: {
      ask: { argument: Schema.Struct({ plan: Plan, end: Schema.String }) },
      note: { argument: Entry, result: Schema.Number },
      log: { result: Schema.Array(Schema.String) }
    }
  })
  const backOf = (ctx: any, st: any): { state: any; do: Array<unknown> } => {
    const to = Actor.idFor(Back)({ r: st.r })
    const out: Array<unknown> = []
    let seq = st.seq
    for (const k of st.plan[st.seg] ?? []) {
      if (k === "trigger") out.push(ctx.trigger.note({ from: "rcv", seq }, to))
      else if (k === "request") out.push(ctx.request.ask({ from: "rcv", seq }, to))
      else if (k === "element") out.push(ctx.emit(seq))
      seq++
    }
    const last = st.seg + 1 >= st.plan.length
    if (last) out.push(st.end === "failure" ? ctx.fail(`failed after ${seq}`) : ctx.succeed(seq))
    else out.push(ctx.request.t({ millis: 0 }))
    return { state: { ...st, seq }, do: out }
  }
  const back = Method.implement(Recv2Method)({
    state: Schema.Struct({ r: Schema.String, plan: Plan, end: Schema.String, seg: Schema.Number, seq: Schema.Number }),
    calls: { ask: Call.many(Back.methods.note), t: Call.many(Timer.Sleep), note: Call.one(Back.methods.note) },
    on: {
      start: (ctx: any) => backOf(ctx, { r: ctx.argument.r, plan: ctx.argument.plan, end: ctx.argument.end, seg: 0, seq: 0 }),
      response: { ask: (ctx: any) => ({ state: ctx.state }), t: (ctx: any) => backOf(ctx, { ...ctx.state, seg: ctx.state.seg + 1 }) }
    }
  })
  const backRecv = Actor.implement(Recv2)({ methods: { back } })
  const backer = Actor.implement(Back)({
    state: Schema.Array(Schema.String), calls: { back: Call.many(Recv2.methods.back) },
    methods: {
      ask: ({ self, argument, request }: any) => { const r = JSON.parse(self.key.replace(/^arg:/, "")).r as string; return [request.back({ r, plan: argument.plan, end: argument.end }, Actor.idFor(Recv2)({ r }))] },
      note: ({ state, argument, succeed }: any) => ({ state: [...state, `note:${argument.seq}`], do: [succeed(argument.seq)] }),
      log: ({ state, succeed }: any) => [succeed(state)]
    },
    on: { start: () => ({ state: [] }),
      emitted: { back: ({ state, element }: any) => ({ state: [...state, `el:${String(element)}`] }) },
      response: { back: ({ state, response }: any) => ({ state: [...state, `end:${succeeded(response) ? "reply" : interrupted(response) ? "interrupted" : "failure"}`] }) }
    }
  })
  const send = Actor.implement(Send)({
    state: Schema.Array(Schema.String), methods: { go, report: ({ state, succeed }: any) => [succeed(state)] },
    on: { start: () => ({ state: [] }), ended: { go: ({ state, outcome }: any) => ({ state: [...state, succeeded(outcome) ? String(outcome.value) : interrupted(outcome) ? "interrupted" : `error ${String(errorOf(outcome))}`] }) } }
  })
  return { Recv, recv, Send, send, Recv2, backRecv, Back, backer }
}
// (one call: the providers' files read the factory up to the next line's start)
const definitions = makeDefinitions(Schema, Actor, Call, Method, Mode, Timer)
const { Recv, recv, Send, send } = definitions
const { Recv2, backRecv, Back, backer } = definitions

// ---------------------------------------------------------------- cases, by shapes

const WHERE = ["TestRuntime", "memory", "SQLite", "SQLite restarted", "Http", "Http delayed 5 ms", "Http jitter 0-20 ms"] as const
type Where = typeof WHERE[number]
const HKINDS = ["trigger", "request", "reply", "emit", "timer"] as const
const FXKINDS = ["none", "call", "trigger", "triggerAt-past", "triggerAt-now", "triggerAt-future"] as const
type Fx = typeof FXKINDS[number]
const dims = [
  dimension("where", WHERE),
  dimension("first handler send", HKINDS),
  dimension("second handler send", HKINDS),
  dimension("handler turns", ["one turn", "two turns"] as const),
  dimension("first fx send", FXKINDS),
  dimension("second fx send", FXKINDS)
]
interface Case { readonly where: Where; readonly plan: ReadonlyArray<ReadonlyArray<string>>; readonly fx: ReadonlyArray<Fx>; readonly restartAfter?: number }
const r = rng(seedOf(seed))
const casesOf = (): Array<{ row: Record<string, string>; c: Case }> => combinations(dims, 400, r).map((row) => {
  const a = row["first handler send"]!, b = row["second handler send"]!
  // (the row's two sends, then a tail of further ones, each turn's kinds a representative)
  const tail = Array.from({ length: Math.floor(r() * 4) }, () => [pick(r, HKINDS), ...(r() < 0.4 ? [pick(r, HKINDS)] : [])])
  const plan = row["handler turns"] === "one turn" ? [[a, b], ...tail] : [[a], [b], ...tail]
  const fx = [row["first fx send"], row["second fx send"], ...Array.from({ length: Math.floor(r() * 3) }, () => pick(r, FXKINDS.slice(1)))].filter((k) => k !== "none") as Array<Fx>
  const where = row["where"] as Where
  return { row, c: { where, plan, fx, ...(where === "SQLite restarted" ? { restartAfter: Math.floor(r() * 12) } : {}) } }
})

// ---------------------------------------------------------------- running a case

interface Run {
  /** The receiver's log (`sender:seq`, in the order applied). */
  readonly log: ReadonlyArray<string>
  /** The handler sender's report, or why there is none. */
  readonly report: { sent: number; echoSent: ReadonlyArray<number>; replies: ReadonlyArray<number>; elements: ReadonlyArray<string> } | string
  /** Effect code's sends: label, kind, when issued, when due (triggered at a time), and the Date's time. */
  readonly fx: ReadonlyArray<{ readonly seq: number; readonly kind: Fx; readonly issued: number; readonly due: number; readonly at?: number }>
  readonly troubles: ReadonlyArray<string>
}
const quiet = <X, E>(body: Effect.Effect<X, E>): Effect.Effect<X, E> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  const keep = () => {}
  console.log = keep; console.error = keep; console.warn = keep; console.info = keep
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
const scratch = process.env.SHEM_PROPERTY_SCRATCH ? (mkdirSync(process.env.SHEM_PROPERTY_SCRATCH, { recursive: true }), process.env.SHEM_PROPERTY_SCRATCH) : tmpdir()
let runCount = 0
const AHEAD = 60
/** The handler sender's served report, parsed. */
const parsed = (served: ReadonlyArray<string>): Run["report"] => {
  if (served.length !== 1) return `served ${served.length} times: ${show(served)}`
  try { return JSON.parse(served[0]!) } catch { return `served ${served[0]}` }
}
const onProvider = (c: Case): Effect.Effect<Run> => quiet(Effect.gen(function* (): Generator<any, Run, any> {
  const rid = `o${++runCount}-${Date.now()}`
  const sqlite = c.where.startsWith("SQLite"), http = c.where.startsWith("Http")
  const dir = sqlite ? mkdtempSync(join(scratch, "shem-ordering-")) : undefined
  const platform = (): Layer.Layer<ShemProvider.ShemProvider> => sqlite ? ShemProvider.persistent.pipe(Layer.provide(ShemProvider.sqliteStore(join(dir!, "shem.db")))) as never : ShemProvider.memory
  const server = () => (ShemProvider.host as any)(recv, send).pipe(Layer.provideMerge(platform())) as Layer.Layer<never>
  // (the network's jitter, from a stream of the seed and the case: a failing case replays)
  const rand = rng(seedOf(`${seed}:delivery:run:${JSON.stringify(c)}`))
  const delay = (): number => c.where === "Http delayed 5 ms" ? 5 : c.where === "Http jitter 0-20 ms" ? Math.floor(rand() * 21) : 0
  let scope = yield* Scope.make()
  const build = () => !http ? Layer.buildWithScope(server(), scope) : Effect.gen(function* () {
    const sctx = yield* Layer.buildWithScope(server(), scope)
    const handle = yield* Effect.provide(Http.handler(Recv, Send) as Effect.Effect<(r: Request) => Promise<Response>, never, any>, sctx) as Effect.Effect<(r: Request) => Promise<Response>>
    const fetch = async (input: string, init: RequestInit) => { const d = delay(); if (d > 0) await new Promise((res) => setTimeout(res, d)); return handle(new Request(input, init)) }
    return yield* Layer.buildWithScope((ShemProvider.remote as any)({ actors: [Recv, Send] }).pipe(Layer.provideMerge(Http.provider("http://ordering.test", { fetch: fetch as never }))) as unknown as Layer.Layer<never>, scope)
  })
  let ctx = yield* build()
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const troubles: Array<string> = []
  const safe = <X>(e: Effect.Effect<X, unknown>, otherwise: X, what: string): Effect.Effect<X> => Effect.map(Effect.exit(Effect.timeout(e, "5 seconds")), (x) => {
    if (Exit.isSuccess(x)) return x.value
    troubles.push(`${what} ended ${String(x.cause).split("\n")[0]!.slice(0, 200)}`)
    return otherwise
  })
  const restart = Effect.gen(function* () { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() })
  const askReport = (): Effect.Effect<ReadonlyArray<string>> => safe(inCtx((Actor.client(Send)({ r: rid }) as any).report()) as Effect.Effect<ReadonlyArray<string>, unknown>, [], "report")
  const askLog = (): Effect.Effect<ReadonlyArray<string>> => safe(inCtx((Actor.client(Recv)({ r: rid }) as any).log()) as Effect.Effect<ReadonlyArray<string>, unknown>, [], "log")
  const body = Effect.gen(function* (): Generator<any, Run, any> {
    const sender = inContext(Actor.client(Send)({ r: rid }), inCtx) as any
    yield* safe(sender.go.trigger({ plan: c.plan }), undefined, "go")
    const fx: Array<Run["fx"][number]> = []
    let steps = 0
    for (const [seq, kind] of c.fx.entries()) {
      if (c.restartAfter !== undefined && steps++ === c.restartAfter) yield* restart
      const m = inContext(Actor.client(Recv)({ r: rid }), inCtx) as any
      const issued = Date.now()
      const at = kind === "triggerAt-past" ? new Date(issued - 5000) : kind === "triggerAt-now" ? new Date(issued) : kind === "triggerAt-future" ? new Date(issued + AHEAD) : undefined
      const arg = { from: "fx", seq }
      yield* safe(inCtx(kind === "call" ? m.mark(arg) : kind === "trigger" ? m.mark.trigger(arg) : m.mark.triggerAt(at, arg)), undefined, `fx ${seq} (${kind})`)
      fx.push({ seq, kind, issued, due: at === undefined ? issued : Math.max(issued, at.getTime()), ...(at ? { at: at.getTime() } : {}) })
    }
    if (c.restartAfter !== undefined && steps <= c.restartAfter) yield* restart
    // (until the sender has served and the receiver's log has every Effect-code send, then a little longer: a send applied twice shows)
    let served: ReadonlyArray<string> = []
    let log: ReadonlyArray<string> = []
    for (let t = 0; t < 4000; t += 10) {
      served = yield* askReport()
      log = yield* askLog()
      if (served.length > 0 && log.filter((l) => l.startsWith("fx:")).length >= c.fx.length && Date.now() > Math.max(0, ...fx.map((x) => x.due)) + 10) break
      yield* Effect.sleep(10)
    }
    yield* Effect.sleep(40)
    if (sqlite) yield* restart
    served = yield* askReport()
    log = yield* askLog()
    return { log, report: parsed(served), fx, troubles } satisfies Run
  })
  return yield* Effect.ensuring(body, Effect.suspend(() => Effect.andThen(Scope.close(scope, Exit.void), Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) }))))
}) as Effect.Effect<Run>)
/** TestRuntime: the handler sender; Effect code's sends as `invoke`s (calls and triggers alike, in the order made). */
const onTestRuntime = (c: Case): Effect.Effect<Run> => quiet(Effect.gen(function* () {
  const rt = new TestRuntime().register(recv).register(send)
  const rid = `t${++runCount}`
  const troubles: Array<string> = []
  rt.invoke(Actor.idFor(Send)({ r: rid }), Send.methods.go as never, { plan: c.plan } as never)
  const fx: Array<Run["fx"][number]> = []
  for (const [seq, kind] of c.fx.entries()) {
    if (kind.startsWith("triggerAt")) continue   // (no triggerAt(at) on TestRuntime: Effect code invokes)
    rt.invoke(Actor.idFor(Recv)({ r: rid }), Recv.methods.mark as never, { from: "fx", seq } as never)
    if (kind === "call") rt.run()
    fx.push({ seq, kind, issued: seq, due: seq })
  }
  for (let i = 0; i < 50; i++) { rt.run(); rt.advance(1) }
  const ask = <X>(d: any, id: any, m: string, otherwise: X) => Effect.gen(function* () {
    const f = Effect.runFork((Actor.methodClient(d)(rt.messageClient(d, id)) as any)[m]() as Effect.Effect<X, unknown>)
    rt.run()
    const x = yield* Fiber.await(f)
    if (Exit.isSuccess(x)) return x.value
    troubles.push(`${m} ended ${String(x.cause).split("\n")[0]}`)
    return otherwise
  })
  const served = yield* ask(Send, Actor.idFor(Send)({ r: rid }), "report", [] as ReadonlyArray<string>)
  const log = yield* ask(Recv, Actor.idFor(Recv)({ r: rid }), "log", [] as ReadonlyArray<string>)
  if (rt.defects.length > 0) troubles.push(`defects: ${rt.defects.join("; ")}`)
  return { log, report: parsed(served), fx, troubles } satisfies Run
}))

// ---------------------------------------------------------------- the property

/** Why a run loses a send, applies one twice, or applies one never sent; undefined if each is applied (in any order). */
export const judge = (c: Case, run: Run, atLeastOnce: boolean): string | undefined => {
  const t = run.troubles.length > 0 ? `; troubles: ${run.troubles.join("; ")}` : ""
  if (typeof run.report === "string") return `the handler sender: ${run.report}${t}`
  const rep = run.report
  const seqsOf = (from: string) => run.log.filter((l) => l.startsWith(`${from}:`)).map((l) => Number(l.slice(from.length + 1)))
  const sorted = (xs: ReadonlyArray<number>) => [...xs].sort((a, b) => a - b).join()
  // the handler sender: each of 0..sent-1 once (at least once)
  const snd = seqsOf("snd")
  for (let s = 0; s < rep.sent; s++) {
    const n = snd.filter((x) => x === s).length
    if (n === 0 || (n > 1 && !atLeastOnce)) return `the handler sender's send ${s} applied ${n} times (receiver's log: ${show(snd)})${t}`
  }
  if (snd.some((s) => s >= rep.sent)) return `the receiver applied a send never sent (${show(snd)}, ${rep.sent} sent)${t}`
  if (sorted(rep.replies) !== sorted(rep.echoSent)) return `replies came back as ${show(rep.replies)}, asked ${show(rep.echoSent)}${t}`
  // each child's elements (0, 1 and 2, each once, or at least once), and its end
  const feeds = c.plan.flat().filter((k) => k === "emit").length
  const ends = rep.elements.filter((e) => e.startsWith("end:")).length
  if (ends !== feeds) return `${ends} emitting children ended, ${feeds} started (${show(rep.elements)})${t}`
  const byFeed = new Map<number, Array<number>>()
  for (const e of rep.elements) {
    if (!e.startsWith("el:")) continue
    const v = Number(e.slice(3)), f = Math.floor(v / 100)
    byFeed.set(f, [...(byFeed.get(f) ?? []), v % 100])
  }
  for (const [f, vs] of byFeed) if ((atLeastOnce ? sorted([...new Set(vs)]) : sorted(vs)) !== "0,1,2") return `the emitting child of send ${f} gave its elements as ${show(vs)}, emitted 0, 1, 2${t}`
  // Effect code: each once (at least once)
  const fxs = seqsOf("fx")
  for (const x of run.fx) {
    const n = fxs.filter((s) => s === x.seq).length
    if (n === 0 || (n > 1 && !atLeastOnce)) return `Effect code's send ${x.seq} (${x.kind}) applied ${n} times (log ${show(fxs)})${t}`
  }
  return undefined
}
const runOf = (c: Case): Effect.Effect<Run> => c.where === "TestRuntime" ? onTestRuntime(c) : onProvider(c)
const showCase = (c: Case) => `${c.where}: turns ${c.plan.map((s) => `[${s.join(" ")}]`).join(" ")}; Effect code: ${c.fx.join(", ") || "nothing"}${c.restartAfter !== undefined ? `; restarted after ${c.restartAfter} send(s)` : ""}\n    as JSON: ${JSON.stringify(c)}`
const check = (c: Case): Effect.Effect<Failure | undefined> => Effect.gen(function* () {
  const run = yield* runOf(c)
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${showCase(c)}\n# ${show(run)}`)
  const why = judge(c, run, c.where === "SQLite restarted")
  if (why === undefined) return undefined
  // a wall-clock failure is checked again (timing on a loaded machine), and only one that holds then too is reported
  if (c.where !== "TestRuntime") {
    const again = judge(c, yield* runOf(c), c.where === "SQLite restarted")
    if (again === undefined) return undefined
  }
  return fail(why)
})

// ---------------------------------------------------------------- restart points (pass 107)
//
// A store that dies at a named point of the delivery path (decision 289: the restart point is a shape): the writes
// before it land, it and every later one are dropped (the process died there: what it still does in memory reaches no
// one), and a new provider over the same store recovers. The points, by the store writes the in-process system makes:
// - before persist: the sender's first snapshot after the case began is never written;
// - after persist, before deliver: it is written, nothing after it;
// - mid-outbox: a turn's first outbox entry (a triggered request's, a timer's, a creation's) is written, nothing after
//   it (where the case writes none, the receiver's first snapshot instead);
// - after deliver, before ack: the receiver's first snapshot is written (it applied a wire), nothing after it (the
//   entry's removal, the reply's delivery);
// - during recovery: after persist, then again during the recovery (its third write), a third provider recovering;
// - after submit answers: the moment `submit` gives its receipt, nothing after it (a receipt is durable: Cluster's was
//   given before its invoke reached the cluster's storage, and lost, pass 122).
// - stopped mid-outbox: not a death but a stop (the provider's Layer scope closes, the documented way), begun the moment
//   the sender's first snapshot is written; every write lands (a stopping provider makes no more). On Cluster the stop
//   interrupted the sends of that turn, and a sender nothing reached later never sent them again (pass 123).

const POINTS = ["before persist", "after persist before deliver", "mid-outbox", "after deliver before ack", "during recovery", "after submit answers", "stopped mid-outbox"] as const
type RestartPoint = typeof POINTS[number]
type StoreSvc = ShemProvider.Store["Service"]
const mapStore = (): StoreSvc => {
  const m = new Map<string, string>()
  let clients: string | undefined
  return { save: (id, v) => { m.set(id, v) }, load: (id) => m.get(id), remove: (id) => { m.delete(id) }, ids: () => [...m.keys()], saveClients: (j) => { clients = j }, loadClients: () => clients }
}
/** `inner`, dying at `point` (by the sender's and the receiver's store keys); `death.dead` once it has. `recovery`: the
 *  provider recovering after a first death, which dies at its third write. */
const dying = (inner: StoreSvc, point: RestartPoint | undefined, sender: string, receiver: string, death: { dead: boolean; armed: boolean; stop?: () => void }, recovery = false): StoreSvc => {
  let writes = 0
  let stopped = false
  const decide = (key: string): "land" | "drop" | "land and die" | "land and stop" => {
    if (stopped) return "land"
    if (death.dead) return "drop"
    // (armed once the case's submission is recorded: a death before it is a submission never made)
    if (!death.armed) { if (key === "~clients" && !recovery) death.armed = true; return "land" }
    if (point === undefined) return "land"
    writes++
    if (recovery) return writes >= 3 ? "drop" : "land"
    switch (point) {
      case "before persist": return key.startsWith(sender) ? "drop" : "land"
      case "after persist before deliver": case "during recovery": return key.startsWith(sender) ? "land and die" : "land"
      case "mid-outbox": return key.startsWith("~triggered/") || key.startsWith("~timer/") || key.startsWith("shem-init:") || key.startsWith(receiver) ? "land and die" : "land"
      case "after deliver before ack": return key.startsWith(receiver) ? "land and die" : "land"
      case "after submit answers": return "land"   // (the death comes when `submit` answers: `withRestartPoint`)
      case "stopped mid-outbox": return key.startsWith(sender) ? "land and stop" : "land"
    }
  }
  const write = <A extends Array<any>>(key: (...a: A) => string, f: ((...a: A) => void) | undefined) => f && ((...a: A) => {
    const d = decide(key(...a))
    if (process.env.SHEM_ORDERING_TRACE) process.stderr.write(`# ${recovery ? "recovery " : ""}write ${key(...a).slice(0, 80)}: ${d} ${String(a[1] ?? a[0]).slice(0, 300)}\n`)
    if (d === "drop") { death.dead = true; return }
    f(...a)
    if (d === "land and die") death.dead = true
    // (a stop: the provider's scope closes; `dead` ends the first provider's part, and later writes still land)
    if (d === "land and stop") { death.dead = true; stopped = true; death.stop?.() }
  })
  return {
    ...inner,
    save: write((id: string, _v: string) => id, inner.save.bind(inner))!,
    ...(inner.saveClients ? { saveClients: write((_j: string) => "~clients", inner.saveClients.bind(inner)) } : {}),
    ...(inner.remove ? { remove: write((id: string) => `~remove:${id}`, (id: string) => inner.remove!(id)) } : {})
  } as StoreSvc
}
/** A run over a store that dies at `point` and recovers: `body` starts the case (on the first provider), `settled` reads
 *  its outcome (on the last). */
const withRestartPoint = <X>(storeKind: "SQLite" | "memory-durable", point: RestartPoint | undefined, sender: string, receiver: string,
  impls: ReadonlyArray<unknown>, start: (inCtx: <Y>(e: Effect.Effect<Y, unknown, any>) => Effect.Effect<Y, unknown>) => Effect.Effect<void, unknown>,
  read: (inCtx: <Y>(e: Effect.Effect<Y, unknown, any>) => Effect.Effect<Y, unknown>) => Effect.Effect<X, unknown>, done: (x: X) => boolean): Effect.Effect<{ readonly x: X; readonly died: number; readonly unreached?: string }> => quiet(Effect.gen(function* () {
  const dir = storeKind === "SQLite" ? mkdtempSync(join(scratch, "shem-ordering-rp-")) : undefined
  const innerScope = yield* Scope.make()
  const inner = dir ? (yield* Effect.provide(Effect.service(ShemProvider.Store), yield* Layer.buildWithScope(ShemProvider.sqliteStore(join(dir, "shem.db")), innerScope))) as StoreSvc : mapStore()
  let died = 0
  // (a fault planned and never come: the case did not test the point it names)
  let unreached: string | undefined
  const build = (store: StoreSvc, scope: Scope.Scope) => Layer.buildWithScope((ShemProvider.host as any)(...impls).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store))) as Layer.Layer<never>, scope)
  const first: { dead: boolean; armed: boolean; stop?: () => void } = { dead: false, armed: false }
  let scope = yield* Scope.make()
  let stopping: Fiber.Fiber<void> | undefined
  const firstScope = scope
  first.stop = () => { stopping = Effect.runFork(Scope.close(firstScope, Exit.void)) }
  let ctx = yield* build(dying(inner, point, sender, receiver, first), scope)
  const inCtx = <Y>(e: Effect.Effect<Y, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<Y, unknown>
  const started = yield* Effect.exit(Effect.timeout(start(inCtx), "5 seconds"))
  if (point === "after submit answers" && Exit.isSuccess(started)) first.dead = true
  // (until it died, or the case settled without dying)
  for (let t = 0; t < 3000 && !first.dead; t += 5) {
    const x = yield* Effect.exit(Effect.timeout(read(inCtx), "1 second"))
    if (Exit.isSuccess(x) && done(x.value)) break
    yield* Effect.sleep(5)
  }
  const recover = (recovery: boolean) => Effect.gen(function* () {
    died++
    if (stopping) { const o = yield* Effect.timeoutOption(Fiber.await(stopping), "5 seconds"); if (o._tag === "None") unreached ??= "the stopped provider did not finish closing in 5 s: the next one overlapped it" }
    yield* Scope.close(scope, Exit.void)
    scope = yield* Scope.make()
    const again = { dead: false, armed: true }
    ctx = yield* build(recovery ? dying(inner, point, sender, receiver, again, true) : inner, scope)
    return again
  })
  if (first.dead) {
    const again = yield* recover(point === "during recovery")
    if (point === "during recovery") {
      for (let t = 0; t < 1000 && !again.dead; t += 5) yield* Effect.sleep(5)
      if (again.dead) yield* recover(false)
      else unreached = "the fault never came: the recovering store never died in 1 s, so nothing died during recovery"
    }
  }
  let x = yield* Effect.orDie(read(inCtx))
  for (let t = 0; t < 4000 && !done(x); t += 20) { yield* Effect.sleep(20); x = yield* Effect.orDie(read(inCtx)) }
  // (a little longer: a send applied twice shows)
  yield* Effect.sleep(60)
  x = yield* Effect.orDie(read(inCtx))
  yield* Scope.close(scope, Exit.void)
  yield* Scope.close(innerScope, Exit.void)
  if (dir) rmSync(dir, { recursive: true, force: true })
  return { x, died, ...(unreached !== undefined ? { unreached } : {}) }
}).pipe(Effect.orDie) as Effect.Effect<{ readonly x: X; readonly died: number; readonly unreached?: string }>)

// ---------------------------------------------------------------- delivery across a restart point

const rpDims = [
  dimension("store", ["SQLite", "memory-durable"] as const),
  dimension("restart point", POINTS),
  dimension("first handler send", HKINDS),
  dimension("second handler send", HKINDS),
  dimension("handler turns", ["one turn", "two turns"] as const)
]
interface RpCase { readonly store: "SQLite" | "memory-durable"; readonly point: RestartPoint; readonly plan: ReadonlyArray<ReadonlyArray<string>> }
const rpCheck = (c: RpCase): Effect.Effect<Failure | undefined> => Effect.gen(function* () {
  const rid = `rp${++runCount}-${Date.now()}`
  const { x, died, unreached } = yield* withRestartPoint(c.store, c.point, "ordsend/", "ordrecv/", [recv, send],
    (inCtx) => inCtx((Actor.client(Send)({ r: rid }) as any).go.submit({ plan: c.plan })) as Effect.Effect<void, unknown>,
    (inCtx) => Effect.gen(function* () {
      const served = (yield* inCtx((Actor.client(Send)({ r: rid }) as any).report())) as ReadonlyArray<string>
      const log = (yield* inCtx((Actor.client(Recv)({ r: rid }) as any).log())) as ReadonlyArray<string>
      return { served, log }
    }),
    (o) => o.served.length > 0)
  if (unreached !== undefined) return fail(unreached)
  const why = judge({ where: "SQLite restarted", plan: c.plan, fx: [] }, { log: x.log, report: parsed(x.served), fx: [], troubles: [] }, true)
  // (a failure of any cause fails the file)
  return why === undefined ? undefined : fail(`${why} (the store died ${died} time(s))`)
})
const showRp = (c: RpCase) => `${c.store}, dying ${c.point}: turns ${c.plan.map((t) => `[${t.join(" ")}]`).join(" ")}\n    as JSON: ${JSON.stringify(c)}`

// ---------------------------------------------------------------- the callee to its caller: triggers, requests, elements, then a reply or a failure

const CKINDS = ["trigger", "request", "element"] as const
const backDims = [
  dimension("where", ["TestRuntime", "memory", "SQLite", "SQLite dying", "memory-durable dying"] as const),
  dimension("first callee send", CKINDS),
  dimension("second callee send", CKINDS),
  dimension("callee turns", ["one turn", "two turns"] as const),
  dimension("end", ["reply", "failure"] as const),
  dimension("restart point", POINTS)
]
interface BackCase { readonly where: string; readonly plan: ReadonlyArray<ReadonlyArray<string>>; readonly end: "reply" | "failure"; readonly point?: RestartPoint }
/** What the caller must log, in any order: each send (a request is logged by the method it calls), and the end. */
const expectedBack = (c: BackCase): Array<string> => {
  const out: Array<string> = []
  let seq = 0
  for (const t of c.plan) for (const k of t) out.push(`${k === "element" ? "el" : "note"}:${seq++}`)
  return [...out, `end:${c.end}`]
}
const judgeBack = (c: BackCase, log: ReadonlyArray<string>, atLeastOnce: boolean): string | undefined => {
  const want = expectedBack(c)
  for (const w of want) { const n = log.filter((l) => l === w).length; if (n === 0 || (n > 1 && !atLeastOnce)) return `the caller logged ${w} ${n} times: ${show(log)}, the callee made ${show(want)}` }
  if (log.some((l) => !want.includes(l))) return `the caller logged what the callee never sent: ${show(log)}`
  return undefined
}
const backRun = (c: BackCase): Effect.Effect<{ readonly log: ReadonlyArray<string>; readonly died: number; readonly unreached?: string }> => {
  const rid = `bk${++runCount}-${Date.now()}`
  const arg = { plan: c.plan, end: c.end }
  if (c.where === "TestRuntime") return quiet(Effect.gen(function* () {
    const rt = new TestRuntime().register(backRecv).register(backer)
    rt.invoke(Actor.idFor(Back)({ r: rid }), Back.methods.ask as never, arg as never)
    for (let i = 0; i < 20; i++) { rt.run(); rt.advance(1) }
    const f = Effect.runFork((Actor.methodClient(Back)(rt.messageClient(Back, Actor.idFor(Back)({ r: rid }))) as any).log() as Effect.Effect<ReadonlyArray<string>, unknown>)
    rt.run()
    const x = yield* Fiber.await(f)
    return { log: Exit.isSuccess(x) ? x.value : [`(no log: ${String(x.cause).split("\n")[0]})`], died: 0 }
  }))
  const read = (inCtx: <Y>(e: Effect.Effect<Y, unknown, any>) => Effect.Effect<Y, unknown>) => inCtx((Actor.client(Back)({ r: rid }) as any).log()) as Effect.Effect<ReadonlyArray<string>, unknown>
  const start = (inCtx: <Y>(e: Effect.Effect<Y, unknown, any>) => Effect.Effect<Y, unknown>) => inCtx((Actor.client(Back)({ r: rid }) as any).ask.submit(arg)) as Effect.Effect<void, unknown>
  const done = (log: ReadonlyArray<string>) => log.some((l) => l.startsWith("end:"))
  if (c.where === "memory") return quiet(Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build((ShemProvider.host as any)(backRecv, backer).pipe(Layer.provideMerge(ShemProvider.memory)) as Layer.Layer<never>)
    const inCtx = <Y>(e: Effect.Effect<Y, unknown, any>) => Effect.provide(e, ctx) as Effect.Effect<Y, unknown>
    yield* start(inCtx)
    let log = yield* read(inCtx)
    for (let t = 0; t < 3000 && !done(log); t += 10) { yield* Effect.sleep(10); log = yield* read(inCtx) }
    yield* Effect.sleep(40)
    return { log: yield* read(inCtx), died: 0 }
  })).pipe(Effect.orDie))
  const store = c.where.startsWith("SQLite") ? "SQLite" : "memory-durable"
  return Effect.map(withRestartPoint(store, c.where.endsWith("dying") ? c.point : undefined, "ordcallee/", "ordback/", [backRecv, backer], start, read, done), ({ x, died, unreached }) => ({ log: x, died, ...(unreached !== undefined ? { unreached } : {}) }))
}
const backCheck = (c: BackCase): Effect.Effect<Failure | undefined> => Effect.gen(function* () {
  const { log, died, unreached } = yield* backRun(c)
  if (unreached !== undefined) return fail(unreached)
  const why = judgeBack(c, log, c.where.endsWith("dying"))
  if (why === undefined) return undefined
  if (c.where !== "TestRuntime") { const again = yield* backRun(c); if (judgeBack(c, again.log, c.where.endsWith("dying")) === undefined) return undefined }
  // (a failure of any cause fails the file: ADV107-8, an element lost across a restart, is fixed)
  return fail(`${why}${died > 0 ? ` (the store died ${died} time(s))` : ""}`)
})
const showBack = (c: BackCase) => `${c.where}${c.point && c.where.endsWith("dying") ? ` (${c.point})` : ""}: the callee's turns ${c.plan.map((t) => `[${t.join(" ")}]`).join(" ")}, then a ${c.end}\n    as JSON: ${JSON.stringify(c)}`

/** Root causes known (none: every failure fails the file). */
const KNOWN: ReadonlyArray<{ readonly bucket: string; readonly note: string }> = []
const bucketOf = (_c: Case, _why: string): string | undefined => undefined

// ---------------------------------------------------------------- the suite

const one = process.env.SHEM_ORDERING_CASE
const started = Date.now()
finish(Effect.gen(function* () {
  if (process.env.SHEM_ORDERING_BACK_CASE !== undefined) {
    const c = JSON.parse(process.env.SHEM_ORDERING_BACK_CASE) as BackCase
    console.log(showBack(c))
    const run = yield* backRun(c)
    console.log(show(run))
    console.log(`judged: ${judgeBack(c, run.log, c.where.endsWith("dying")) ?? "holds"}`)
    return
  }
  if (process.env.SHEM_ORDERING_RP_CASE !== undefined) {
    const c = JSON.parse(process.env.SHEM_ORDERING_RP_CASE) as RpCase
    console.log(showRp(c))
    console.log(`judged: ${(yield* rpCheck(c))?.reason ?? "holds"}`)
    return
  }
  if (one !== undefined) {
    const c = JSON.parse(one) as Case
    console.log(showCase(c))
    const run = yield* runOf(c)
    console.log(show(run))
    console.log(`judged: ${judge(c, run, c.where === "SQLite restarted") ?? "holds"}`)
    return
  }
  const onlyPart = process.env.SHEM_ORDERING_ONLY   // (main, restart or callee: one part alone)
  const coverage = new Coverage("delivery", dims)
  const all = onlyPart === undefined || onlyPart === "main" ? casesOf() : []
  // failures by root cause: each cause found by this suite (pass 106) is its own `not ok` line, with its first cases,
  // so one cause does not hide another; a failure of no known cause is the main line's
  const failures = new Map<string, Array<string>>()
  for (const { row, c } of all) {
    coverage.saw(row)
    const f = yield* check(c)
    if (f !== undefined) { const b = bucketOf(c, f.reason) ?? ""; failures.set(b, [...(failures.get(b) ?? []), `${showCase(c)}\n  why: ${f.reason}`]) }
  }
  const name = "delivery: every send kind on TestRuntime, memory, SQLite (restarted) and Http.provider (delayed): each applied once, none lost, in any order; each reply and each of a child's elements arrives"
  // (a known cause's line is marked TODO, as common.ts's `property` marks it: it does not fail the file; its failing
  // regression is in adversarial106.ts)
  const line = (label: string, fs: ReadonlyArray<string> | undefined, note?: string) => {
    if (fs === undefined || fs.length === 0) { console.log(`ok - ${label}${note ? " # TODO known, not met in these runs (once fixed, remove the mark)" : ""}`); return }
    if (!note) markFailed()
    console.log(`not ok - ${label}${note ? ` # TODO known: ${note}` : ""}\n  ${fs.length} of ${all.length} cases fail; the first ${Math.min(3, fs.length)}:\n  ${fs.slice(0, 3).join("\n  ").split("\n").join("\n  ")}`)
  }
  if (onlyPart === undefined || onlyPart === "main") {
    line(name, failures.get(""))
    for (const k of KNOWN) line(`${name} [${k.bucket}]`, failures.get(k.bucket), k.note)
    coverage.report()
    console.log(`# ${all.length} cases (every pair of shapes); ran in ${Date.now() - started} ms`)
  }
  // across a restart point (pass 107): every point on SQLite and memory-durable, every pair of handler kinds
  const rpCoverage = new Coverage("delivery across a restart point", rpDims)
  if (onlyPart === undefined || onlyPart === "restart") {
  yield* shapePass("delivery across a restart point: the store dies before persist, after persist, mid-outbox, after deliver, during recovery or when submit answers, or the provider stops mid-outbox; each send applied at least once, none lost", rpCoverage,
    combinations(rpDims, 0, r), (row): RpCase => {
      const a = row["first handler send"]!, b = row["second handler send"]!
      const tail = r() < 0.5 ? [[pick(r, HKINDS)]] : []
      return { store: row["store"] as RpCase["store"], point: row["restart point"] as RestartPoint, plan: row["handler turns"] === "one turn" ? [[a, b], ...tail] : [[a], [b], ...tail] }
    }, rpCheck, showRp)
  rpCoverage.report()
  }
  // the callee to its caller (pass 107): triggers, requests and elements before a reply or a failure, in one turn or two
  const backCoverage = new Coverage("delivery, the callee to its caller", backDims)
  if (onlyPart === undefined || onlyPart === "callee") {
  yield* shapePass("delivery, the callee to its caller: its triggered requests, requests, elements and its reply or failure each arrive, none lost, nothing never sent", backCoverage,
    combinations(backDims, 0, r), (row): BackCase => {
      const a = row["first callee send"]!, b = row["second callee send"]!
      let plan: Array<Array<string>> = row["callee turns"] === "one turn" ? [[a, b]] : [[a], [b]]
      if (r() < 0.4) plan[plan.length - 1]!.push(pick(r, CKINDS))
      // (a request in the turn that ends is never sent: its maker ends with it, as the guide says; the end then waits a turn)
      if (plan[plan.length - 1]!.includes("request")) plan = [...plan, []]
      return { where: row["where"]!, plan, end: row["end"] as BackCase["end"], point: row["restart point"] as RestartPoint }
    }, backCheck, showBack)
  backCoverage.report()
  }
}))
