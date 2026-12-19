/**
 * Property suite: one stream's elements and its end, delivered in any order, each perhaps more than once (decision 462,
 * extending it to order within a stream). However they arrive, a receiver hears the stream's elements in the order
 * emitted, each once, and its end once, after the last; nothing after the end.
 *
 * Generation (decision 289, every applicable combination, each an equivalence class): how many elements (0, 1, 3);
 * where the end arrives among them (first, in the middle, last); the elements' order (as emitted, reversed, rotated by
 * one); and a re-send (none, an element again before the end, an element again after the end, the end again).
 *
 * Receivers, each the real code, fed the same arrivals:
 * - an actor's request (`ActorHost.receive`, every provider's host), the wires given to a host directly;
 * - Effect code's call (the local provider's client record, `internal/local.ts`, which a call from Effect code reads
 *   through its port), the stream's wires to it delivered in the generated order;
 * - TestRuntime's queue, its entries reordered as they are enqueued.
 *
 * The oracle is checked to catch what it is for: four mutants of a receiver (an end that does not wait; an element
 * heard twice; an element heard after the end; elements heard as they arrive, out of order), each naming the wrong
 * answer it makes (`wrongs`: the end early, an element twice, something after the end, elements out of order). After a
 * control (the unmutated model hears every case right), a mutant is caught only on a case where what it heard is wrong
 * by its named kind and no other; a case wrong by any other kind, or a crash, is a harness error (exit 2). A
 * wrong-target self-test judges one mutant against another's kind, and must find it not caught (ticket 114).
 *
 * Environment: `SHEM_PROPERTY_FAST=1` changes nothing (the product is small).
 */
import { Cause, Context, Duration, Effect, Exit, Layer, Logger, Option, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, ShemProvider, TestRuntime } from "../../src/shem/index.js"
import { ActorHost } from "../../src/shem/internal/host.js"
import { SYSTEM } from "../../src/shem/internal/launch.js"
import type { LocalSystem } from "../../src/shem/internal/local.js"
import type { Address, Transport, Wire } from "../../src/shem/internal/host.js"
import { arrive, heardAll } from "../../src/shem/internal/heard.js"
import type { InOrder } from "../../src/shem/internal/heard.js"
import { Coverage, dimension, product } from "./shapes-core.js"

let failed = false

// ---------------------------------------------------------------- the shapes

const COUNTS = ["0", "1", "3"] as const
const ENDS = ["first", "middle", "last"] as const
const ORDERS = ["as emitted", "reversed", "rotated"] as const
const RESENDS = ["none", "an element again before the end", "an element again after the end", "the end again"] as const
const dims = [dimension("count", COUNTS), dimension("end", ENDS), dimension("order", ORDERS), dimension("re-send", RESENDS)]
type Row = { readonly count: number; readonly end: typeof ENDS[number]; readonly order: typeof ORDERS[number]; readonly resend: typeof RESENDS[number] }
const applicable = (r: Row): boolean => {
  if (r.count === 0) return r.end === "last" && r.order === "as emitted" && (r.resend === "none" || r.resend === "the end again")
  if (r.count === 1) return r.end !== "middle" && r.order === "as emitted"
  return true
}

/** One arrival: element `i` (its value i + 1), or the end (its count, and its result). */
type Arrival = { readonly t: "element"; readonly i: number } | { readonly t: "end" }
const arrivals = (r: Row): Array<Arrival> => {
  const idx = Array.from({ length: r.count }, (_, i) => i)
  const els = r.order === "reversed" ? [...idx].reverse() : r.order === "rotated" ? [...idx.slice(1), ...idx.slice(0, 1)] : idx
  const seq: Array<Arrival> = els.map((i) => ({ t: "element", i }))
  const at = r.end === "first" ? 0 : r.end === "middle" ? Math.floor(seq.length / 2) : seq.length
  seq.splice(at, 0, { t: "end" })
  const endAt = seq.findIndex((a) => a.t === "end")
  if (r.resend === "an element again before the end") seq.splice(endAt, 0, { t: "element", i: 0 })
  if (r.resend === "an element again after the end") seq.push({ t: "element", i: r.count - 1 })
  if (r.resend === "the end again") seq.push({ t: "end" })
  return seq
}

/** What a receiver heard: each element's value, then `end <result>`. */
type Heard = Array<string>
const oracle = (count: number, heard: Heard): string | undefined => {
  const want = [...Array.from({ length: count }, (_, i) => String(i + 1)), `end ${count}`]
  return JSON.stringify(heard) === JSON.stringify(want) ? undefined : `heard ${JSON.stringify(heard)}, not ${JSON.stringify(want)}`
}

// ---------------------------------------------------------------- receiver: an actor's request (the host)

const Src = Actor.define("order462src", { methods: { feed: { argument: Schema.Number, emits: Schema.Number, result: Schema.Number } } })
const src = Actor.implement(Src)({ methods: { feed: ({ argument, emit, succeed }) => [...Array.from({ length: argument }, (_, i) => emit(i + 1)), succeed(argument)] } })
const Par = Actor.define("order462par", { methods: { go: { argument: Schema.Number }, report: { result: Schema.Array(Schema.String) } } })
const par = Actor.implement(Par)({
  state: Schema.Array(Schema.String), calls: { w: Call.one(Src.methods.feed) },
  on: { start: () => ({ state: [] }),
    emitted: { w: ({ state, element }) => ({ state: [...state, String(element)] }) },
    response: { w: ({ state, response }) => ({ state: [...state, `end ${Exit.isSuccess(response) ? response.value : "not ok"}`] }) }
  },
  methods: { go: ({ argument, request }) => [request.w(argument, Actor.idFor(Src)())], report: ({ state, succeed }) => [succeed(state)] }
})

const onHost = (count: number, seq: ReadonlyArray<Arrival>): Heard => {
  const sent: Array<readonly [Address, Wire]> = []
  const transport: Transport = { send: (to, w) => { sent.push([to, w]) }, schedule: () => {}, defect: (m) => { throw new Error(m) }, now: () => 0 }
  const host = ActorHost.start(par as never, { actor: Par.name, key: "arg:" } as never, transport)
  host.receive({ t: "invoke", handle: "go", method: "go", argument: count, key: "k-go", replyTo: { kind: "client", id: "c-go" } })
  const invoke = sent.find(([, w]) => w.t === "invoke")?.[1] as Extract<Wire, { t: "invoke" }> | undefined
  if (invoke === undefined) throw new Error("the request was not sent")
  for (const a of seq) host.receive(a.t === "element" ? { t: "element", handle: invoke.handle, value: a.i + 1, toCaller: true, i: a.i } : { t: "end", handle: invoke.handle, exit: { _tag: "Success", value: count }, toCaller: true, count })
  sent.length = 0
  host.receive({ t: "invoke", handle: "report", method: "report", argument: null, key: "k-report", replyTo: { kind: "client", id: "c-report" } })
  const end = sent.find(([, w]) => w.t === "end")?.[1] as Extract<Wire, { t: "end" }> | undefined
  return end?.exit?._tag === "Success" ? end.exit.value as Heard : [`(the report ended ${JSON.stringify(end?.exit)})`]
}

// ---------------------------------------------------------------- receiver: Effect code's call (the client record)

type Item = readonly [Address, Wire, string?]
const quiet = Logger.layer([])
const onLocalClient = (count: number, seq: ReadonlyArray<Arrival>): Promise<Heard> => Effect.runPromise(Effect.scoped(Effect.gen(function* () {
  const ctx = yield* Layer.build(ShemProvider.host(src).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(quiet)))
  const sys = (Context.get(ctx, ShemProvider.ShemProvider) as unknown as Record<symbol, LocalSystem>)[SYSTEM]!
  const q = sys as unknown as { deliver: (to: Address, wire: Wire, kept: string | undefined, then: (parked: boolean) => void) => void; queue: Array<Item>; run: () => void }
  const original = q.deliver.bind(sys)
  // (the stream's wires toward the call taken as the system delivers them; once its end is taken, delivered in the
  // generated order, re-sends included)
  const elements = new Map<number, Item>()
  let replaying = false
  q.deliver = (to, wire, kept, then) => {
    if (!replaying && to.kind === "client" && (wire.t === "element" || wire.t === "end") && wire.toCaller) {
      if (wire.t === "element" && wire.i !== undefined) elements.set(wire.i, [to, wire, kept])
      if (wire.t === "end") {
        const end: Item = [to, wire, kept]
        replaying = true
        for (const a of seq) { const it = a.t === "end" ? end : elements.get(a.i); if (it) q.queue.push(it) }
        queueMicrotask(() => q.run())
      }
      return then(false)
    }
    original(to, wire, kept, then)
  }
  const heard: Heard = []
  const run = Ch.runForEach(Actor.client(Src)().feed(count), (x) => Effect.sync(() => { heard.push(String(x)) }))
  // (a receiver that never ends the call fails the case: 5 s, far beyond a memory provider's few turns)
  const exit = yield* Effect.exit(Effect.timeoutOption(Effect.provide(run, ctx), Duration.seconds(5)))
  if (Exit.isSuccess(exit)) heard.push(Option.isSome(exit.value) ? `end ${String(exit.value.value)}` : "(no end: the call did not end in 5 s)")
  else heard.push(`end (failed: ${Cause.pretty(exit.cause).split("\n")[0]})`)
  return heard
})))

// ---------------------------------------------------------------- receiver: TestRuntime's queue

const onTestRuntime = (count: number, seq: ReadonlyArray<Arrival>): Heard => {
  const rt = new TestRuntime().register(src).register(par)
  type Deliver = (to: string, message: { _tag: string; value?: unknown }, front?: boolean, guard?: string, n?: number) => void
  const q = rt as unknown as { deliver: Deliver }
  const original = q.deliver.bind(rt)
  // (the stream's entries toward the parent taken as they are enqueued, then enqueued in the generated order)
  let element: Parameters<Deliver> | undefined, end: Parameters<Deliver> | undefined
  const taken: Array<Parameters<Deliver>> = []
  q.deliver = (to, message, front, guard, n) => {
    if (guard !== undefined && message._tag === "Element") { element ??= [to, message, front, guard, n]; taken.push([to, message, front, guard, n]); return }
    if (guard !== undefined && message._tag === "Closed") { end = [to, message, front, guard, n]; return }
    original(to, message, front, guard, n)
  }
  rt.invoke(Actor.idFor(Par)(), Par.methods.go, count)
  rt.run()
  for (const a of seq) {
    if (a.t === "end") { if (end) original(...end) }
    else { const e = taken.find((x) => x[4] === a.i); if (e) original(...e) }
  }
  void element
  rt.run()
  return [...(rt.state(Actor.idFor(Par)()).state as Heard)]
}

// ---------------------------------------------------------------- mutants (the oracle catches what it is for)

/** A model receiver (`arrive`, as the real ones use it), and mutants of it, each a bug as it would be written: each must
 *  fail the oracle somewhere.
 *  - "end does not wait": the end is heard as it arrives (decision 307's receivers, without the drop);
 *  - "heard twice": an element already heard is heard again when re-sent, not dropped;
 *  - "heard after the end": what the stream's route kept goes with its end, so an element arriving later is heard as new;
 *  - "out of order": each new index is heard as it arrives, and the end after all of them. */
const model = (mutant: "none" | "end does not wait" | "heard twice" | "heard after the end" | "out of order") => (count: number, seq: ReadonlyArray<Arrival>): Heard => {
  const heard: Heard = []
  let s: InOrder<number> | undefined, held = false, ended = false
  const seen = new Set<number>()
  const close = () => { ended = true; held = false; heard.push(`end ${count}`) }
  for (const a of seq) {
    if (ended) {
      if (mutant === "heard after the end" && a.t === "element") heard.push(String(a.i + 1))
      continue
    }
    if (a.t === "end") {
      if (held) continue
      if (mutant !== "end does not wait" && !heardAll(s, count)) { held = true; continue }
      close(); continue
    }
    if (mutant === "out of order") { if (seen.has(a.i)) continue; seen.add(a.i); heard.push(String(a.i + 1)); s = arrive(s, a.i, a.i + 1)?.state ?? s }
    else {
      const got = arrive(s, a.i, a.i + 1)
      if (got === undefined) { if (mutant === "heard twice") heard.push(String(a.i + 1)); continue }
      s = got.state
      for (const v of got.ready) heard.push(String(v))
    }
    if (held && heardAll(s, count)) close()
  }
  return heard
}

// ---------------------------------------------------------------- an element without its index: a defect, one path

/** The host, given element 1 without its index: a defect, and not heard (decision 462: every element toward its caller
 *  carries its index, so there is no path for one without). */
const unnumberedOnHost = (): string | undefined => {
  const sent: Array<Wire> = [], defects: Array<string> = []
  const transport: Transport = { send: (_, w) => { sent.push(w) }, schedule: () => {}, defect: (m) => { defects.push(m) }, now: () => 0 }
  const host = ActorHost.start(par as never, { actor: Par.name, key: "arg:" } as never, transport)
  host.receive({ t: "invoke", handle: "go", method: "go", argument: 1, key: "k-go", replyTo: { kind: "client", id: "c-go" } })
  const invoke = sent.find((w) => w.t === "invoke") as Extract<Wire, { t: "invoke" }>
  host.receive({ t: "element", handle: invoke.handle, value: 1, toCaller: true })
  host.receive({ t: "invoke", handle: "report", method: "report", argument: null, key: "k-report", replyTo: { kind: "client", id: "c-report" } })
  const report = sent.filter((w) => w.t === "end").at(-1) as Extract<Wire, { t: "end" }>
  const heard = report.exit?._tag === "Success" ? report.exit.value as Heard : []
  if (heard.length > 0) return `heard ${JSON.stringify(heard)}`
  if (!defects.some((d) => d.includes("without its index"))) return `no defect (${JSON.stringify(defects)})`
  return undefined
}
const unnumbered = unnumberedOnHost()
if (unnumbered === undefined) console.log("ok - ORDER462 an element toward its caller without its index is a defect at the host, not heard")
else { failed = true; console.log(`not ok - ORDER462 an element toward its caller without its index at the host: ${unnumbered}`) }

// ---------------------------------------------------------------- the pass

const coverage = new Coverage("stream-order", dims, () => { failed = true })
const rows = product(dims).map((r) => ({ count: Number(r["count"]), end: r["end"] as Row["end"], order: r["order"] as Row["order"], resend: r["re-send"] as Row["resend"] }) satisfies Row).filter(applicable)
const receivers: ReadonlyArray<readonly [string, (count: number, seq: ReadonlyArray<Arrival>) => Heard | Promise<Heard>]> = [
  ["an actor's request (the host)", onHost], ["Effect code's call (the client record)", onLocalClient], ["TestRuntime's queue", onTestRuntime], ["the model", model("none")]
]
const failures: Array<string> = []
for (const r of rows) {
  coverage.saw({ count: String(r.count), end: r.end, order: r.order, "re-send": r.resend })
  const seq = arrivals(r)
  for (const [name, f] of receivers) {
    let wrong: string | undefined
    try { wrong = oracle(r.count, await f(r.count, seq)) } catch (e) { wrong = `threw ${e instanceof Error ? e.message : String(e)}` }
    if (wrong !== undefined) failures.push(`${name}, ${r.count} elements, the end ${r.end}, ${r.order}, re-send ${r.resend} (${seq.map((a) => a.t === "end" ? "end" : a.i).join(" ")}): ${wrong}`)
  }
}
if (failures.length === 0) console.log(`ok - ORDER462 a stream's elements are heard in order, each once, and its end once after the last, however they arrive (${rows.length} cases, ${receivers.length} receivers)`)
else { failed = true; console.log(`not ok - ORDER462 (${failures.length} failures)\n  ${failures.slice(0, 20).join("\n  ")}`) }
// (the oracle's mutants, each judged by the wrong answer it names, after the control; ticket 114)
type Wrong = "the end early" | "an element twice" | "something after the end" | "out of order" | "otherwise wrong"
/** How what a receiver heard is wrong, by kind: none, if it is right. */
const wrongs = (count: number, heard: Heard): ReadonlyArray<Wrong> => {
  const kinds = new Set<Wrong>()
  const endAt = heard.findIndex((h) => h.startsWith("end "))
  const before = endAt < 0 ? heard : heard.slice(0, endAt)
  const firsts = before.filter((v, i) => before.indexOf(v) === i)
  if (endAt >= 0 && endAt < heard.length - 1) kinds.add("something after the end")
  if (firsts.length < before.length) kinds.add("an element twice")
  if (firsts.some((v, i) => i > 0 && Number(v) < Number(firsts[i - 1]))) kinds.add("out of order")
  if (endAt >= 0 && firsts.length < count) kinds.add("the end early")
  if (kinds.size === 0 && oracle(count, heard) !== undefined) kinds.add("otherwise wrong")
  return [...kinds]
}
const mutants = [["end does not wait", "the end early"], ["heard twice", "an element twice"], ["heard after the end", "something after the end"], ["out of order", "out of order"]] as const
const showRow = (r: Row) => `${r.count} elements, the end ${r.end}, ${r.order}, re-send ${r.resend}`
let harness = false
const harnessError = (name: string, why: string) => { harness = true; console.log(`harness error - ${name}: ${why}`) }
/** What a model receiver heard on each case, by kind; or the crash. */
const judgeModel = (m: Parameters<typeof model>[0]): ReadonlyArray<{ readonly r: Row; readonly kinds: ReadonlyArray<Wrong> }> | string => {
  try { return rows.map((r) => ({ r, kinds: wrongs(r.count, model(m)(r.count, arrivals(r))) })) } catch (e) { return `threw ${e instanceof Error ? e.message : String(e)}` }
}
const control = judgeModel("none")
const controlWrong = typeof control === "string" ? control : control.filter((x) => x.kinds.length > 0).map((x) => `${showRow(x.r)}: ${x.kinds.join(", ")}`).join("; ")
if (controlWrong !== "") harnessError("ORDER462 control", `the unmutated model receiver is wrong, so no mutant is judged: ${controlWrong}`)
else {
  console.log(`ok - ORDER462 control: the unmutated model receiver hears all ${rows.length} cases right`)
  const outcomes = new Map<string, ReadonlyArray<{ readonly r: Row; readonly kinds: ReadonlyArray<Wrong> }>>()
  /** The first case wrong by that kind alone, if any. */
  const caughtBy = (judged: ReadonlyArray<{ readonly r: Row; readonly kinds: ReadonlyArray<Wrong> }>, kind: Wrong) => judged.find((x) => x.kinds.length === 1 && x.kinds[0] === kind)
  for (const [m, kind] of mutants) {
    const name = `ORDER462 mutant "${m}"`
    const judged = judgeModel(m)
    if (typeof judged === "string") { harnessError(name, judged); continue }
    const other = judged.filter((x) => x.kinds.some((k) => k !== kind))
    if (other.length > 0) { harnessError(name, `wrong otherwise than by its kind (${kind}) on ${other.length} cases, e.g. ${showRow(other[0]!.r)}: ${other[0]!.kinds.join(", ")}`); continue }
    outcomes.set(m, judged)
    const caught = caughtBy(judged, kind)
    const n = judged.filter((x) => x.kinds.length > 0).length
    if (caught) console.log(`ok - ${name} is caught by its kind, ${kind}, on ${n} cases, e.g. ${showRow(caught.r)}`)
    else { failed = true; console.log(`not ok - ${name} is not caught by its kind, ${kind}: it passes every case`) }
  }
  // (the self-test: "heard after the end" hears nothing twice before its end, so judged against that kind it is not caught)
  const target = outcomes.get("heard after the end")
  if (target !== undefined) {
    const caught = caughtBy(target, "an element twice")
    if (caught === undefined) console.log(`ok - ORDER462 wrong-target: mutant "heard after the end" (something after the end) judged against an element twice: not caught`)
    else { failed = true; console.log(`not ok - ORDER462 wrong-target: mutant "heard after the end" judged against an element twice: caught on ${showRow(caught.r)}, so the kinds are not told apart`) }
  }
}
coverage.report()
process.exit(harness ? 2 : failed ? 1 : 0)
