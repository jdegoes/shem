/**
 * Property suite: delivery on Effect Cluster (its in-process TestRunner), the
 * Cluster half of code/shem/test/properties/delivery.ts
 * (decision 289): a handler sender's turns send by every kind a handler has
 * (`trigger`, `request`, `reply`, `emit`, `timer`), and Effect code by every
 * kind a client has (`call`, `trigger`, `triggerAt(at)` past, now and 60 ms
 * ahead), each stamped with its sender's sequence number; the receiver logs
 * what it applies. For each (sender, receiver) pair, in any order (decision
 * 293: no order between messages): each send applied once (at least once
 * with restarts), none lost; each reply, and each of a child's elements.
 * Perturbation: the runner and provider rebuilt over the same storage while
 * sends are in flight.
 *
 * Generation (decision 289): every pair of shapes of every two dimensions
 * (where, the two handler kinds, one turn or two, the two Effect-code kinds),
 * each row with a random tail; coverage per shape is reported and a shape
 * never generated fails the file.
 *
 * Self-contained: the installed `shem` ships only its sources' build, so the
 * actors, the judge and the shapes helpers are Shem's own (`shem/test-properties/shapes`); the others are copied from Shem's
 * delivery.ts and shapes.ts (keep them in step). `SHEM_PROPERTY_SEED`,
 * `SHEM_PROPERTY_DEBUG`; `SHEM_ORDERING_CASE=<case JSON>` runs one case.
 */
import { writeSync } from "node:fs"
import { Context, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { inspect } from "node:util"
import { Actor, Call, Fn, Method, Mode, ShemProvider, Timer } from "shem"
import type { Dimension, Row } from "shem/test-properties/shapes"
import { combinations, Coverage as CoreCoverage, dimension, pick, rng, seedOf, take, verdict } from "shem/test-properties/shapes"
import * as ShemCluster from "../src/shem-cluster.js"

let unknownFailures = 0
const show = (v: unknown): string => inspect(v, { depth: 12, breakLength: 160, maxArrayLength: 20, maxStringLength: 200 })
const seed = process.env.SHEM_PROPERTY_SEED ?? "shem"

// ---------------------------------------------------------------- the shapes helpers: Shem's own (one copy, pass 109)

/** `Coverage` failing this file through its own counter. */
class Coverage extends CoreCoverage {
  constructor(suite: string, dims: ReadonlyArray<Dimension>) { super(suite, dims, () => { unknownFailures++ }) }
}

// ---------------------------------------------------------------- the actors (as delivery.ts)

const makeDefinitions = (Schema: any, Actor: any, Call: any, Method: any, Mode: any, Timer: any) => {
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
const { Recv, recv, Send, send, Recv2, backRecv, Back, backer } = makeDefinitions(Schema, Actor, Call, Method, Mode, Timer)

// ---------------------------------------------------------------- cases, by shapes

// (`slow storage`: the message storage's request saves take 30 ms, as a database's write, and the runner restarts right
// after Effect code's first send answers: a `triggerAt(at)` answered before its persisted send was saved was lost, and an
// actor's sends cut off by the stop were sent again only if something reached it later, pass 123)
const WHERE = ["Effect Cluster", "Effect Cluster restarted", "Effect Cluster restarted, slow storage"] as const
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
// (each part's rows picked from a stream of its own, and each case drawn from one of its own, from the seed, its part
// and its index: a case never depends on the cases before it, so a shard of this file, shards.ts, makes the whole
// run's cases)
const rowsStream = (part: string) => rng(seedOf(`${seed}:delivery:${part}:rows`))
const caseStream = (part: string, i: number) => rng(seedOf(`${seed}:delivery:${part}:${i}`))
const casesOf = (): Array<{ row: Record<string, string>; c: Case }> => combinations(dims, 400, rowsStream("main")).map((row, i) => {
  const r = caseStream("main", i)
  const a = row["first handler send"]!, b = row["second handler send"]!
  const tail = Array.from({ length: Math.floor(r() * 4) }, () => [pick(r, HKINDS), ...(r() < 0.4 ? [pick(r, HKINDS)] : [])])
  const plan = row["handler turns"] === "one turn" ? [[a, b], ...tail] : [[a], [b], ...tail]
  const fx = [row["first fx send"], row["second fx send"], ...Array.from({ length: Math.floor(r() * 3) }, () => pick(r, FXKINDS.slice(1)))].filter((k) => k !== "none") as Array<Fx>
  const where = row["where"] as Where
  return { row, c: { where, plan, fx, ...(where === "Effect Cluster restarted" ? { restartAfter: Math.floor(r() * 4) } : where === "Effect Cluster restarted, slow storage" ? { restartAfter: 1 } : {}) } }
})

// ---------------------------------------------------------------- running a case

interface Run {
  readonly log: ReadonlyArray<string>
  readonly report: { sent: number; echoSent: ReadonlyArray<number>; replies: ReadonlyArray<number>; elements: ReadonlyArray<string> } | string
  readonly fx: ReadonlyArray<{ readonly seq: number; readonly kind: Fx; readonly issued: number; readonly due: number; readonly at?: number }>
  readonly troubles: ReadonlyArray<string>
}
const quiet = <X, E>(body: Effect.Effect<X, E>): Effect.Effect<X, E> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  const keep = () => {}
  console.log = keep; console.error = keep; console.warn = keep; console.info = keep
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
const parsed = (served: ReadonlyArray<string>): Run["report"] => {
  if (served.length !== 1) return `served ${served.length} times: ${show(served)}`
  try { return JSON.parse(served[0]!) } catch { return `served ${served[0]}` }
}
/** Effect Cluster as its TestRunner assembles it, its storage and Shem's store kept across restarts (as properties-timers.ts). */
const clusterLayer = (hosted: Layer.Layer<never, never, any>, slow = false) => Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const store = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer())) as unknown as Layer.Layer<never>, storeScope)
  if (slow) {
    const messages = Context.get(store as any, MessageStorage.MessageStorage as any) as any
    const saveRequest = messages.saveRequest
    messages.saveRequest = (...a: Array<any>) => Effect.andThen(Effect.sleep("30 millis"), Effect.suspend(() => saveRequest.apply(messages, a)))
  }
  let scope = yield* Scope.make()
  // (over a slow storage, the cluster's poll for messages every 200 ms, as the adversarial checks have it: by default a
  // message whose save is slow waits for the next poll, seconds away)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer(slow ? { entityMessagePollInterval: "200 millis" } as never : undefined)))
  const build = () => bounded("a runner of the case", Layer.buildWithScope(hosted.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner), Layer.provide(Layer.succeedContext(store)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope))
  let ctx = yield* build()
  return {
    inCtx: <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>,
    restart: Effect.gen(function* () { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() }),
    close: Effect.suspend(() => Effect.andThen(Scope.close(scope, Exit.void), Scope.close(storeScope, Exit.void)))
  }
})
let runCount = 0
const AHEAD = 60
/** A runner's Layer built within a bound taken from this file's own builds: ten times the slowest seen so far, and at
 *  least 20 s. A build that does not finish fails its case, naming what it was (a runner whose storage froze while it
 *  started waited for ever, at no CPU, and the file printed nothing until the suite's deadline). */
const builds = { slowest: 0 }
/**
 * The file's watchdog, outside Effect (an uninterruptible wait, a Layer's acquisition, is not ended by a timeout): each
 * step of a case says what it waits on (`progress`), and a step that lasts longer than ten times the longest step so
 * far, and at least 60 s, ends the file, naming the case and the step, rather than leaving it silent until the suite's
 * deadline.
 */
const watch = { what: "starting", since: Date.now(), longest: 0 }
const progress = (what: string) => {
  const now = Date.now()
  watch.longest = Math.max(watch.longest, now - watch.since)
  watch.what = what; watch.since = now
}
setInterval(() => {
  const bound = Math.max(60_000, 10 * watch.longest), waited = Date.now() - watch.since
  if (waited <= bound) return
  // (written straight to stdout: a case's run silences console.log, `quiet`)
  writeSync(1, `not ok - properties-delivery: no progress for ${waited} ms (bound ${bound} ms, ten times the longest step so far, ${watch.longest} ms, or 60 s), waiting on: ${watch.what}\n`)
  process.exit(1)
}, 1000).unref()
const bounded = <A, E, R>(what: string, build: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.suspend(() => {
  const t = Date.now(), bound = Math.max(20_000, 10 * builds.slowest)
  return Effect.timeoutOrElse(Effect.tap(build, () => Effect.sync(() => { builds.slowest = Math.max(builds.slowest, Date.now() - t) })), {
    duration: `${bound} millis`,
    orElse: () => Effect.die(new Error(`${what}: its Layer did not build in ${bound} ms (ten times the slowest build of this file so far, ${builds.slowest} ms, or 20 s)`))
  })
})
const onCluster = (c: Case): Effect.Effect<Run> => quiet(Effect.gen(function* (): Generator<any, Run, any> {
  progress(`a main case: ${JSON.stringify(c).slice(0, 200)}`)
  const rid = `c${++runCount}-${Date.now()}`
  const cl = yield* clusterLayer((ShemProvider.host as any)(recv, send), c.where === "Effect Cluster restarted, slow storage")
  const { inCtx } = cl
  const troubles: Array<string> = []
  const safe = <X>(e: Effect.Effect<X, unknown>, otherwise: X, what: string): Effect.Effect<X> => Effect.map(Effect.exit(Effect.timeout(e, "5 seconds")), (x) => {
    if (Exit.isSuccess(x)) return x.value
    troubles.push(`${what} ended ${String(x.cause).split("\n")[0]!.slice(0, 200)}`)
    return otherwise
  })
  const askReport = (): Effect.Effect<ReadonlyArray<string>> => safe(inCtx((Actor.client(Send)({ r: rid }) as any).report()) as Effect.Effect<ReadonlyArray<string>, unknown>, [], "report")
  const askLog = (): Effect.Effect<ReadonlyArray<string>> => safe(inCtx((Actor.client(Recv)({ r: rid }) as any).log()) as Effect.Effect<ReadonlyArray<string>, unknown>, [], "log")
  const body = Effect.gen(function* (): Generator<any, Run, any> {
    const sender = Actor.client(Send)({ r: rid }) as any
    yield* safe(inCtx(sender.go.trigger({ plan: c.plan })), undefined, "go")
    const fx: Array<Run["fx"][number]> = []
    let steps = 0
    for (const [seq, kind] of c.fx.entries()) {
      if (c.restartAfter !== undefined && steps++ === c.restartAfter) yield* cl.restart
      const m = Actor.client(Recv)({ r: rid }) as any
      const issued = Date.now()
      const at = kind === "triggerAt-past" ? new Date(issued - 5000) : kind === "triggerAt-now" ? new Date(issued) : kind === "triggerAt-future" ? new Date(issued + AHEAD) : undefined
      const arg = { from: "fx", seq }
      yield* safe(inCtx(kind === "call" ? m.mark(arg) : kind === "trigger" ? m.mark.trigger(arg) : m.mark.triggerAt(at, arg)), undefined, `fx ${seq} (${kind})`)
      fx.push({ seq, kind, issued, due: at === undefined ? issued : Math.max(issued, at.getTime()), ...(at ? { at: at.getTime() } : {}) })
    }
    if (c.restartAfter !== undefined && steps <= c.restartAfter) yield* cl.restart
    let served: ReadonlyArray<string> = []
    let log: ReadonlyArray<string> = []
    for (let t = 0; t < 6000; t += 10) {
      served = yield* askReport()
      log = yield* askLog()
      if (served.length > 0 && log.filter((l) => l.startsWith("fx:")).length >= c.fx.length && Date.now() > Math.max(0, ...fx.map((x) => x.due)) + 10) break
      yield* Effect.sleep(10)
    }
    yield* Effect.sleep(60)
    if (c.restartAfter !== undefined) yield* cl.restart
    served = yield* askReport()
    log = yield* askLog()
    return { log, report: parsed(served), fx, troubles } satisfies Run
  })
  return yield* Effect.ensuring(body, cl.close)
}) as Effect.Effect<Run>)

// ---------------------------------------------------------------- the property (as delivery.ts)

/** Why a run loses a send, applies one twice, or applies one never sent; undefined if each is applied (in any order). */
const judge = (c: Case, run: Run, atLeastOnce: boolean): string | undefined => {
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
  // (on Cluster, after a runner's end an element can arrive after its stream's end, when no child is left to hear it:
  // decision 293 orders neither, so a restarted run's child may give fewer, never one twice or one not emitted)
  const partial = c.where.startsWith("Effect Cluster restarted")
  for (const [f, vs] of byFeed) if (partial ? new Set(vs).size !== vs.length && !atLeastOnce || vs.some((v) => v > 2) : (atLeastOnce ? sorted([...new Set(vs)]) : sorted(vs)) !== "0,1,2") return `the emitting child of send ${f} gave its elements as ${show(vs)}, emitted 0, 1, 2${t}`
  // Effect code: each once (at least once)
  const fxs = seqsOf("fx")
  for (const x of run.fx) {
    const n = fxs.filter((s) => s === x.seq).length
    if (n === 0 || (n > 1 && !atLeastOnce)) return `Effect code's send ${x.seq} (${x.kind}) applied ${n} times (log ${show(fxs)})${t}`
  }
  return undefined
}
/** Root causes known (none: ADV106-1 and ADV106-6, which these suites found, are fixed: every failure fails the file). */
const KNOWN: ReadonlyArray<{ readonly bucket: string; readonly note: string }> = []
const bucketOf = (_c: Case, _why: string): string | undefined => undefined
const showCase = (c: Case) => `${c.where}: turns ${c.plan.map((s) => `[${s.join(" ")}]`).join(" ")}; Effect code: ${c.fx.join(", ") || "nothing"}${c.restartAfter !== undefined ? `; restarted after ${c.restartAfter} send(s)` : ""}\n    as JSON: ${JSON.stringify(c)}`
const check = (c: Case): Effect.Effect<string | undefined> => Effect.gen(function* () {
  const run = yield* onCluster(c)
  if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${showCase(c)}\n# ${show(run)}`)
  return judge(c, run, c.restartAfter !== undefined)
})

// ---------------------------------------------------------------- restart points (pass 107, as delivery.ts)
//
// The runner dies at a named point of the delivery path (decision 289: the restart point is a shape), then a new
// runner and provider recover over the same storage. Dying: every later write to Shem's store is dropped, and the
// cluster's message storage drops its writes too (a request to save never answers): what the dead runner still does
// in memory reaches no one. The points, by the writes the Cluster provider makes:
// - before persist: the sender's first snapshot after the case began is never written;
// - after persist, before deliver: it is written, nothing after it;
// - mid-outbox: after it, one message is handed to the cluster's storage (one of the sends of the turn), nothing after;
// - after deliver, before ack: the receiver's first snapshot is written (it applied a wire), its reply/ack is not;
// - during recovery: after persist, then again during the recovery (its third store write), a third runner recovering.
// - after submit answers: the moment `submit` gives its receipt, nothing after it (the message storage's request saves
//   take 30 ms, as a database's write: a receipt given before its invoke reached the storage was lost, pass 122).
// - stopped mid-outbox: not a death but a stop (the runner's Layer scope closes, the documented way), begun the moment
//   the sender saves a turn whose outbox holds sends, the message storage's request saves taking 300 ms (a database's
//   write under load), so the stop interrupts those sends; the writes land (a stopping provider makes no more). The
//   sender is restored only if something reaches it later: a one-turn callee that ends its invocation never was, and
//   what it sent was lost (pass 123).
// - stopped mid-wake: stopped mid-outbox, then the runner that recovers (and wakes the sender, decision 316) stops too,
//   the moment the woken sender saves its outbox, its sends again interrupted (request saves taking 300 ms); a third
//   runner recovers. The wake was answered at once, so the third runner's wake, of the same id, was dropped as a
//   duplicate and the outbox never sent (pass 124).
// The case is started with `submit`, and the death armed once its submission is recorded (`~callee/<handle>`).

const POINTS = ["before persist", "after persist before deliver", "mid-outbox", "after deliver before ack", "during recovery", "after submit answers", "stopped mid-outbox", "stopped mid-wake"] as const
type RestartPoint = typeof POINTS[number]
type StoreSvc = ShemProvider.Store["Service"]
interface Death { dead: boolean; armed: boolean; senderPersisted: boolean; writes: number; gate?: { frozen: boolean }; stop?: () => void }
// (once: a dead runner's writes are dropped, and a later one, from its scope still closing in the background after the
// next runner was built, must not freeze the storage again under that runner: the protocol guard's mark removed at its
// close did, inside the next runner's Layer build, which no timeout can interrupt, and every shard waited for ever)
const die = (death: Death) => { if (death.dead) return; death.dead = true; if (death.gate) death.gate.frozen = true }
/** Shem's store for one runner, dying at `point` (`recovery`: a recovering runner, dying at its third write). */
const dyingStore = (inner: StoreSvc, point: RestartPoint | undefined, sender: string, receiver: string, death: Death, recovery: boolean): StoreSvc => {
  let stopped = false
  const decide = (key: string, value?: string): "land" | "drop" | "land and die" | "land and stop" => {
    if (stopped) return "land"
    if (death.dead) return "drop"
    if (!death.armed) { if (key.startsWith("~callee/") && !recovery) death.armed = true; return "land" }
    if (point === undefined) return "land"
    death.writes++
    if (recovery && point === "stopped mid-wake") return key.startsWith(sender) && value !== undefined && value.includes(`"out":[{`) ? "land and stop" : "land"
    if (recovery) return death.writes >= 3 ? "drop" : "land"
    switch (point) {
      case "before persist": return key.startsWith(sender) ? "drop" : "land"
      case "after persist before deliver": case "during recovery": return key.startsWith(sender) ? "land and die" : "land"
      case "mid-outbox": if (key.startsWith(sender)) death.senderPersisted = true; return "land"
      case "after deliver before ack": return key.startsWith(receiver) ? "land and die" : "land"
      case "after submit answers": return "land"   // (the death comes when `submit` answers: `withRestartPoint`)
      case "stopped mid-outbox": case "stopped mid-wake": return key.startsWith(sender) && value !== undefined && value.includes(`"out":[{`) ? "land and stop" : "land"
    }
  }
  const write = (key: (...a: Array<any>) => string, f: ((...a: Array<any>) => Effect.Effect<void, unknown>) | undefined) => f && ((...a: Array<any>) => Effect.suspend(() => {
    const d = decide(key(...a), typeof a[1] === "string" ? a[1] : undefined)
    if (process.env.SHEM_ORDERING_TRACE) process.stderr.write(`# ${recovery ? "recovery " : ""}write ${key(...a).slice(0, 80)}: ${d}\n`)
    if (d === "drop") { die(death); return Effect.void }
    return Effect.tap(f(...a), () => Effect.sync(() => {
      if (d === "land and die") die(death)
      // (a stop: the runner's scope closes; `dead` ends the first runner's part, and later writes still land)
      if (d === "land and stop") { death.dead = true; stopped = true; death.stop?.() }
    }))
  }))
  return {
    ...inner,
    save: write((id: string) => id, inner.save.bind(inner))!,
    ...(inner.saveClients ? { saveClients: write(() => "~clients", inner.saveClients.bind(inner)) } : {}),
    ...(inner.remove ? { remove: write((id: string) => `~remove:${id}`, (id: string) => inner.remove!(id)) } : {}),
    // (the protocol guard's record, `~protocol`, written by swap at the runner's start and every second, is the runner's
    // own bookkeeping, not a turn's: the points name writes of the actors' state and outbox, counted without it; a dead
    // runner's are dropped, as its other writes)
    ...(inner.swap ? { swap: (id: string, e: string | undefined, n: string | undefined) => Effect.suspend(() => death.dead && !stopped ? Effect.succeed(true) : inner.swap!(id, e, n)) } : {})
  } as StoreSvc
}
/** The cluster's message storage for one runner: once dead, its writes are dropped (a request to save never answers);
 *  mid-outbox, the first message saved after the sender's snapshot is the last write. */
const dyingMessages = (inner: any, point: RestartPoint | undefined, death: Death): any => new Proxy(inner, {
  get: (t, k) => {
    const v = Reflect.get(t, k, t)
    if (typeof v !== "function") return v
    return (...a: Array<any>) => {
      if (process.env.SHEM_ORDERING_TRACE && typeof k === "string" && !k.startsWith("unprocessed") && !k.startsWith("replies") && k !== "withTransaction")
        process.stderr.write(`# ${point ?? "plain"} message ${k}${death.dead ? " (dead)" : ""}: ${(() => { try { return JSON.stringify(a[0], (_k, v) => typeof v === "bigint" ? String(v) : v).slice(0, 1500) } catch { return "?" } })()}\n`)
      if (point === "after submit answers" && k === "saveRequest") return Effect.andThen(Effect.sleep("30 millis"), Effect.suspend(() => v.apply(t, a)))
      if ((point === "stopped mid-outbox" || point === "stopped mid-wake") && k === "saveRequest") return Effect.andThen(Effect.sleep("300 millis"), Effect.suspend(() => v.apply(t, a)))
      const out = v.apply(t, a)
      if (point === "mid-outbox" && death.senderPersisted && !death.dead && (k === "saveRequest" || k === "saveEnvelope") && Effect.isEffect(out))
        return Effect.tap(out as Effect.Effect<unknown, unknown>, () => Effect.sync(() => { if (process.env.SHEM_ORDERING_TRACE) process.stderr.write(`# message ${String(k)}: last\n`); die(death) }))
      return out
    }
  }
})
/** A run over a cluster whose runner dies at `point` and recovers: `start` submits the case on the first runner,
 *  `read` reads its outcome (on the last). */
const withRestartPoint = <X>(point: RestartPoint | undefined, sender: string, receiver: string, impls: ReadonlyArray<unknown>,
  start: (inCtx: <Y>(e: Effect.Effect<Y, unknown, any>) => Effect.Effect<Y, unknown>) => Effect.Effect<void, unknown>,
  read: (inCtx: <Y>(e: Effect.Effect<Y, unknown, any>) => Effect.Effect<Y, unknown>) => Effect.Effect<X, unknown>, done: (x: X) => boolean): Effect.Effect<{ readonly x: X; readonly died: number }> => quiet(Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never))) as unknown as Layer.Layer<never>, storeScope)
  const innerStore = Context.get(base as any, ShemProvider.Store as any) as StoreSvc
  const innerMessages = Context.get(base as any, MessageStorage.MessageStorage as any)
  // (a dead runner is frozen at the storage itself: some of its writes, a reply's, reach the storage object it was built
  // with, not through the runner's context; while `gate.frozen`, from a death until the next runner is built, nothing
  // reaches it, reads included, as a claim is a write in effect)
  const gate = { frozen: false }
  for (const k of Object.keys(innerMessages as any)) {
    const f = (innerMessages as any)[k]
    if (typeof f === "function" && k !== "withTransaction") (innerMessages as any)[k] = (...a: Array<any>) => gate.frozen ? Effect.never : f.apply(innerMessages, a)
  }
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)))
  const hosted = (ShemProvider.host as any)(...impls) as Layer.Layer<never, never, any>
  // (`plain`: the runner that recovers last, over the storage as it is)
  const build = (death: Death, mode: "first" | "recovery" | "plain", scope: Scope.Scope) => {
    const store = point === undefined || mode === "plain" ? innerStore : dyingStore(innerStore, point, sender, receiver, death, mode === "recovery")
    const ctx0 = Context.add(Context.add(base as any, ShemProvider.Store as any, store as never), MessageStorage.MessageStorage as any, dyingMessages(innerMessages, mode === "first" || (mode === "recovery" && point === "stopped mid-wake") ? point : undefined, death) as never)
    return bounded(`the ${mode} runner (${point ?? "no fault"}; ${death.dead ? "dead, its storage frozen" : "alive"}, ${death.writes} counted writes)`,
      Layer.buildWithScope(hosted.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner), Layer.provide(Layer.succeedContext(ctx0 as any)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope))
  }
  let died = 0
  const first: Death = { dead: false, armed: false, senderPersisted: false, writes: 0, gate }
  let scope = yield* Scope.make()
  let stopping: Fiber.Fiber<void> | undefined
  const firstScope = scope
  first.stop = () => { stopping = Effect.runFork(Scope.close(firstScope, Exit.void)) }
  const label = `${point ?? "no fault"} (${sender} to ${receiver})`
  progress(`${label}: building the first runner`)
  let ctx = yield* build(first, "first", scope)
  const inCtx = <Y>(e: Effect.Effect<Y, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<Y, unknown>
  progress(`${label}: starting the case`)
  const started = yield* Effect.exit(Effect.timeout(start(inCtx), "5 seconds"))
  progress(`${label}: waiting for the first runner's fault or the outcome`)
  if (point === "after submit answers" && Exit.isSuccess(started)) die(first)
  for (let t = 0; t < 3000 && !first.dead; t += 5) {
    const x = yield* Effect.exit(Effect.timeout(read(inCtx), "1 second"))
    if (Exit.isSuccess(x) && done(x.value)) break
    yield* Effect.sleep(5)
  }
  // (a dead runner's close never finishes, its storage frozen: given up after a while on purpose, as a process that
  // died never stops; a stopped one's close is awaited in full, `stopping`)
  const closeOld = (s: Scope.Closeable) => Effect.flatMap(Effect.forkDetach(Scope.close(s, Exit.void)), (f) => Effect.ignore(Effect.timeout(Fiber.await(f), "3 seconds")))
  const recover = (recovery: boolean) => Effect.gen(function* () {
    died++
    if (stopping) { const o = yield* Effect.timeoutOption(Fiber.await(stopping), "5 seconds"); if (o._tag === "None") return yield* Effect.die(new Error("the stopped runner did not finish closing in 5 s: the next runner would overlap it")) }
    stopping = undefined
    yield* closeOld(scope)
    scope = yield* Scope.make()
    const again: Death = { dead: false, armed: true, senderPersisted: false, writes: 0, gate }
    const againScope = scope
    again.stop = () => { stopping = Effect.runFork(Scope.close(againScope, Exit.void)) }
    gate.frozen = false
    progress(`${label}: building the ${recovery ? "recovering" : "last"} runner`)
    ctx = yield* build(again, recovery ? "recovery" : "plain", scope)
    progress(`${label}: the ${recovery ? "recovering" : "last"} runner built`)
    return again
  })
  if (first.dead) {
    const again = yield* recover(point === "during recovery" || point === "stopped mid-wake")
    if (point === "during recovery" || point === "stopped mid-wake") {
      for (let t = 0; t < 1500 && !again.dead; t += 5) yield* Effect.sleep(5)
      // (a fault planned and never come: the case did not test the point it names)
      if (!again.dead) return yield* Effect.die(new Error(`the fault never came: the recovering runner never died ${point} in 1.5 s`))
      yield* recover(false)
    }
  }
  const safeRead = Effect.map(Effect.exit(Effect.timeout(read(inCtx), "3 seconds")), (e) => Exit.isSuccess(e) ? e.value : undefined)
  progress(`${label}: reading the outcome`)
  let x = yield* safeRead
  for (let t = 0; t < 6000 && (x === undefined || !done(x)); t += 20) { yield* Effect.sleep(20); x = yield* safeRead }
  yield* Effect.sleep(80)
  x = (yield* safeRead) ?? x
  progress(`${label}: closing its runners`)
  yield* closeOld(scope)
  yield* closeOld(storeScope)
  progress(`${label}: done`)
  if (x === undefined) return yield* Effect.die(new Error("no outcome could be read"))
  return { x, died }
}) as Effect.Effect<{ readonly x: X; readonly died: number }>)

// ---------------------------------------------------------------- delivery across a restart point

const rpDims = [
  dimension("restart point", POINTS),
  dimension("first handler send", HKINDS),
  dimension("second handler send", HKINDS),
  dimension("handler turns", ["one turn", "two turns"] as const)
]
interface RpCase { readonly point: RestartPoint; readonly plan: ReadonlyArray<ReadonlyArray<string>> }
const rpCheck = (c: RpCase): Effect.Effect<{ readonly why: string; readonly bucket?: string } | undefined> => Effect.gen(function* () {
  const rid = `rp${++runCount}-${Date.now()}`
  const run = yield* Effect.exit(withRestartPoint(c.point, "ordsend/", "ordrecv/", [recv, send],
    (inCtx) => inCtx((Actor.client(Send)({ r: rid }) as any).go.submit({ plan: c.plan })) as Effect.Effect<void, unknown>,
    (inCtx) => Effect.gen(function* () {
      const served = (yield* inCtx((Actor.client(Send)({ r: rid }) as any).report())) as ReadonlyArray<string>
      const log = (yield* inCtx((Actor.client(Recv)({ r: rid }) as any).log())) as ReadonlyArray<string>
      return { served, log }
    }),
    (o) => o.served.length > 0))
  if (Exit.isFailure(run)) return { why: `the run failed: ${String(run.cause).split("\n")[0]}` }
  const { x, died } = run.value
  const why = judge({ where: "Effect Cluster restarted", plan: c.plan, fx: [] }, { log: x.log, report: parsed(x.served), fx: [], troubles: [] }, true)
  // (every failure fails the file: ADV107-7 and ADV107-C1, which this property found, are fixed)
  return why === undefined ? undefined : { why: `${why} (the runner died ${died} time(s))` }
})
const showRp = (c: RpCase) => `Effect Cluster, dying ${c.point}: turns ${c.plan.map((t) => `[${t.join(" ")}]`).join(" ")}\n    as JSON: ${JSON.stringify(c)}`

// ---------------------------------------------------------------- the callee to its caller (as delivery.ts)

const CKINDS = ["trigger", "request", "element"] as const
const backDims = [
  dimension("where", ["Effect Cluster", "Effect Cluster dying"] as const),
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
const backRun = (c: BackCase) => {
  const rid = `bk${++runCount}-${Date.now()}`
  const arg = { plan: c.plan, end: c.end }
  return withRestartPoint(c.where.endsWith("dying") ? c.point : undefined, "ordcallee/", "ordback/", [backRecv, backer],
    (inCtx) => inCtx((Actor.client(Back)({ r: rid }) as any).ask.submit(arg)) as Effect.Effect<void, unknown>,
    (inCtx) => inCtx((Actor.client(Back)({ r: rid }) as any).log()) as Effect.Effect<ReadonlyArray<string>, unknown>,
    (log) => log.some((l) => l.startsWith("end:")))
}
const backCheck = (c: BackCase): Effect.Effect<{ readonly why: string; readonly bucket?: string } | undefined> => Effect.gen(function* () {
  const once = (): Effect.Effect<{ why?: string; died: number }> => Effect.map(Effect.exit(backRun(c)), (e) => Exit.isFailure(e) ? { why: `the run failed: ${String(e.cause).split("\n")[0]}`, died: 0 } : { why: judgeBack(c, e.value.x, c.where.endsWith("dying")), died: e.value.died })
  const a = yield* once()
  if (a.why === undefined) return undefined
  // (every failure fails the file: ADV107-3, which this property found on Cluster too, is fixed)
  return { why: `${a.why}${a.died > 0 ? ` (the runner died ${a.died} time(s))` : ""}` }
})
const showBack = (c: BackCase) => `${c.where}${c.point && c.where.endsWith("dying") ? ` (${c.point})` : ""}: the callee's turns ${c.plan.map((t) => `[${t.join(" ")}]`).join(" ")}, then a ${c.end}\n    as JSON: ${JSON.stringify(c)}`

// ---------------------------------------------------------------- an acknowledgement and its fault (pass 124)
//
// Every operation Effect code is answered for once its message is kept (the Cluster README: "A creation, and a trigger
// due now, from Effect code return once the actor has applied them; a `submit`, and a `triggerAt(at)` or trigger due
// later, return once the invocation is saved in the message storage"), against every fault of that save: the runner
// stopping while it is under way (saves take 300 ms), or the message storage refusing it. An operation that answers
// must be applied, once, by the next runner; one that does not answer (interrupted) is applied at most once. On the
// old code a stop or a refusal ended the wait as if the save had landed: each operation answered and was lost.
const AckNote = Actor.define("acknote", { make: { r: Schema.String }, methods: { note: { argument: { n: Schema.Number } }, get: { result: Schema.Number } } })
const ackNote = Actor.implement(AckNote)({
  state: Schema.Number, methods: { note: ({ state, argument }) => ({ state: state + argument.n }), get: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) }
})
const ACK_OPS = ["create", "trigger", "triggerAt ahead", "triggerAt now", "submit"] as const
const ACK_FAULTS = ["stopped while saving", "save refused"] as const
const ackDims = [dimension("operation", ACK_OPS), dimension("fault", ACK_FAULTS)]
interface AckCase { readonly op: typeof ACK_OPS[number]; readonly fault: typeof ACK_FAULTS[number] }
const ackCheck = (c: AckCase): Effect.Effect<{ readonly why: string } | undefined> => quiet(Effect.gen(function* () {
  progress(`an acknowledgement case: ${JSON.stringify(c)}`)
  const storeScope = yield* Scope.make()
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer())) as unknown as Layer.Layer<never>, storeScope)
  const messages = Context.get(base as any, MessageStorage.MessageStorage as any) as any
  const saveRequest = messages.saveRequest
  // (armed once the actor exists: the next request saved for it is the operation's)
  const fault: { armed: boolean; stop?: () => void } = { armed: false }
  messages.saveRequest = (...a: Array<any>) => {
    const text = (() => { try { return JSON.stringify(a[0], (_k, v) => typeof v === "bigint" ? String(v) : v) } catch { return "" } })()
    if (fault.armed && text.includes(`"entityType":"Shem/acknote"`)) {
      fault.armed = false
      if (c.fault === "save refused") return Effect.fail(new Error("the message storage refused the save"))
      fault.stop?.()
    }
    return Effect.andThen(Effect.sleep(c.fault === "stopped while saving" ? "300 millis" : "0 millis"), saveRequest.apply(messages, a))
  }
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)))
  const build = (scope: Scope.Scope) => bounded("an acknowledgement case's runner", Layer.buildWithScope(ShemProvider.host(ackNote).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.succeedContext(base as any)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope))
  const closeOld = (s: Scope.Closeable) => Effect.flatMap(Effect.forkDetach(Scope.close(s, Exit.void)), (f) => Effect.flatMap(Effect.timeoutOption(Fiber.await(f), "5 seconds"),
    (o) => o._tag === "None" ? Effect.die(new Error("a runner's scope did not finish closing in 5 s: the next runner would overlap it")) : Effect.void))
  const rid = `ack${++runCount}-${Date.now()}`
  let scope = yield* Scope.make()
  const first = scope
  let stopping: Fiber.Fiber<void> | undefined
  fault.stop = () => { stopping = Effect.runFork(Scope.close(first, Exit.void)) }
  let ctx = yield* build(scope)
  const inCtx = <Y>(e: Effect.Effect<Y, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<Y, unknown>
  // the actor the operation reaches: one for an argument, created on first use (a creation makes its own)
  let target: ActorIdOf | undefined
  if (c.op !== "create") { yield* inCtx(Actor.client(AckNote)({ r: rid }).get()); target = { r: rid } }
  fault.armed = true
  const op = c.op === "create"
    ? Effect.map(Actor.create(AckNote)({ r: rid }), (made) => { target = Actor.idOf(made) })
    : Effect.suspend(() => { const n = Actor.client(AckNote)({ r: rid }); return c.op === "trigger" ? n.note.trigger({ n: 3 })
        : c.op === "triggerAt ahead" ? n.note.triggerAt(new Date(Date.now() + 400), { n: 3 })
          : c.op === "triggerAt now" ? n.note.triggerAt(new Date(Date.now() - 10), { n: 3 })
            : Effect.asVoid(n.note.submit({ n: 3 })) })
  const acked = yield* Effect.exit(Effect.timeout(inCtx(op), "6 seconds"))
  if (stopping) { const o = yield* Effect.timeoutOption(Fiber.await(stopping), "5 seconds"); if (o._tag === "None") return yield* Effect.die(new Error("the stopped runner did not finish closing in 5 s: the next runner would overlap it")) }
  yield* closeOld(scope)
  scope = yield* Scope.make()
  ctx = yield* build(scope)
  // (a creation: the created actor is noted once it answers, so its value is 3 when it exists)
  const read = (t: ActorIdOf) => "r" in t ? Actor.client(AckNote)(t).get()
    : Effect.suspend(() => { const n = Actor.fromId(AckNote)(t); return c.op === "create" ? Effect.andThen(n.note({ n: 3 }), n.get()) : n.get() })
  let held = -1
  const want = Exit.isSuccess(acked) ? 3 : undefined
  for (let i = 0; i < 12; i++) {
    yield* Effect.sleep("300 millis")
    if (target === undefined) break
    const got = yield* Effect.exit(Effect.timeout(inCtx(read(target)), "3 seconds"))
    held = Exit.isSuccess(got) ? got.value : -2
    if (held === 3 && (c.op === "create" || i >= 2)) break
  }
  yield* closeOld(scope)
  yield* closeOld(storeScope)
  if (stopping === undefined && c.fault === "stopped while saving") return { why: "the fault never came: no request for the actor was saved after the operation began" }
  if (want === 3 && held !== 3) return { why: `the operation answered, and the actor holds ${held}, not 3 (applied once)` }
  if (want === undefined && held > 3) return { why: `the operation did not answer (${String(Exit.isFailure(acked) ? acked.cause : "").split("\n")[0]}), and the actor holds ${held}: applied more than once` }
  return undefined
}).pipe(Effect.catchCause((cause) => Effect.succeed({ why: `the run failed: ${String(cause).split("\n")[0]}` }))) as Effect.Effect<{ readonly why: string } | undefined>)
type ActorIdOf = { readonly r: string } | ReturnType<typeof Actor.idOf<typeof AckNote>>
const showAck = (c: AckCase) => `Effect Cluster: ${c.op}, ${c.fault}\n    as JSON: ${JSON.stringify(c)}`

// ---------------------------------------------------------------- a send whose save is refused (pass 125)
//
// Every send that is not an acknowledged operation (pass 124's part covers those), against the message storage refusing
// its save once or three times in a row, on a runner that keeps running: an actor's triggered request, its request and
// the reply to it, its timer, its function call and the function's end, and Effect code's call, the reply to it, and a
// streamed element. Each must still arrive (applied once, the caller answered). On the old code the refused send was
// dropped: kept in the actor's outbox, it went again only once the actor was next restored, and a caller waited for ever.
const RefNote = Actor.define("refnote", {
  make: { r: Schema.String },
  methods: { note: { argument: { n: Schema.Number } }, echo: { argument: { n: Schema.Number }, result: Schema.Number }, feed: { emits: Schema.Number, result: Schema.Number }, get: { result: Schema.Number } }
})
const refNote = Actor.implement(RefNote)({
  state: Schema.Number, methods: {
    note: ({ state, argument }) => ({ state: state + argument.n }),
    echo: ({ state, argument, succeed }) => ({ state: state + argument.n, do: [succeed(argument.n)] }),
    feed: ({ state, emit, succeed }) => [emit(1), emit(2), emit(3), succeed(state)],
    get: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }) }
})
const RefFive = Fn.define("refsends.five", { result: Schema.Number })
const refFive = Fn.implement(RefFive)(() => Effect.succeed(5))
const RefSender = Actor.define("refsender", {
  make: { r: Schema.String },
  methods: { trigger: { argument: { n: Schema.Number } }, request: { result: Schema.Number }, timer: { result: Schema.Number }, fn: { result: Schema.Number } }
})
const refSender = Actor.implement(RefSender)({
  calls: { note: Call.one(RefNote.methods.note) },
  methods: {
    trigger: ({ argument, request, trigger }) => [trigger.note({ n: argument.n }, Actor.idFor(RefNote)({ r: "n" }))],
    request: Method.implement(RefSender.methods.request)({
      calls: { e: Call.one(RefNote.methods.echo) },
      on: { start: ({ request }) => [request.e({ n: 4 }, Actor.idFor(RefNote)({ r: "n" }))], response: { e: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    }),
    timer: Method.implement(RefSender.methods.timer)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ request }) => [request.t({ millis: 50 })], response: { t: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? 6 : -1)] } }
    }),
    fn: Method.implement(RefSender.methods.fn)({
      calls: { q: Call.one(RefFive) },
      on: { start: ({ request }) => [request.q(undefined)], response: { q: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    })
  }
})
/** Each send, and which save is its: the `skip`-th request saved for `entity` after the case begins (counting from 0). */
const REF_SENDS = {
  "actor's triggered request": { entity: "Shem/refnote", skip: 0 },
  "actor's request": { entity: "Shem/refnote", skip: 0 },
  "reply to an actor": { entity: "Shem/refsender", skip: 1 },
  "actor's timer": { entity: "Shem/refsender", skip: 1 },
  "actor's function call": { entity: "ShemFn", skip: 0 },
  "function's end": { entity: "Shem/refsender", skip: 1 },
  "Effect code's call": { entity: "Shem/refnote", skip: 0 },
  "reply to Effect code": { entity: "ShemCall", skip: 0 },
  "element to Effect code": { entity: "ShemCall", skip: 1 }
} as const
type RefSend = keyof typeof REF_SENDS
const REF_TIMES = ["once", "three times in a row"] as const
const refDims = [dimension("send", Object.keys(REF_SENDS) as ReadonlyArray<RefSend>), dimension("refused", REF_TIMES)]
interface RefCase { readonly send: RefSend; readonly refused: typeof REF_TIMES[number] }
const refCheck = (c: RefCase): Effect.Effect<{ readonly why: string } | undefined> => quiet(Effect.gen(function* () {
  progress(`a refused-send case: ${JSON.stringify(c)}`)
  const storeScope = yield* Scope.make()
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer())) as unknown as Layer.Layer<never>, storeScope)
  const messages = Context.get(base as any, MessageStorage.MessageStorage as any) as any
  const saveRequest = messages.saveRequest
  const { entity, skip } = REF_SENDS[c.send]
  const fault = { armed: false, seen: 0, left: c.refused === "once" ? 1 : 3, refused: 0 }
  messages.saveRequest = (...a: Array<any>) => {
    if (fault.armed && String(a[0]?.envelope?.address?.entityType ?? "") === entity) {
      if (fault.seen++ >= skip && fault.left > 0) { fault.left--; fault.refused++; fault.seen--; return Effect.fail(new Error("the message storage refused the save")) }
    }
    return saveRequest.apply(messages, a)
  }
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)))
  const scope = yield* Scope.make()
  const ctx = yield* bounded("a refused-send case's runner", Layer.buildWithScope(ShemProvider.host(refNote, refSender).pipe(Layer.provide(refFive), Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.succeedContext(base as any)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope))
  const inCtx = <Y>(e: Effect.Effect<Y, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<Y, unknown>
  const note = Actor.client(RefNote)({ r: "n" }).get()
  const sender = Actor.client(RefSender)({ r: "s" })
  // (both actors exist first, so the case's saves are its own)
  yield* inCtx(note)
  yield* inCtx(sender.fn())
  fault.armed = true
  const timed = <Y>(e: Effect.Effect<Y, unknown, any>) => Effect.exit(Effect.timeout(inCtx(e), "10 seconds"))
  let why: string | undefined
  const expect = (got: Exit.Exit<unknown, unknown>, want: unknown, what: string) => {
    if (!Exit.isSuccess(got)) why = `${what} did not answer: ${String(got.cause).split("\n")[0]}`
    else if (JSON.stringify(got.value) !== JSON.stringify(want)) why = `${what} answered ${JSON.stringify(got.value)}, not ${JSON.stringify(want)}`
  }
  // the note's value once the case has had time to settle (each note or echo adds its number once)
  const settled = (want: number) => Effect.gen(function* () {
    let held = -1
    for (let i = 0; i < 30; i++) { yield* Effect.sleep("300 millis"); held = yield* inCtx(note); if (held === want && i >= 3) break }
    if (held !== want) why = `the note holds ${held}, not ${want} (applied once)`
  })
  switch (c.send) {
    case "actor's triggered request":
      yield* inCtx(sender.trigger.trigger({ n: 7 })); yield* settled(7); break
    case "actor's request": case "reply to an actor":
      expect(yield* timed(sender.request()), 4, "the request"); if (why === undefined) yield* settled(4); break
    case "actor's timer": expect(yield* timed(sender.timer()), 6, "the timer"); break
    case "actor's function call": case "function's end": expect(yield* timed(sender.fn()), 5, "the function call"); break
    case "Effect code's call": case "reply to Effect code":
      expect(yield* timed(Effect.suspend(() => { const n = Actor.client(RefNote)({ r: "n" }); return n.echo({ n: 2 }) })), 2, "the call"); if (why === undefined) yield* settled(2); break
    case "element to Effect code": {
      const got = yield* timed(Effect.map(Ch.runCollect(Actor.client(RefNote)({ r: "n" }).feed()), (xs) => Array.from(xs)))
      expect(got, [1, 2, 3], "the streamed call"); break
    }
  }
  yield* Effect.flatMap(Effect.forkDetach(Scope.close(scope, Exit.void)), (f) => Effect.ignore(Effect.timeout(Fiber.await(f), "5 seconds")))
  yield* Scope.close(storeScope, Exit.void)
  if (why === undefined && fault.refused === 0) return { why: "the fault never came: no save of that send was refused" }
  return why === undefined ? undefined : { why }
}) as Effect.Effect<{ readonly why: string } | undefined>)
const showRef = (c: RefCase) => `Effect Cluster: the ${c.send}, its save refused ${c.refused}\n    as JSON: ${JSON.stringify(c)}`

/** A shape pass (as shapes.ts's `shapePass`): each row checked, failures of a known cause on their own TODO line. Each
 *  case is the next of the file's whole list (shards.ts): a shard runs, and sees, only its own, and keeps its verdicts
 *  for the runner. `toCase` draws from the row's own stream (`caseStream`). */
const shapePass = <A>(name: string, coverage: Coverage, rows: ReadonlyArray<Row>, toCase: (row: Row, index: number) => A, check: (a: A) => Effect.Effect<{ readonly why: string; readonly bucket?: string } | undefined>, display: (a: A) => string) => Effect.gen(function* () {
  const unknown: Array<string> = [], known = new Map<string, Array<string>>()
  for (const [i, row] of rows.entries()) {
    const a = toCase(row, i)
    const { mine, planted } = take(`${name}\u0000${JSON.stringify(row)}\u0000${JSON.stringify(a)}`)
    if (!mine) continue
    coverage.saw(row)
    const f = planted !== undefined ? { why: planted } : yield* check(a)
    if (process.env.SHEM_PROPERTY_DEBUG) console.error(`# ${display(a)}: ${f ? f.why : "holds"}`)
    if (f === undefined) continue
    const line = `${display(a)}\n    why: ${f.why}`
    if (f.bucket === undefined) unknown.push(line); else known.set(f.bucket, [...(known.get(f.bucket) ?? []), line])
  }
  verdict({ kind: "pass", name, style: "shapes", total: rows.length, failures: unknown })
  if (unknown.length > 0) unknownFailures++
  for (const [b, ls] of known) verdict({ kind: "pass", name, style: "shapes", total: rows.length, failures: ls, known: { bucket: b } })
})

// ---------------------------------------------------------------- the suite

const one = process.env.SHEM_ORDERING_CASE
const started = Date.now()
Effect.runPromise(Effect.gen(function* () {
  if (process.env.SHEM_ORDERING_BACK_CASE !== undefined) {
    const c = JSON.parse(process.env.SHEM_ORDERING_BACK_CASE) as BackCase
    console.log(showBack(c))
    const run = yield* backRun(c)
    console.log(show(run))
    console.log(`judged: ${judgeBack(c, run.x, c.where.endsWith("dying")) ?? "holds"}`)
    return
  }
  if (process.env.SHEM_ORDERING_REF_CASE !== undefined) {
    const c = JSON.parse(process.env.SHEM_ORDERING_REF_CASE) as RefCase
    console.log(showRef(c))
    console.log(`judged: ${(yield* refCheck(c))?.why ?? "holds"}`)
    return
  }
  if (process.env.SHEM_ORDERING_RP_CASE !== undefined) {
    const c = JSON.parse(process.env.SHEM_ORDERING_RP_CASE) as RpCase
    console.log(showRp(c))
    console.log(`judged: ${(yield* rpCheck(c))?.why ?? "holds"}`)
    return
  }
  if (one !== undefined) {
    const c = JSON.parse(one) as Case
    console.log(showCase(c))
    const run = yield* onCluster(c)
    console.log(show(run))
    console.log(`judged: ${judge(c, run, c.restartAfter !== undefined) ?? "holds"}`)
    return
  }
  const onlyPart = process.env.SHEM_ORDERING_ONLY   // (main, restart, callee, ack or refused: one part alone)
  const coverage = new Coverage("delivery on Effect Cluster", dims)
  const all = onlyPart === undefined || onlyPart === "main" ? casesOf() : []
  const failures = new Map<string, Array<string>>()
  for (const { row, c } of all) {
    const { mine, planted } = take(`main\u0000${JSON.stringify(row)}\u0000${JSON.stringify(c)}`)
    if (!mine) continue
    coverage.saw(row)
    const why = planted ?? (yield* check(c))
    if (why !== undefined) { const b = bucketOf(c, why) ?? ""; failures.set(b, [...(failures.get(b) ?? []), `${showCase(c)}\n  why: ${why}`]) }
  }
  const name = "delivery on Effect Cluster (restarted): every send kind, each applied once, none lost, in any order; each reply and each of a child's elements arrives"
  // (a known cause's line is marked TODO: it does not fail the file; its failing regression is adversarial106's)
  if (onlyPart === undefined || onlyPart === "main") {
    verdict({ kind: "pass", name, style: "plain", total: all.length, failures: failures.get("") ?? [] })
    if ((failures.get("") ?? []).length > 0) unknownFailures++
    for (const k of KNOWN) verdict({ kind: "pass", name, style: "plain", total: all.length, failures: failures.get(k.bucket) ?? [], known: { bucket: k.bucket, note: k.note } })
    coverage.report()
    console.log(`# ${all.length} cases (every pair of shapes); ran in ${Date.now() - started} ms`)
  }
  if (onlyPart === undefined || onlyPart === "restart") {
    const rpCoverage = new Coverage("delivery on Effect Cluster across a restart point", rpDims)
    yield* shapePass("delivery on Effect Cluster across a restart point: the runner dies before persist, after persist, mid-outbox, after deliver, during recovery or when submit answers, or stops mid-outbox or mid-wake; each send applied at least once, none lost", rpCoverage,
      combinations(rpDims, 0, rowsStream("restart")), (row, i): RpCase => {
        const r = caseStream("restart", i)
        const a = row["first handler send"]!, b = row["second handler send"]!
        const tail = r() < 0.5 ? [[pick(r, HKINDS)]] : []
        return { point: row["restart point"] as RestartPoint, plan: row["handler turns"] === "one turn" ? [[a, b], ...tail] : [[a], [b], ...tail] }
      }, rpCheck, showRp)
    rpCoverage.report()
  }
  if (onlyPart === undefined || onlyPart === "callee") {
    const backCoverage = new Coverage("delivery on Effect Cluster, the callee to its caller", backDims)
    yield* shapePass("delivery on Effect Cluster, the callee to its caller: its triggered requests, requests, elements and its reply or failure each arrive, none lost, nothing never sent", backCoverage,
      combinations(backDims, 0, rowsStream("callee")), (row, i): BackCase => {
        const r = caseStream("callee", i)
        const a = row["first callee send"]!, b = row["second callee send"]!
        let plan: Array<Array<string>> = row["callee turns"] === "one turn" ? [[a, b]] : [[a], [b]]
        if (r() < 0.4) plan[plan.length - 1]!.push(pick(r, CKINDS))
        if (plan[plan.length - 1]!.includes("request")) plan = [...plan, []]
        return { where: row["where"]!, plan, end: row["end"] as BackCase["end"], point: row["restart point"] as RestartPoint }
      }, backCheck, showBack)
    backCoverage.report()
  }
  if (onlyPart === undefined || onlyPart === "ack") {
    const ackCoverage = new Coverage("acknowledgements on Effect Cluster", ackDims)
    yield* shapePass("acknowledgements on Effect Cluster: a creation, trigger, triggerAt or submit that answers is applied once, after a stop or a refusal of its save; one that does not answer is applied at most once", ackCoverage,
      combinations(ackDims, 0, rowsStream("ack")), (row): AckCase => ({ op: row["operation"] as AckCase["op"], fault: row["fault"] as AckCase["fault"] }), ackCheck, showAck)
    ackCoverage.report()
  }
  if (onlyPart === undefined || onlyPart === "refused") {
    const refCoverage = new Coverage("refused sends on Effect Cluster", refDims)
    yield* shapePass("refused sends on Effect Cluster: every send an actor, a function or Effect code makes, its save refused once or three times, still arrives, once, and its caller is answered", refCoverage,
      combinations(refDims, 0, rowsStream("refused")), (row): RefCase => ({ send: row["send"] as RefSend, refused: row["refused"] as RefCase["refused"] }), refCheck, showRef)
    refCoverage.report()
  }
}) as Effect.Effect<void>).then(() => process.exit(unknownFailures > 0 ? 1 : 0), (e) => { console.error(e); process.exit(1) })
