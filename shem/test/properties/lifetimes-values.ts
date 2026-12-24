/**
 * (pass 79: a variant of lifetimes.ts whose handlers sometimes end or answer with a value its Schema refuses, a
 * result of 1.5 for a `Schema.Int`, in stopping turns too, decision 261; the actor names are its own.)
 *
 * Property suite: node lifetimes. Random actor programs, built from a small
 * vocabulary, run on memory, SQLite and TestRuntime, under random caller
 * scripts; the model's lifetime rules (research/shem-actor-function-model.md,
 * "Lifetimes"; DECISIONS 164–259) are checked on what every party heard.
 *
 * A case is three things:
 *
 * - actor A's `go` (streaming) and `bg` (one value, triggered) methods, both
 *   handled by one generated invocation program: a tree of slots
 *   (`Call.one`, `many`, `linked`, `modes`) whose children are requests to
 *   a function (F answers, fails or dies by its argument; S streams; W waits
 *   on a timer of its own), to actor B's `work`, or to `Timer.Sleep`, either
 *   plain (relays) or as request and mode nodes with behaviour and slots of
 *   their own, nested a few levels;
 * - B's `work`, another generated invocation program (functions and timers);
 * - the caller's script: call `go` (stopping its stream early or not),
 *   trigger `bg`, interrupt a call, `poke` A's root (a one-turn method that
 *   `succeedFor`s, `failFor`s, interrupts or `emitFor`s every invocation it
 *   serves, or enters a root mode holding one, whose stopping turn ends it;
 *   or starts a request node of A's root, below the root in no invocation),
 *   and wait.
 *
 * Every handler (`start`, `response`, `emitted`, `stop`; `done`, `yielded`
 * and `stopping` in a case's data) runs generated
 * actions: `call`, `enter`, `succeed`/`fail`, `succeedFor`/`failFor` of the
 * invocation the node belongs to (`provided.caller`), `interrupt` (a child, or
 * that invocation), `emit`, or nothing; some handlers throw (crashes). A
 * node runs generated actions on its first three turns only, so programs end.
 * Besides, every node records what it heard as elements flowing to the
 * client (`H<handle>` an invocation starting, `C<handle>` a request node
 * starting, `D:slot/<key>:outcome` a `response`, `Y:slot/<key>:` an `emitted`
 * passed up; B's records start with "b", as a relay passes B's elements up
 * unchanged), and each actor's root records what `ended` heard in its
 * state. Values say who made them: B's results are negative and its errors
 * start with "b"; A's root ends invocations with 99 or "p" (`poke`) and 98
 * or "q" (its root mode's stopping turn).
 *
 * The properties:
 *
 * - (a) every caller hears exactly one end: a call that has not ended once
 *   everything settled still has its invocation in the actor (else it waits
 *   for ever), and a call that ended has none left;
 * - (b) what a caller hears and what the parent's `ended` (A's root, for a
 *   client's call) or `done` (A's node, for B's `work`) hears of the same
 *   invocation agree;
 * - (c) once the caller interrupted every call left, no `go` invocation
 *   stays, every route has its node and every request node its route, and
 *   no callee serves a caller that is gone, nor does a caller wait on a
 *   callee that ended (an end lost: checked once everything settled too,
 *   and so in cases (d) does not compare, pass 118); after A's root
 *   interrupts what it still serves, nothing at all stays open (store snapshots on SQLite,
 *   the tree and routes on TestRuntime, `serving` on memory);
 * - (d) memory, SQLite and TestRuntime give the same trace and final state
 *   (TestRuntime only for cases without S or W: its functions are
 *   synchronous stand-ins, as its header says); handles are compared by
 *   their order of first appearance. Memory and SQLite run on the wall
 *   clock, where two messages with no order between them (decision 293:
 *   a timer's end and a caller's call, a forked call's turns and the
 *   script's next step) come in whichever order the machine's speed gives:
 *   so two providers are compared where their actors took their inputs in
 *   one order (every provider decides through one engine, which reports
 *   each input it is given: `decided`), and there they must agree
 *   exactly. A case whose inputs came in another order on one of them ran
 *   another schedule, not a disagreement: it is counted, and the counts
 *   printed with the suite.
 *
 * Exclusions (behaviour DECISIONS or the model intend), each at its check:
 * a call its caller interrupted or stopped early (ended may hear the
 * invocation's stopping turn's own end, decision 259); an invocation A's
 * root ended or removed (a parent hears nothing of a child it ends itself,
 * the model's lifetimes rule 3, even where the child's own stopping turn
 * answered its caller, decision 258); an invocation a crash removed (no
 * handler runs, ended included, decision 167).
 *
 * Known bugs would each be a `# TODO` check (`known`, `knownAgree`,
 * `knownParity`: none is open); the counterexamples of those found and
 * fixed (adversarial pass 77) are mixed into the generated cases, so a
 * default run meets each. `SHEM_LIFETIMES_CASE=<case JSON>` runs and
 * checks one case, printing its traces.
 *
 * Environment: `SHEM_PROPERTY_RUNS`, `SHEM_PROPERTY_SEED` (common.ts);
 * `SHEM_PROPERTY_DEBUG` prints each run's trace on stderr.
 */
import { Arbitrary, Effect, Exit, Fiber, Layer, Option, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Call, Fn, Method, Mode, ShemProvider, TestRuntime, Timer } from "../../src/shem/index.js"
import type { Failure, Known } from "./common.js"
import { elementOf, fail, finish, property, runs, show } from "./common.js"
import { decided } from "../../src/shem/internal/engine.js"
import { tempDir } from "../temp.js"

// ---------------------------------------------------------------- programs

type Target = "F" | "S" | "W" | "B" | "T"
type Ev = "start" | "done" | "yielded" | "stopping"
type Act =
  | { readonly a: "call"; readonly s: number; readonly x: number }
  | { readonly a: "enter"; readonly s: number; readonly m: number; readonly x: number }
  | { readonly a: "succeed" | "fail" | "succeedFor" | "failFor" | "emit"; readonly v: number; readonly bad?: true }
  | { readonly a: "interrupt"; readonly w: "child" | "caller" }
interface Node {
  readonly kind: "inv" | "req" | "mode"
  readonly target?: Target
  readonly slots: Array<Slot>
  readonly on: Record<Ev, Array<Act>>
  throwOn?: Ev
}
type ChildP = { readonly relay: Target } | Node
interface Slot { readonly op: "one" | "many" | "linked" | "modes"; readonly children: Array<ChildP>; readonly x: number }
type Step =
  | { readonly s: "call"; take?: number }
  | { readonly s: "trigger" }
  | { readonly s: "interrupt"; readonly c: number }
  | { readonly s: "poke"; readonly k: number }
  | { readonly s: "wait"; readonly ms: number }
/** `r`: a request node A's root starts (`poke` 7), with its own slots: a request below the root, in no invocation. */
interface Case { readonly a: Node; readonly b: Node; readonly r?: Node; readonly script: Array<Step> }

/** A node runs its generated actions on its first LIMIT turns only (so every program ends). */
const LIMIT = 3
const isNode = (c: ChildP): c is Node => !("relay" in c)
const targetOf = (c: ChildP): Target | undefined => isNode(c) ? c.target : c.relay
const usesAsync = (c: Case): boolean => {
  const walk = (n: Node): boolean => n.target === "S" || n.target === "W" || n.slots.some((s) => s.children.some((c) => isNode(c) ? walk(c) : c.relay === "S" || c.relay === "W"))
  return walk(c.a) || walk(c.b) || (c.r !== undefined && walk(c.r))
}

// ---------------------------------------------------------------- generating (a seeded PRNG: the case is data, shrunk by `shrinkCase`)

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const generate = (seed: number): Case => {
  const r = rng(seed)
  const pick = <T>(xs: ReadonlyArray<T>): T => xs[Math.floor(r() * xs.length)]!
  const n = (k: number) => Math.floor(r() * k)
  // (a request's value: its code, x mod 4, and its place in the program, so two places never request alike)
  let site = 0
  const xOf = () => n(20) + 20 * site++
  const act = (): Act => {
    const a = pick(["call", "call", "call", "enter", "enter", "succeed", "succeed", "fail", "succeedFor", "failFor", "interrupt", "emit"] as const)
    return a === "call" ? { a, s: n(3), x: xOf() } : a === "enter" ? { a, s: n(3), m: n(3), x: xOf() } : a === "interrupt" ? { a, w: pick(["child", "child", "caller"] as const) } : r() < 0.3 && (a === "succeed" || a === "succeedFor") ? { a, v: n(10), bad: true } : { a, v: n(10) }
  }
  // (a stopping turn may send and end invocations, nothing else, decision 258: only what its handler is offered)
  const stopAct = (): Act => { const a = pick(["succeed", "fail", "succeedFor", "failFor", "emit"] as const); return r() < 0.4 && (a === "succeed" || a === "succeedFor") ? { a, v: n(10), bad: true } : { a, v: n(10) } }
  const acts = (counts: ReadonlyArray<number>, f: () => Act) => Array.from({ length: pick(counts) }, f)
  const node = (kind: Node["kind"], side: "A" | "B", depth: number, target?: Target): Node => {
    const maxDepth = side === "A" ? 2 : 1
    const slots = depth >= maxDepth ? [] : Array.from({ length: pick([0, 1, 1, 2, 2, 3]) }, () => slot(side, depth))
    const nd: Node = {
      kind, ...(target ? { target } : {}), slots,
      on: { start: acts([0, 1, 1, 2], act), done: acts([0, 1, 1, 2], act), yielded: acts([0, 0, 1], act), stopping: acts([0, 1, 1], stopAct) }
    }
    if (r() < 0.12) nd.throwOn = pick(["start", "done", "yielded", "stopping"] as const)
    return nd
  }
  const targets = (side: "A" | "B", relay: boolean): ReadonlyArray<Target> =>
    side === "A" ? (relay ? ["F", "F", "B", "B", "T", "S", "W"] : ["F", "B", "B", "S", "W"]) : (relay ? ["F", "F", "T", "S", "W"] : ["F", "S", "W"])
  const child = (side: "A" | "B", depth: number, inModes: boolean): ChildP =>
    r() < 0.55 ? { relay: pick(targets(side, true)) }
      : inModes && r() < 0.4 ? node("mode", side, depth + 1) : node("req", side, depth + 1, pick(targets(side, false)))
  const slot = (side: "A" | "B", depth: number): Slot => {
    const op = pick(["one", "one", "many", "linked", "modes"] as const)
    return { op, x: xOf(), children: op === "modes" ? Array.from({ length: 1 + n(3) }, () => child(side, depth, true)) : [child(side, depth, false)] }
  }
  const step = (): Step => {
    const s = pick(["call", "call", "trigger", "interrupt", "interrupt", "poke", "poke", "wait", "wait"] as const)
    return s === "call" ? (r() < 0.25 ? { s, take: 1 + n(3) } : { s }) : s === "trigger" ? { s } : s === "interrupt" ? { s, c: n(4) }
      : s === "poke" ? { s, k: n(8) } : { s, ms: pick([10, 30]) }
  }
  const first: Step = r() < 0.2 ? { s: "call", take: 1 + n(3) } : { s: "call" }
  return { a: node("inv", "A", 0), b: node("inv", "B", 0), r: node("req", "A", 1, pick(targets("A", false))), script: [first, ...Array.from({ length: n(5) }, step)] }
}
/** Cases past runs found (shrunk counterexamples), mixed into the generated ones, so a default run meets them. */
const on = (o: Partial<Record<Ev, Array<Act>>> = {}): Record<Ev, Array<Act>> => ({ start: [], done: [], yielded: [], stopping: [], ...o })
const idle: Node = { kind: "inv", slots: [], on: on() }
const named: ReadonlyArray<Case> = [
  // a request node, interrupted by its parent, answers the invocation it belongs to in its stopping turn
  { a: { kind: "inv", on: on({ start: [{ a: "call", s: 0, x: 0 }], yielded: [{ a: "interrupt", w: "child" }] }),
    slots: [{ op: "one", x: 0, children: [{ kind: "req", target: "B", slots: [], on: on({ stopping: [{ a: "succeedFor", v: 1 }] }) }] }] }, b: idle, script: [{ s: "call" }] },
  // a linked child ends; a sibling's stopping turn answers the invocation being removed
  { a: { kind: "inv", on: on({ start: [{ a: "call", s: 0, x: 4 }] }), slots: [{ op: "linked", x: 0, children: [{ relay: "B" }] },
    { op: "one", x: 0, children: [{ kind: "req", target: "B", slots: [], on: on({ stopping: [{ a: "succeedFor", v: 1 }] }) }] }] },
    b: { kind: "inv", slots: [{ op: "one", x: 0, children: [{ relay: "T" }] }], on: on({ start: [{ a: "call", s: 0, x: 0 }], done: [{ a: "fail", v: 3 }] }) }, script: [{ s: "call" }] },
  // a request opens in a busy slot; the one it replaces fails the invocation in its stopping turn
  { a: { kind: "inv", on: on({ start: [{ a: "call", s: 0, x: 13 }], yielded: [{ a: "call", s: 0, x: 10 }] }),
    slots: [{ op: "one", x: 0, children: [{ kind: "req", target: "B", slots: [], on: on({ stopping: [{ a: "failFor", v: 8 }] }) }] }] }, b: idle, script: [{ s: "call" }] },
  // a linked child's node of B's invocation answers that invocation before it started
  { a: { kind: "inv", on: on({ start: [{ a: "call", s: 0, x: 3 }] }), slots: [{ op: "one", x: 0, children: [{ kind: "req", target: "B", slots: [], on: on() }] }] },
    b: { kind: "inv", on: on(), slots: [{ op: "linked", x: 4, children: [{ kind: "req", target: "F", slots: [], on: on({ start: [{ a: "succeedFor", v: 9 }] }) }] }] }, script: [{ s: "call" }] },
  // two B invocations alike (one linked) set timers due at one time; the first's failure ends the other's requester
  { a: { kind: "inv", on: on({ start: [{ a: "call", s: 0, x: 0 }] }), slots: [{ op: "linked", x: 0, children: [{ relay: "B" }] }, { op: "one", x: 0, children: [{ relay: "B" }] }] },
    b: { kind: "inv", slots: [{ op: "one", x: 0, children: [{ relay: "T" }] }], on: on({ start: [{ a: "call", s: 0, x: 0 }], done: [{ a: "fail", v: 3 }] }) }, script: [{ s: "call" }] },
  // a linked request node to B, with a linked function of its own: B's first element races the function's answer
  { a: { kind: "inv", on: on(), slots: [{ op: "linked", x: 13, children: [{ kind: "req", target: "B", on: on(), slots: [{ op: "linked", x: 1, children: [{ relay: "F" }] }] }] }] }, b: idle, script: [{ s: "call" }] },
  // A's root interrupts an invocation whose stopping handler throws
  { a: { kind: "inv", slots: [], on: on(), throwOn: "stopping" }, b: idle, script: [{ s: "call" }, { s: "trigger" }] }
]
const generated: Arbitrary.Arbitrary<Case> = Arbitrary.map(Arbitrary.array(elementOf(Array.from({ length: 256 }, (_, i) => i)), { minLength: 4, maxLength: 4 }),
  (b) => generate(((b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!) >>> 0))
const cases: Arbitrary.Arbitrary<Case> = Arbitrary.flatMap(elementOf(Array.from({ length: named.length + 3 }, (_, i) => i)), (i) => i < named.length ? Arbitrary.map(elementOf([0]), () => structuredClone(named[i]!) as Case) : generated)

// ---------------------------------------------------------------- showing and shrinking

const showActs = (xs: ReadonlyArray<Act>) => xs.map((a) => a.a === "call" ? `call(s${a.s},${a.x})` : a.a === "enter" ? `enter(s${a.s},m${a.m},${a.x})` : a.a === "interrupt" ? `interrupt(${a.w})` : `${a.a}(${a.v}${"bad" in a && a.bad ? "+0.5" : ""})`).join(" ")
const showNode = (nd: Node, indent: string): string => {
  const head = `${nd.kind}${nd.target ? ` → ${nd.target}` : ""}${nd.throwOn ? ` [throws on ${nd.throwOn}]` : ""}`
  const on = (Object.entries(nd.on) as Array<[Ev, Array<Act>]>).filter(([, xs]) => xs.length > 0).map(([e, xs]) => `${e}: ${showActs(xs)}`).join("; ")
  const slots = nd.slots.map((s, i) => `\n${indent}  s${i} ${s.op}${s.op === "linked" ? `(start ${s.x})` : ""}: ${s.children.map((c, j) => `${s.op === "modes" ? `m${j}=` : ""}${isNode(c) ? showNode(c, indent + "    ") : c.relay}`).join(", ")}`).join("")
  return `${head}${on ? ` {${on}}` : ""}${slots}`
}
const showCase = (c: Case) => `\nA.go/bg: ${showNode(c.a, "")}\nB.work: ${showNode(c.b, "")}${c.r && c.script.some((s) => s.s === "poke" && s.k === 7) ? `\nA's root request (poke 7): ${showNode(c.r, "")}` : ""}\nscript: ${c.script.map((s) => JSON.stringify(s)).join(", ")}\nas JSON: ${JSON.stringify(c)}`

const nodesOf = (c: Case): Array<Node> => {
  const out: Array<Node> = []
  const walk = (nd: Node) => { out.push(nd); for (const s of nd.slots) for (const ch of s.children) if (isNode(ch)) walk(ch) }
  walk(c.a); walk(c.b); if (c.r) walk(c.r)
  return out
}
/** Simpler cases: a script step fewer, a slot fewer, no crash, a handler's actions fewer, a node made a relay. */
const shrinkCase = (c: Case): ReadonlyArray<Case> => {
  const out: Array<Case> = []
  const edit = (f: (x: Case) => boolean) => { const x = structuredClone(c); if (f(x)) out.push(x) }
  c.script.forEach((_, i) => edit((x) => { x.script.splice(i, 1); return x.script.some((s) => s.s === "call") }))
  c.script.forEach((s, i) => { if (s.s === "call" && s.take !== undefined) edit((x) => { delete (x.script[i] as { take?: number }).take; return true }) })
  const count = nodesOf(c).length
  for (let k = 0; k < count; k++) {
    const nd = nodesOf(c)[k]!
    nd.slots.forEach((_, j) => edit((x) => { nodesOf(x)[k]!.slots.splice(j, 1); return true }))
    if (nd.throwOn) edit((x) => { delete nodesOf(x)[k]!.throwOn; return true })
    for (const ev of ["start", "done", "yielded", "stopping"] as const) if (nd.on[ev].length > 1) edit((x) => { nodesOf(x)[k]!.on[ev] = []; return true })
    nd.slots.forEach((s, j) => s.children.forEach((ch, i) => {
      if (isNode(ch)) edit((x) => { nodesOf(x)[k]!.slots[j]!.children[i] = { relay: ch.target ?? "F" }; return true })
      if (s.op === "modes" && s.children.length > 1) edit((x) => { nodesOf(x)[k]!.slots[j]!.children.splice(i, 1); return true })
    }))
  }
  for (let k = 0; k < count; k++) for (const ev of ["start", "done", "yielded", "stopping"] as const)
    nodesOf(c)[k]!.on[ev].forEach((_, i) => edit((x) => { nodesOf(x)[k]!.on[ev].splice(i, 1); return true }))
  return out
}

// ---------------------------------------------------------------- definitions

const F = Fn.define("ltv-f", { argument: Schema.Number, result: Schema.Number, error: Schema.String })
const S = Fn.define("ltv-s", { argument: Schema.Number, emits: Schema.String, result: Schema.Number, error: Schema.String })
const W = Fn.define("ltv-w", { argument: Schema.Number, result: Schema.Number, error: Schema.String })
const B = Actor.define("ltv-b", { methods: {
  work: { argument: Schema.Number, emits: Schema.String, result: Schema.Int, error: Schema.String },
  peek: { result: Schema.String }, log: { result: Schema.String }
} })
const A = Actor.define("ltv-a", { methods: {
  go: { argument: Schema.Number, emits: Schema.String, result: Schema.Int, error: Schema.String },
  bg: { argument: Schema.Number, result: Schema.Int, error: Schema.String },
  poke: { argument: Schema.Number, result: Schema.Number },
  peek: { result: Schema.String }, log: { result: Schema.String }
} })

/** A function's behaviour, by its argument: 0, 1 answer it; 2 fails; 3 dies. */
const code = (x: number) => ((x % 4) + 4) % 4
/** W's wait, and the timers' durations (3 mod 4: none the script's 10 ms steps, nor W's): by the requester's
 *  argument too, so two requests of one program, made by invocations of other arguments, do not tie. */
const W_MS = 25
const timerMs = (x: number, arg: number) => 11 + 4 * (((x + 7 * arg) % 9 + 9) % 9)
const fImpl = Fn.implement(F)((x) => code(x) === 2 ? Effect.fail(`f${x}`) : code(x) === 3 ? Effect.die("planned defect") : Effect.succeed(x))
const sImpl = Fn.implement(S)((x) => code(x) === 2 ? Ch.fail(`f${x}`) : code(x) === 3 ? Ch.die("planned defect")
  : Ch.fromIterable((function* () { yield `s${x}.1`; yield `s${x}.2`; return x })()))
const wImpl = Fn.implement(W)((x) => Effect.andThen(Effect.sleep(W_MS), code(x) === 2 ? Effect.fail(`f${x}`) : code(x) === 3 ? Effect.die("planned defect") : Effect.succeed(x)))
const functions = Layer.mergeAll(fImpl, sImpl, wImpl)

const State = Schema.Struct({ arg: Schema.Number, n: Schema.Number })
type St = { readonly arg: number; readonly n: number }
const EndLog = Schema.Struct({ endLog: Schema.Array(Schema.String) })
const Hold = Schema.Struct({ h: Schema.Struct({ id: Schema.String }), f: Schema.Boolean })
/** A response or outcome (an Exit), as the records spell it: `r<value>`, `i` (interrupted), `f<error>`. */
const said = (x: Exit.Exit<unknown, unknown>) => Exit.isSuccess(x) ? `r${String(x.value)}` : Exit.hasInterrupts(x) ? "i" : `f${String(Option.getOrUndefined(Exit.findErrorOption(x)))}`

/** The definition a relay requests, and how a request to it is called. */
const defOf = (t: Target): any => t === "F" ? F : t === "S" ? S : t === "W" ? W : t === "B" ? B.methods.work : Timer.Sleep
/** A request's argument, from a generated value and the turn (the code, x mod 4, kept). */
// (`base`: the invocation the request is made in, so requests of two invocations of one program differ, and so do
// their callees' timers: equal timers set a step apart race on the wall clock)
const argOf = (t: Target, x: number, n: number, base: number): unknown => t === "T" ? { millis: timerMs(x + 3 * n, base) } : x + 100 * n + 1000 * base
const callArgs = (t: Target, x: number, n: number, arg: number): Array<unknown> => t === "B" ? [argOf(t, x, n, arg), Actor.idFor(B)()] : [argOf(t, x, n, arg)]

interface Env { readonly side: "A" | "B"; readonly streams: boolean }
/** A node of a program, as a Shem node type. */
const build = (nd: Node, env: Env, method?: any): any => {
  const names = nd.slots.map((_, i) => `s${i}`)
  const childDef = (c: ChildP): any => isNode(c) ? build(c, env) : defOf(c.relay)
  // (a node has one modes table: the cases of all its `modes` slots, numbered across them, `m<g>`, each slot's from
  // `first[i]`; entering a case of one slot leaves the mode another slot's case put the node in)
  const calls: Record<string, unknown> = {}
  const modes: Record<string, unknown> = {}
  const first: Array<number> = []
  const modeSlot: Record<string, string> = {}
  nd.slots.forEach((s, i) => {
    if (s.op === "modes") {
      first[i] = Object.keys(modes).length
      s.children.forEach((c) => { const m = `m${Object.keys(modes).length}`; modes[m] = childDef(c); modeSlot[m] = names[i]! })
    } else calls[names[i]!] = s.op === "one" ? Call.one(childDef(s.children[0]!)) : s.op === "many" ? Call.many(childDef(s.children[0]!)) : Call.linked(childDef(s.children[0]!))
  })
  const callNames = names.filter((k) => k in calls)
  // (whether a slot's child can emit: any of its cases' emit Schemas has values; and whether a request's callee emits)
  // (a node type's elements are its `emit`; a definition's, as a mode that is a call, its `emits`)
  const emitsDef = (d: unknown): boolean => { const sc = (d as { schemas: Record<string, { ast: { _tag: string } } | undefined> }).schemas; return (sc["emit"] ?? sc["emits"])!.ast._tag !== "Never" }
  const emits = (slot: unknown): boolean => emitsDef((slot as { def: unknown }).def)
  const yieldsOf = (t: Target | undefined): boolean => t !== undefined && emits(Call.one(childDef({ relay: t })))
  // (a node's own number: its argument, a request node's to a timer 0)
  const argNum = (argument: unknown): number => typeof argument === "number" ? argument : 0
  // (`startWith` takes the node's argument, decision 373: the number its state's `arg` is built from)
  const startWith: Record<string, (argument: unknown) => unknown> = {}
  nd.slots.forEach((s, i) => {
    if (s.op !== "linked") return
    const t = targetOf(s.children[0]!)!
    startWith[names[i]!] = (argument: unknown) => t === "B" ? { argument: argOf(t, s.x, 0, argNum(argument)), to: Actor.idFor(B)() } : argOf(t, s.x, 0, argNum(argument))
  })
  const canEmit = nd.kind !== "inv" || env.streams
  const neg = env.side === "B"
  const value = (st: St, v: number) => neg ? -(1 + st.arg * 100 + v) : st.arg * 100 + v
  const error = (st: St, v: number) => `${neg ? "b" : ""}${nd.kind === "inv" ? "e" : "n"}${st.arg}.${v}`
  const firstChild = (ctx: any): unknown => {
    for (const k of names) {
      const v = k in calls ? ctx.calls[k] : ctx.mode
      if (!v) continue
      if ("id" in v) return v
      if ("handle" in v && v.handle) return v.handle
      const hs = Object.values(v as Record<string, unknown>)
      if (hs.length > 0) return hs[0]
    }
    return undefined
  }
  const baseOf = (ctx: any, st: St): number => nd.kind === "inv" ? st.arg : (ctx.provided?.base ?? st.arg)
  const interp = (a: Act, ctx: any, ev: Ev, st: St): Array<unknown> => {
    const stopping = ev === "stopping"
    const own = nd.kind === "inv" ? ctx.caller : ctx.provided?.caller
    switch (a.a) {
      case "call": {
        if (stopping) return []
        const callable = nd.slots.map((s, i) => [s, i] as const).filter(([s]) => s.op === "one" || s.op === "many")
        if (callable.length === 0) return []
        const [s, i] = callable[a.s % callable.length]!
        return [ctx.request[names[i]!](...callArgs(targetOf(s.children[0]!)!, a.x, st.n, baseOf(ctx, st)))]
      }
      case "enter": {
        if (stopping) return []
        const modes = nd.slots.map((s, i) => [s, i] as const).filter(([s]) => s.op === "modes")
        if (modes.length === 0) return []
        const [s, i] = modes[a.s % modes.length]!
        const m = a.m % s.children.length
        const t = targetOf(s.children[m]!)
        return [ctx.enter(`m${first[i]! + m}`, ...(t === undefined ? [a.x] : callArgs(t, a.x, st.n, baseOf(ctx, st))))]
      }
      // (a mode declares no error: its `fail` is a `succeed`)
      case "succeed": return [ctx.succeed(value(st, a.v) + (a.bad ? 0.5 : 0))]
      case "fail": return [nd.kind === "mode" ? ctx.succeed(value(st, a.v)) : ctx.fail(error(st, a.v))]
      case "succeedFor": return own ? [ctx.succeedFor(own, (neg ? -(7000 + a.v) : 7000 + a.v) + (a.bad ? 0.5 : 0))] : []
      case "failFor": return own ? [ctx.failFor(own, `${neg ? "b" : ""}s${a.v}`)] : []
      case "interrupt": {
        if (stopping) return []
        const h = a.w === "child" ? firstChild(ctx) : own
        return h ? [ctx.interrupt(h)] : []
      }
      case "emit": return canEmit && !(stopping && nd.kind !== "inv") ? [ctx.emit(`${env.side === "B" ? "b" : ""}E${a.v}`)] : []
    }
  }
  // (`label`: the slot a response or element came from, as the records name it: a mode's, the slot it was written in)
  const react = (ev: Ev | "received", label = "") => (ctx: any) => {
    // (on.start builds the first state from the argument: the foundation's `init` and `start` in one)
    const st: St = ev === "start" ? { arg: argNum(ctx.argument), n: 0 } : ctx.state
    if (ev !== "received" && nd.throwOn === ev && st.n < LIMIT) throw new Error(`planned crash on ${ev}`)
    const auto: Array<unknown> = []
    // (B's records start with "b": a relay passes B's elements up as they are)
    const b = env.side === "B" ? "b" : ""
    if (canEmit) {
      if (ev === "start" && nd.kind === "inv") auto.push(ctx.emit(`${b}H<${ctx.caller.id}>`))
      if (ev === "start" && nd.kind === "req") auto.push(ctx.emit(`${b}C<${ctx.callee.id}>`))
      if (ev === "done") auto.push(ctx.emit(`${b}D:${label}/<${ctx.key}>:${said(ctx.response)}`))
      if (ev === "yielded") auto.push(ctx.emit(`${b}Y:${label}/<${ctx.key}>:${String(ctx.element)}`))
      if (ev === "received") auto.push(ctx.emit(`${b}R:${String(ctx.element)}`))
    }
    const generated = ev !== "received" && st.n < LIMIT ? nd.on[ev].flatMap((a) => interp(a, ctx, ev, st)) : []
    return { state: { arg: st.arg, n: st.n + 1 }, do: [...auto, ...generated] }
  }
  const unlinked = callNames.filter((k) => nd.slots[names.indexOf(k)]!.op !== "linked")
  const on: Record<string, unknown> = {
    start: react("start"), stop: react("stopping"),
    // (a call's end, and each mode's: every mode here can end, none is a Schema)
    response: Object.fromEntries([...unlinked.map((k) => [k, react("done", k)]), ...Object.keys(modes).map((m) => [m, react("done", modeSlot[m])])]),
    // (only where the call or mode can emit, and a request's received only where its callee emits: a handler that
    // would never run is refused when built, decision 262)
    emitted: Object.fromEntries([...callNames.filter((k) => emits(calls[k])).map((k) => [k, react("yielded", k)]),
      ...Object.keys(modes).filter((m) => emitsDef(modes[m])).map((m) => [m, react("yielded", modeSlot[m])])]),
    ...(nd.kind === "req" && yieldsOf(nd.target) ? { received: react("received") } : {})
  }
  const common = {
    state: State, calls, ...(Object.keys(modes).length > 0 ? { modes } : {}), on,
    ...(Object.keys(startWith).length > 0 ? { startWith } : {}),
    // (the invocation a node belongs to: what its `succeedFor`, `failFor` and `interrupt` of "caller" name)
    ...(nd.kind === "inv" ? { provides: ({ caller, argument }: any) => ({ caller, base: argument }) } : { uses: { caller: Fn.incoming(A.methods.go), base: Fn.incoming(A.methods.go) } })
  }
  if (nd.kind === "inv") return (Method.implement as any)(method)(common)
  if (nd.kind === "req") return (Call.handled as any)(defOf(nd.target!), { ...common, emit: Schema.String })
  return (Mode.make as any)({ ...common, argument: Schema.Number, result: Schema.Int, emit: Schema.String })
}

const logEnd = (method: string) => ({ state, key, outcome }: any) => ({ state: { endLog: [...state.endLog, `${method}<${key}>:${said(outcome)}`] } })
const implementations = (c: Case) => {
  const a = (Actor.implement(A) as any)({
    state: EndLog,
    modes: {
      idle: Schema.Null,
      // A's root holds one invocation it serves; leaving this mode, its stopping turn ends that invocation
      hold: (Mode.make as any)({ argument: Hold,
        on: { stop: ({ argument, succeedFor, failFor }: any) => [argument.f ? failFor(argument.h, "q") : succeedFor(argument.h, 98)] } })
    },
    calls: { ...(c.r ? { rr: Call.one(build(c.r, { side: "A", streams: false })) } : {}) },
    methods: {
      go: build(c.a, { side: "A", streams: true }, A.methods.go),
      bg: build(c.a, { side: "A", streams: false }, A.methods.bg),
      poke: ({ argument: k, serving, calls, succeed, succeedFor, failFor, interrupt, emitFor, enter, request }: any) => {
        const all = [...Object.values(serving.go), ...Object.values(serving.bg)] as Array<{ id: string }>
        const first = all[0]
        // (7: A's root starts its request node, `r`; 2 interrupts it too)
        if (k === 7) return c.r ? [request.rr(...callArgs(c.r.target!, 1, 0, 0)), succeed(k)] : [succeed(k)]
        const acts = k === 0 ? all.map((h) => succeedFor(h, 99)) : k === 1 ? all.map((h) => failFor(h, "p")) : k === 2 ? [...all, ...(calls.rr ? [calls.rr] : [])].map((h) => interrupt(h))
          : k === 3 ? Object.values(serving.go).map((h) => emitFor(h, "P")) : k === 4 || k === 5 ? (first ? [enter("hold", { h: first, f: k === 5 })] : [])
          : [enter("idle", null)]
        return [...acts, succeed(k)]
      },
      peek: ({ serving, mode, succeed }: any) => [succeed(JSON.stringify({ go: Object.keys(serving.go).map((h) => `<${h}>`), bg: Object.keys(serving.bg).map((h) => `<${h}>`), rm: mode?.mode ?? null }))],
      log: ({ state, succeed }: any) => [succeed(JSON.stringify(state.endLog))]
    },
    on: { start: () => ({ state: { endLog: [] } }), ended: { go: logEnd("go"), bg: logEnd("bg") },
      ...(c.r ? { response: { rr: ({ state, response }: any) => ({ state: { endLog: [...state.endLog, `rr:${said(response)}`] } }) } } : {}) }
  })
  const b = (Actor.implement(B) as any)({
    state: EndLog,
    methods: {
      work: build(c.b, { side: "B", streams: true }, B.methods.work),
      peek: ({ serving, succeed }: any) => [succeed(JSON.stringify({ work: Object.keys(serving.work).map((h) => `<${h}>`) }))],
      log: ({ state, succeed }: any) => [succeed(JSON.stringify(state.endLog))]
    },
    on: { start: () => ({ state: { endLog: [] } }), ended: { work: logEnd("work") } }
  })
  return { a, b }
}

// ---------------------------------------------------------------- running a case on a provider

interface Peek { readonly go: Array<string>; readonly bg: Array<string>; readonly rm: string | null; readonly work: Array<string> }
/** A host's state as the checks read it: the tree, and its routes (handle → node path). */
interface HostView { readonly tree: any; readonly out: Record<string, ReadonlyArray<string>>; readonly inc: Record<string, ReadonlyArray<string>> }
interface View { readonly peek: Peek; readonly a?: HostView; readonly b?: HostView; readonly timers?: number }
interface CallRec { readonly i: number; readonly take?: number; readonly elements: Array<string>; exit?: string; byCaller: boolean; /** not ended once everything settled (c0) */ pending?: boolean; /** open when A's root ended, or could end, what it serves (a poke but `emitFor`) */ rooted?: boolean }
interface Trace { readonly calls: ReadonlyArray<CallRec>; readonly c0: View; readonly c1: View; readonly c2: View; readonly aLog: ReadonlyArray<string>; readonly bLog: ReadonlyArray<string>; readonly crashes: number; readonly troubles: ReadonlyArray<string>; readonly finalPokeFailed: boolean; /** each actor's inputs, in the order it took them, as `inputsOf` spells them */ inputs?: Readonly<Record<string, ReadonlyArray<string>>> }

interface Driver {
  readonly go: (i: number) => Ch.Channel<string, string, number>
  readonly trigger: (i: number) => Effect.Effect<void>
  readonly poke: (k: number) => Effect.Effect<number>
  readonly peekA: () => Effect.Effect<string>
  readonly peekB: () => Effect.Effect<string>
  readonly logA: () => Effect.Effect<string>
  readonly logB: () => Effect.Effect<string>
  readonly sleep: (ms: number) => Effect.Effect<void>
  readonly hosts?: () => { a?: HostView; b?: HostView; timers?: number }
  readonly crashes: () => number
}
const STOP = { stop: true } as const
/** A one-turn call's answer, or how it failed (as data: a check reports it). */
const safe = <X>(e: Effect.Effect<X, unknown>, otherwise: X): Effect.Effect<X> => Effect.map(Effect.exit(e), (x) => {
  if (Exit.isSuccess(x)) return x.value
  troubles.push(`a one-turn call ended ${String(x.cause).split("\n")[0]}`)
  return otherwise
})
let troubles: Array<string> = []
const settle = Effect.gen(function* () { for (let i = 0; i < 5; i++) yield* Effect.yieldNow })

const script = (c: Case, d: Driver): Effect.Effect<Trace> => Effect.gen(function* () {
  troubles = []
  const calls: Array<CallRec> = []
  const fibers = new Map<number, Fiber.Fiber<void>>()
  let n = 0
  const view = Effect.gen(function* () {
    const pa = JSON.parse(yield* safe(d.peekA(), `{"go":["<peek failed>"],"bg":[],"rm":null}`)) as Omit<Peek, "work">
    const pb = JSON.parse(yield* safe(d.peekB(), `{"work":["<peek failed>"]}`)) as { work: Array<string> }
    const hosts = d.hosts?.() ?? {}
    return { peek: { ...pa, work: pb.work }, ...hosts } as View
  })
  for (const step of c.script) {
    switch (step.s) {
      case "call": {
        const rec: CallRec = { i: ++n, ...(step.take !== undefined ? { take: step.take } : {}), elements: [], byCaller: false }
        calls.push(rec)
        const take = step.take
        fibers.set(rec.i, yield* Effect.forkChild(Effect.gen(function* () {
          const exit = yield* Effect.exit(Ch.runForEach(d.go(rec.i), (x: string) => {
            rec.elements.push(x)
            return take !== undefined && rec.elements.length >= take ? Effect.fail(STOP) : Effect.void
          }))
          rec.exit = Exit.isSuccess(exit) ? `r${exit.value}` : Exit.findErrorOption(exit)._tag === "Some"
            ? ((Exit.findErrorOption(exit) as { value: unknown }).value === STOP ? "stop" : `f${String((Exit.findErrorOption(exit) as { value: unknown }).value)}`) : "i"
        }) as Effect.Effect<void>))
        break
      }
      case "trigger": n++; yield* safe(d.trigger(n), undefined); break
      case "interrupt": {
        const open = calls.filter((x) => x.exit === undefined)
        if (open.length === 0) break
        const rec = open[step.c % open.length]!
        rec.byCaller = true
        yield* Fiber.interrupt(fibers.get(rec.i)!)
        if (rec.exit === undefined) rec.exit = "i"
        break
      }
      case "poke": { if (step.k !== 3 && step.k !== 7) for (const rec of calls) if (rec.exit === undefined) rec.rooted = true; yield* safe(d.poke(step.k), -1); break }
      case "wait": yield* d.sleep(step.ms); break
    }
    yield* settle
  }
  // everything settles (the longest chain of timers and waits is well within)
  yield* d.sleep(100); yield* settle
  const c0 = yield* view
  // the caller interrupts every call left
  for (const rec of calls) if (rec.exit === undefined) { rec.byCaller = true; rec.pending = true; yield* Fiber.interrupt(fibers.get(rec.i)!); if (rec.exit === undefined) rec.exit = "i" }
  yield* d.sleep(40); yield* settle
  const c1 = yield* view
  // A's root interrupts what it still serves (triggered invocations, waiting)
  const finalPoke = yield* safe(d.poke(2), -1)
  yield* d.sleep(40); yield* settle
  const c2 = yield* view
  const aLog = JSON.parse(yield* safe(d.logA(), `["<log failed>"]`)) as Array<string>
  const bLog = JSON.parse(yield* safe(d.logB(), `["<log failed>"]`)) as Array<string>
  return { calls, c0, c1, c2, aLog, bLog, crashes: d.crashes(), troubles: troubles.splice(0), finalPokeFailed: finalPoke !== 2 }
})

/** Console output (the providers' defect lines) kept, not printed, while a case runs. */
const quiet = <A, E>(body: (lines: Array<string>) => Effect.Effect<A, E>): Effect.Effect<A, E> => Effect.suspend(() => {
  const lines: Array<string> = []
  const saved = { log: console.log, error: console.error, warn: console.warn, info: console.info }
  const keep = (...xs: Array<unknown>) => { lines.push(xs.map((x) => typeof x === "string" ? x : show(x)).join(" ")) }
  console.log = keep; console.error = keep; console.warn = keep; console.info = keep
  return Effect.ensuring(body(lines), Effect.sync(() => { Object.assign(console, saved) }))
})

const hostViewOf = (snapshot: string | undefined): HostView | undefined => {
  if (snapshot === undefined) return undefined
  const s = JSON.parse(snapshot) as { node: unknown; outgoing: Record<string, { path: Array<string> }>; incoming: Record<string, { path: Array<string> }> }
  return { tree: s.node, out: Object.fromEntries(Object.entries(s.outgoing).map(([h, o]) => [h, o.path])), inc: Object.fromEntries(Object.entries(s.incoming).map(([h, i]) => [h, i.path])) }
}

/** memory, or SQLite (its store's snapshots read back as the host views). */
const onLayer = (c: Case, sqlite: boolean): Effect.Effect<Trace> => quiet((lines) => Effect.gen(function* () {
  const { a, b } = implementations(c)
  const dir = sqlite ? tempDir(join(tmpdir(), "shem-lifetimes-")) : undefined
  const saved = new Map<string, string>()
  const platform: Layer.Layer<any> = sqlite
    ? ShemProvider.persistent.pipe(Layer.provide(Layer.effect(ShemProvider.Store, Effect.map(Effect.service(ShemProvider.Store), (s) => ({
        ...s, save: (id: string, snap: string) => Effect.tap(s.save(id, snap), () => Effect.sync(() => { saved.set(id, snap) }))
      }))).pipe(Layer.provide(ShemProvider.sqliteStore(join(dir!, "shem.db"))))))
    : ShemProvider.memory
  const app = Layer.mergeAll((ShemProvider.host as any)(a).pipe(Layer.provide(functions)), (ShemProvider.host as any)(b).pipe(Layer.provide(functions))).pipe(Layer.provideMerge(platform))
  const scope = yield* Scope.make()
  const ctx = yield* Layer.buildWithScope(app as unknown as Layer.Layer<never>, scope)
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.orDie(Effect.provide(e, ctx)) as Effect.Effect<X>
  const ca = Actor.client(A)() as any
  const cb = Actor.client(B)() as any
  const keyOf = (prefix: string) => [...saved.keys()].find((k) => k.startsWith(prefix))
  const d: Driver = {
    go: (i) => Ch.provideContext(ca.go(i), ctx as never) as never,
    trigger: (i) => inCtx(ca.bg.trigger(i)),
    poke: (k) => inCtx(ca.poke(k)), peekA: () => inCtx(ca.peek()), peekB: () => inCtx(cb.peek()), logA: () => inCtx(ca.log()), logB: () => inCtx(cb.log()),
    sleep: (ms) => Effect.sleep(ms),
    ...(sqlite ? { hosts: () => ({ a: hostViewOf(saved.get(keyOf(`${A.name}/`) ?? "")), b: hostViewOf(saved.get(keyOf(`${B.name}/`) ?? "")) }) } : {}),
    crashes: () => lines.filter((l) => l.includes("a defect; its call ends interrupted")).length
  }
  const trace = yield* Effect.ensuring(script(c, d), Effect.andThen(Scope.close(scope, Exit.void), Effect.sync(() => { if (dir) rmSync(dir, { recursive: true, force: true }) })))
  return trace
}))

/** TestRuntime: its clock advanced by hand. */
const onTestRuntime = (c: Case): Effect.Effect<Trace> => quiet(() => Effect.gen(function* () {
  const { a, b } = implementations(c)
  const rt = new TestRuntime().register(a).register(b)
    .provide(F, ((x: number) => { if (code(x) === 3) throw new Error("planned defect"); return code(x) === 2 ? { ok: false, error: `f${x}` } : { ok: true, result: x } }) as never)
  const aid = Actor.idFor(A)(), bid = Actor.idFor(B)()
  const ca = Actor.methodClient(A)(rt.messageClient(A, aid)) as any
  const cb = Actor.methodClient(B)(rt.messageClient(B, bid)) as any
  const viewOf = (id: { actor: string; key: string }): HostView | undefined => {
    const key = `${id.actor}/${id.key}`
    if (!rt.ids().some((x) => `${x.actor}/${x.key}` === key)) return undefined
    const out: Record<string, ReadonlyArray<string>> = {}, inc: Record<string, ReadonlyArray<string>> = {}
    for (const [h, r] of rt.routes) {
      if (!r.open) continue
      if (r.caller.kind === "actor" && r.caller.id === key) out[h] = r.callerPath
      if (r.callee.kind === "actor" && r.callee.id === key) inc[h] = r.calleePath
    }
    return { tree: rt.state(id as never), out, inc }
  }
  const d: Driver = {
    go: (i) => ca.go(i), trigger: (i) => Effect.sync(() => { rt.invoke(aid, A.methods.bg, i); rt.run() }),
    poke: (k) => ca.poke(k), peekA: () => ca.peek(), peekB: () => cb.peek(), logA: () => ca.log(), logB: () => cb.log(),
    sleep: (ms) => Effect.sync(() => rt.advance(ms)),
    hosts: () => ({ a: viewOf(aid), b: viewOf(bid), timers: rt.timers.size }),
    crashes: () => rt.defects.filter((l) => l.includes("a defect; its call ends interrupted")).length
  }
  return yield* script(c, d)
}))

type ProviderName = "memory" | "SQLite" | "TestRuntime"
const memo = new Map<string, Promise<Trace>>()
/** Whether a run is going (runs are one at a time: each records the inputs its engines decide on). */
let running = false
/**
 * Each actor's inputs as one string each, every id in them (handles, keys, idempotency keys: each provider's own)
 * named by its order of first appearance in that actor's inputs, so two providers' runs of one schedule read the same.
 */
const inputsOf = (raw: Readonly<Record<string, ReadonlyArray<unknown>>>): Record<string, ReadonlyArray<string>> => Object.fromEntries(
  Object.entries(raw).map(([actor, xs]) => {
    const names = new Map<string, string>()
    const name = (v: unknown): unknown => typeof v === "string" && /[0-9a-f]{8}-[0-9a-f]{4}-/.test(v)
      ? (names.has(v) ? names.get(v) : (names.set(v, `#${names.size}`), names.get(v)))
      : Array.isArray(v) ? v.map(name) : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, name(x)])) : v
    return [actor, xs.map((x) => JSON.stringify(name(x)))]
  }))
const traceOf = (c: Case, p: ProviderName): Effect.Effect<Trace> => Effect.suspend(() => {
  const key = `${p}:${JSON.stringify(c)}`
  let t = memo.get(key)
  if (!t) {
    if (running) throw new Error("traceOf: two runs at once would mix their inputs")
    running = true
    const raw: Record<string, Array<unknown>> = {}
    // (copied as it comes: an input is the engine's to keep)
    decided.observer = (self, input) => { (raw[self?.actor ?? "?"] ??= []).push(JSON.parse(JSON.stringify(input))) }
    t = Effect.runPromise(p === "TestRuntime" ? onTestRuntime(c) : onLayer(c, p === "SQLite"))
      .then((x) => ({ ...x, inputs: inputsOf(raw) }))
      .finally(() => { decided.observer = undefined; running = false })
    memo.set(key, t)
    if (memo.size > 4000) memo.delete(memo.keys().next().value!)
  }
  if (process.env.SHEM_PROPERTY_DEBUG) t.then((x) => console.error(`# ${p}: ${showCase(c)}\n# ${show(x)}`))
  return Effect.promise(() => t!)
})
/** The providers a case runs on (TestRuntime only without S or W: its functions answer at once). */
const providersOf = (c: Case): ReadonlyArray<ProviderName> => usesAsync(c) ? ["memory", "SQLite"] : ["memory", "SQLite", "TestRuntime"]

// ---------------------------------------------------------------- the checks

const firstOf = (fs: ReadonlyArray<Failure | undefined>): Failure | undefined => fs.find((f) => f !== undefined && f.bucket === undefined) ?? fs.find((f) => f !== undefined)
const over = (ps: (c: Case) => ReadonlyArray<ProviderName>, check: (c: Case, t: Trace, p: ProviderName) => Failure | undefined) => (c: Case) =>
  Effect.map(Effect.forEach(ps(c), (p) => Effect.map(traceOf(c, p), (t) => check(c, t, p))), firstOf)
const hidOf = (r: CallRec): string | undefined => r.elements.find((e) => e.startsWith("H<"))?.slice(2, -1)
const unwrap = (h: string) => h.slice(1, -1)

/**
 * Known root causes: each its own TODO check, of the property that meets it. None is open: the seven pass 77 found
 * (a stopping turn's end of an enclosing invocation unheard, or of the removed node's own, a request opened into a
 * removed parent, an invocation answering before it started unheard, a crashing stopping turn undoing its remover,
 * TestRuntime answering functions a delivery early, and timers due together ending apart) were fixed; their
 * counterexamples stay in `named`. A new one gets a bucket here, its failures `bucketOf(name)`.
 */
const knownParity: ReadonlyArray<Known> = []
const knownAgree: ReadonlyArray<Known> = []
const known: ReadonlyArray<Known> = []
const bucketOf = (name: string | undefined): string | undefined => [...known, ...knownAgree, ...knownParity].some((k) => k.bucket === name) ? name : undefined

// (a) every caller hears exactly one end
const callsEnd = (_c: Case, t: Trace, p: ProviderName): Failure | undefined => {
  const live = new Set(t.c0.peek.go.map(unwrap))
  for (const r of t.calls) {
    const hid = hidOf(r)
    if (r.pending) {
      if (hid === undefined) return fail(`${p}: call ${r.i} never ended, and its invocation never started (no H element)`, bucketOf("pending-unstarted"))
      if (!live.has(hid)) return fail(`${p}: call ${r.i} never ended, but A no longer serves its invocation <${hid}> (the caller waits for ever)`, bucketOf("pending-gone"))
    } else if (hid !== undefined && live.has(hid)) return fail(`${p}: call ${r.i} ended (${r.exit}), but A still serves its invocation <${hid}>`, bucketOf("ended-but-served"))
  }
  return undefined
}

// (b) the caller and the parent's ended / done agree
const ROOT_ENDS = new Set(["i", "r99", "r98", "fp", "fq"])
/** B's program: a linked request node that ends B's invocation (not yet started) in a turn but its stopping one; a
 *  node that ends it in its stopping turn. */
const bEndsUnstarted = (c: Case): boolean => c.b.slots.some((s) => s.op === "linked" && s.children.some((ch) => isNode(ch) &&
  (["start", "done", "yielded"] as const).some((e) => ch.on[e].some((a) => a.a === "succeedFor" || a.a === "failFor"))))
const bStoppingEnds = (c: Case): boolean => nodesOf({ ...c, a: idle }).some((nd) => nd.kind !== "inv" && nd.on.stopping.some((a) => a.a === "succeedFor" || a.a === "failFor"))
const agree = (c: Case, t: Trace, p: ProviderName): Failure | undefined => {
  // A's root: what a client's call heard, and what `ended.go` heard of it
  for (const r of t.calls) {
    const hid = hidOf(r)
    if (hid === undefined) continue
    const recs = t.aLog.filter((x) => x.startsWith(`go<${hid}>:`)).map((x) => x.slice(`go<${hid}>:`.length))
    if (recs.length > 1) return fail(`${p}: ended heard call ${r.i}'s invocation ${recs.length} times: ${recs.join(", ")}`, bucketOf("ended-twice"))
    // (a call its caller interrupted, or stopped early: what it heard is its own; ended may hear the
    // invocation's stopping turn's own end, decision 259)
    if (r.byCaller || r.exit === "stop" || r.exit === undefined) continue
    const o = recs[0]
    // (a nested node's succeedFor/failFor of the invocation it belongs to answers 7000+v or "s<v>")
    const forCaller = /^(r700\d|fs\d)$/.test(r.exit)
    if (o !== undefined && o !== r.exit) return fail(`${p}: call ${r.i} heard ${r.exit}, A's ended heard ${o}`, bucketOf(forCaller ? "stopping-end-of-removed-root" : undefined))
    // (an invocation A's root ended (poke, its mode's stopping turn: 99, 98, "p", "q", or interrupted) reaches no
    // ended: the parent ended it; nor one a crash removed, running no handler, decision 167: interrupted)
    // (and one A's root removed whose own stopping turn ended it: its caller hears that end, decision 258, and
    // ended hears nothing, as a parent hears nothing of a child it removes itself: the model's lifetimes, rule 3, and
    // `structural`'s Interrupt in internal/engine.ts)
    if (o === undefined && !ROOT_ENDS.has(r.exit) && !r.rooted) return fail(`${p}: call ${r.i} heard ${r.exit}, A's ended heard nothing of it`, bucketOf(forCaller ? "stopping-end-of-enclosing" : undefined))
  }
  for (const x of t.bLog) {
    const k = x.slice(0, x.indexOf(">:") + 1)
    if (t.bLog.filter((y) => y.startsWith(k + ":")).length > 1) return fail(`${p}: B's ended heard ${k} twice`, bucketOf("ended-twice"))
  }
  // B: what A's nodes' `done` heard of a request to B (a B result: negative, or an error "b…"), and what B's ended heard
  for (const r of t.calls) {
    const lastC = new Map<string, string>()
    for (const e of r.elements) {
      let rest = e
      const ctx: Array<string> = []
      for (let m = /^Y:([^/]*)\/<([^>]*)>:/.exec(rest); m; m = /^Y:([^/]*)\/<([^>]*)>:/.exec(rest)) { ctx.push(`${m[1]}/${m[2]}`); rest = rest.slice(m[0].length) }
      if (rest.startsWith("C<") && ctx.length > 0) lastC.set(ctx.join(" "), rest.slice(2, -1))
      const d = /^D:([^/]*)\/<([^>]*)>:(.*)$/.exec(rest)
      if (!d) continue
      const out = d[3]!
      if (!out.startsWith("r-") && !out.startsWith("fb")) continue
      const at = [...ctx, `${d[1]}/${d[2]}`].join(" ")
      const key = d[2]!
      const handle = lastC.get(at) ?? (key !== "" && !/^m\d+$/.test(key) ? key : undefined)
      if (handle === undefined) continue
      const recs = t.bLog.filter((x) => x.startsWith(`work<${handle}>:`)).map((x) => x.slice(`work<${handle}>:`.length))
      if (recs.length === 0) return fail(`${p}: call ${r.i}: A's done heard ${out} from B's work <${handle}>, B's ended heard nothing of it`,
        bucketOf(/^(r-700\d|fbs\d)$/.test(out) ? (bEndsUnstarted(c) ? "unstarted-invocation-end" : bStoppingEnds(c) ? "stopping-end-of-enclosing" : undefined) : undefined))
      if (recs[0] !== out) return fail(`${p}: call ${r.i}: A's done heard ${out} from B's work <${handle}>, B's ended heard ${recs[0]}`, bucketOf("b-ended-differs"))
    }
  }
  return undefined
}

// (c) nothing stays open
const methodNode = (path: ReadonlyArray<string>, methods: ReadonlyArray<string>) => path.length === 2 && methods.includes(path[0]!)
const allNodes = (tree: any, path: Array<string> = []): Array<{ path: Array<string>; node: any }> => [
  { path, node: tree },
  ...Object.entries((tree?.children ?? {}) as Record<string, Record<string, unknown>>).flatMap(([slot, kids]) => Object.entries(kids).flatMap(([key, ch]) => allNodes(ch, [...path, slot, key])))
]
const nodeAt = (tree: any, path: ReadonlyArray<string>): any => { let n = tree; for (let i = 0; i < path.length && n; i += 2) n = n.children?.[path[i]!]?.[path[i + 1]!]; return n }
const routesHold = (who: string, h: HostView, methods: ReadonlyArray<string>, p: ProviderName): Failure | undefined => {
  for (const [handle, path] of Object.entries(h.out)) {
    const n = nodeAt(h.tree, path)
    if (!n) return fail(`${p}: ${who} has a request route ${handle} to /${path.join("/")}, where no node is`, bucketOf("route-without-node"))
    if (n.handle?.id !== handle) return fail(`${p}: ${who}'s request route ${handle} names /${path.join("/")}, which holds ${n.handle?.id ?? "no handle"}`, bucketOf("route-without-node"))
  }
  for (const [handle, path] of Object.entries(h.inc)) if (!nodeAt(h.tree, path)) return fail(`${p}: ${who} serves ${handle} at /${path.join("/")}, where no node is`, bucketOf("route-without-node"))
  for (const { path, node } of allNodes(h.tree)) {
    if (path.length === 0 || !node.handle) continue
    if (methodNode(path, methods)) { if (!(node.handle.id in h.inc)) return fail(`${p}: ${who}'s invocation /${path.join("/")} has no caller's route`, bucketOf("node-without-route")) }
    else if (!(node.handle.id in h.out)) return fail(`${p}: ${who}'s request node /${path.join("/")} has no route (it can never hear its end)`, bucketOf("node-without-route"))
  }
  return undefined
}
/** Whether a node but an invocation ends the invocation it belongs to in its stopping turn (decision 259's deferred removal). */
const stoppingEndsEnclosing = (c: Case): boolean => nodesOf(c).some((nd) => nd.kind !== "inv" && nd.on.stopping.some((a) => a.a === "succeedFor" || a.a === "failFor"))
const nothingOpen = (c: Case, t: Trace, p: ProviderName): Failure | undefined => {
  const f = nothingOpenIn(t, p)
  // (a request whose opening replaced a node whose stopping turn removed the request's own parent: known, see `known`)
  return f && f.bucket === undefined && stoppingEndsEnclosing(c) ? { ...f, bucket: "opened-into-removed-parent" } : f
}
const nothingOpenIn = (t: Trace, p: ProviderName): Failure | undefined => {
  if (t.c1.peek.go.length > 0) return fail(`${p}: after every call was interrupted, A still serves go ${t.c1.peek.go.join(", ")}`, bucketOf("go-stays"))
  for (const v of [t.c1, t.c2]) {
    const which = v === t.c1 ? "after the caller's interruptions" : "after A's root interrupted the rest"
    if (v.a) { const f = routesHold("A", v.a, ["go", "bg"], p); if (f) return { ...f, reason: `${which}: ${f.reason}` } }
    if (v.b) { const f = routesHold("B", v.b, ["work"], p); if (f) return { ...f, reason: `${which}: ${f.reason}` } }
    if (v.a && v.b) for (const h of Object.keys(v.b.inc)) if (!(h in v.a.out)) return fail(`${p}: ${which}: B serves ${h} (/${v.b.inc[h]!.join("/")}), whose caller in A is gone`, bucketOf("orphan-callee"))
  }
  // (pass 118: and the other way, once everything settled: A still waits on a request to B that B no longer serves
  // and whose end B's ended heard (so before that view: everything had settled), an end A lost; a caller that drops
  // a late end has removed its node, and its route with it. Where two timers due at once end one by one on
  // TestRuntime and together on memory, the two take their inputs in different orders and parity (d) does not compare
  // them, so only this sees an end lost there)
  for (const v of [t.c0, t.c1]) if (v.a && v.b) for (const h of Object.keys(v.a.out)) {
    const ended = h in v.b.inc ? undefined : t.bLog.find((x) => x.startsWith(`work<${h}>:`))
    if (ended !== undefined) return fail(`${p}: ${v === t.c0 ? "once everything settled" : "after the caller's interruptions"}: A still waits on ${h} (/${v.a.out[h]!.join("/")}), whose invocation B's ended heard end (${ended})`, bucketOf("lost-end"))
  }
  const v = t.c2
  // (A's root's last poke crashed in a stopping turn it ran: known, see `known`)
  const bucket = (name: string) => bucketOf(t.finalPokeFailed ? "stopping-crash-undoes-remover" : name)
  if (v.peek.go.length + v.peek.bg.length > 0) return fail(`${p}: after A's root interrupted everything, A still serves ${[...v.peek.go, ...v.peek.bg].join(", ")}`, bucket("served-stays"))
  if (v.peek.work.length > 0) return fail(`${p}: after A's root interrupted everything, B still serves ${v.peek.work.join(", ")}`, bucket("b-stays"))
  for (const [who, h] of [["A", v.a], ["B", v.b]] as const) {
    if (!h) continue
    const left = allNodes(h.tree).filter(({ path }) => path.length > 0 && path[0] !== "~modes")
    if (left.length > 0) return fail(`${p}: after A's root interrupted everything, ${who} still holds ${left.map(({ path }) => "/" + path.join("/")).join(", ")}`, bucket("node-stays"))
    if (Object.keys(h.out).length + Object.keys(h.inc).length > 0) return fail(`${p}: after A's root interrupted everything, ${who} still has routes ${show({ out: h.out, inc: h.inc })}`, bucket("route-stays"))
  }
  if (v.timers) return fail(`${p}: after A's root interrupted everything, ${v.timers} timers are still pending`, bucket("timer-stays"))
  return undefined
}

// (d) the providers agree
/** A trace with every handle named by its order of first appearance (handles are each provider's own). */
const normal = (t: Trace, withHosts: boolean): unknown => {
  const names = new Map<string, string>()
  const name = (s: string) => s.replace(/<([^>]*)>/g, (_, h: string) => { if (h === "" || /^m\d+$/.test(h)) return `<${h}>`; if (!names.has(h)) names.set(h, `h${names.size}`); return `<${names.get(h)}>` })
  const shape = (h: HostView | undefined) => h && {
    nodes: allNodes(h.tree).map(({ path }) => path.map((x, i) => i % 2 === 1 && x !== "" && !/^m\d+$/.test(x) ? "*" : x).join("/")).sort(),
    out: Object.keys(h.out).length, inc: Object.keys(h.inc).length
  }
  const view = (v: View) => ({ peek: JSON.parse(name(JSON.stringify(v.peek))), ...(withHosts ? { a: shape(v.a), b: shape(v.b) } : {}) })
  return {
    calls: t.calls.map((r) => ({ i: r.i, elements: r.elements.map(name), exit: r.exit !== undefined ? name(r.exit) : undefined })),
    c0: view(t.c0), c1: view(t.c1), c2: view(t.c2), aLog: t.aLog.map(name), bLog: t.bLog.map(name), crashes: t.crashes
  }
}
const firstDifference = (a: unknown, b: unknown, at = ""): string | undefined => {
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = firstDifference(a[i], b[i], `${at}[${i}]`); if (d) return d }
    return undefined
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const d = firstDifference((a as any)[k], (b as any)[k], `${at}.${k}`); if (d) return d }
    return undefined
  }
  return JSON.stringify(a) === JSON.stringify(b) ? undefined : `${at}: ${show(a)} against ${show(b)}`
}
/** The first actor whose inputs two runs took in different orders, or none: the runs ran one schedule. */
const otherSchedule = (x: Trace, y: Trace): string | undefined => {
  for (const actor of new Set([...Object.keys(x.inputs ?? {}), ...Object.keys(y.inputs ?? {})])) {
    const a = x.inputs?.[actor] ?? [], b = y.inputs?.[actor] ?? []
    if (a.length !== b.length || a.some((v, i) => v !== b[i])) return actor
  }
  return undefined
}
/** How many cases each pair of providers was compared in, and how many ran another schedule on one of them. */
const compared = { "memory/SQLite": { same: 0, other: 0 }, "TestRuntime/memory": { same: 0, other: 0 }, "TestRuntime/SQLite": { same: 0, other: 0 } }
const parity = (c: Case) => Effect.gen(function* () {
  const mem = yield* traceOf(c, "memory")
  const sql = yield* traceOf(c, "SQLite")
  const trt = usesAsync(c) ? undefined : yield* traceOf(c, "TestRuntime")
  // (two providers whose actors took their inputs in one order ran one schedule: every handler is a function of its
  // state and input, so there they must give one trace; where one took them in another order, a race between
  // messages with no order between them, decision 293, went another way there: another schedule, counted, not
  // compared. No margin of time and no second run: the order each took is read, not hoped for.)
  const pair = (x: Trace, y: Trace, which: keyof typeof compared, hosts: boolean): string | undefined => {
    if (otherSchedule(x, y) !== undefined) { compared[which].other++; return undefined }
    compared[which].same++
    return firstDifference(normal(x, hosts), normal(y, hosts))
  }
  const d1 = pair(mem, sql, "memory/SQLite", false)
  if (d1) return fail(`memory and SQLite took every input in one order, yet differ at ${d1}`)
  if (trt === undefined) return undefined
  // (what callers heard, where the program calls a function: known, see `knownParity`)
  const hop = (d: string) => d.startsWith(".calls") && nodesOf(c).some((nd) => nd.target === "F" || nd.slots.some((s) => s.children.some((ch) => targetOf(ch) === "F"))) ? "testruntime-function-hop" : undefined
  const d2 = pair(trt, mem, "TestRuntime/memory", false)
  if (d2) return fail(`TestRuntime and memory took every input in one order, yet differ at ${d2}`, bucketOf(hop(d2)))
  const d3 = pair(trt, sql, "TestRuntime/SQLite", true)
  if (d3) return fail(`TestRuntime and SQLite took every input in one order, yet differ (tree and routes) at ${d3}`)
  return undefined
})

// ---------------------------------------------------------------- the suite

/** `SHEM_LIFETIMES_CASE`: one case (its JSON), run and checked on its own, its traces printed (to reproduce a report). */
const one = process.env.SHEM_LIFETIMES_CASE
const RUNS = runs(40)
const options = { runs: RUNS, maxShrinks: 0, display: showCase, shrink: shrinkCase, limit: "600 seconds" }
if (one !== undefined) Effect.runPromise(Effect.gen(function* () {
  const c = JSON.parse(one) as Case
  console.log(showCase(c))
  for (const p of providersOf(c)) console.log(`# ${p}: ${show(yield* traceOf(c, p))}`)
  for (const [name, f] of [["a", over(providersOf, callsEnd)], ["b", over(providersOf, agree)], ["c", over(providersOf, nothingOpen)], ["d", parity]] as const)
    console.log(`(${name}): ${show(yield* (f as (c: Case) => Effect.Effect<Failure | undefined>)(c))}`)
})).then(() => process.exit(0))
else finish(Effect.gen(function* () {
  yield* property("(a) every caller hears exactly one end: a call left waiting still has its invocation, an ended call has none", cases, over(providersOf, callsEnd), options)
  yield* property("(b) what a caller hears and what the parent's ended or done hears of the invocation agree", cases, over(providersOf, agree), { ...options, known: knownAgree })
  yield* property("(c) once everything settles and is interrupted, no invocation, request, route or node stays open", cases, over(providersOf, nothingOpen), { ...options, known })
  yield* property("(d) memory, SQLite and TestRuntime give the same trace and final state", cases, parity, { ...options, known: knownParity })
  console.log(`# (d) compared where both took every input in one order: ${Object.entries(compared).map(([k, v]) => `${k} in ${v.same} of ${v.same + v.other} cases`).join(", ")} (the rest ran another schedule, a race between unordered messages gone another way)`)
}))
