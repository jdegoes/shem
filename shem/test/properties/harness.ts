/**
 * Property suite: the harnesses' steering and compaction bookkeeping (decisions 184, 185, 186, 271), over the loop
 * harness and `ClaudeAgent.harness` (a scripted SDK) on memory. A generated program interleaves prompts, model steps (another step, the end, a failure),
 * steering, compactions (ending or failing) and interrupts; the model is scripted and gated, so each step answers only
 * when the program says so. The outcome is checked against a reference reading of the rules:
 *
 * - steering no step took survives its prompt's end and reaches the next prompt (184): steering no step ever saw is
 *   lost only to an interrupt after it, or to a failed prompt that could have read it (one open when it was given, or
 *   one that started with no other prompt open, after it was given);
 * - steering a prompt took is not given again (186): a prompt never sees steering a prompt that ended before it
 *   started saw;
 * - a compaction's summary replaces what it summarized, and what prompts added while it ran stays after it (185):
 *   no exchange is both summarized and kept after the summary, none is kept twice, and none that ended is lost.
 */
import { Arbitrary, Effect, Exit, Fiber, Layer } from "effect"
import * as Ch from "effect/Channel"
import { Actor, ClaudeAgent, Harness, Model, ShemProvider } from "../../src/shem/index.js"
import type { Failure } from "./common.js"
import { fail, finish, int, property, runs } from "./common.js"

// ---------------------------------------------------------------- programs

type Op =
  | { readonly o: "prompt" }
  | { readonly o: "step"; readonly i: number; readonly how: "more" | "end" | "fail" }
  | { readonly o: "steer" }
  | { readonly o: "compact" }
  | { readonly o: "summary"; readonly i: number; readonly ok: boolean }
  | { readonly o: "interrupt" }
const op: Arbitrary.Arbitrary<Op> = Arbitrary.map(Arbitrary.all([int(0, 9), int(0, 3), int(0, 2)]), ([k, i, h]): Op =>
  k <= 1 ? { o: "prompt" } : k <= 4 ? { o: "step", i, how: (["more", "end", "fail"] as const)[h]! } : k <= 6 ? { o: "steer" } :
  k === 7 ? { o: "compact" } : k === 8 ? { o: "summary", i, ok: h !== 2 } : { o: "interrupt" })
const programs = (interrupts: boolean, failures: boolean) => Arbitrary.map(Arbitrary.array(op, { minLength: 4, maxLength: 16 }),
  (ops) => ops.filter((x) => (interrupts || x.o !== "interrupt") && (failures || !((x.o === "step" && x.how === "fail") || (x.o === "summary" && !x.ok)))))
const showOps = (ops: ReadonlyArray<Op>) => ops.map((x) => x.o === "step" ? `step(${x.i},${x.how})` : x.o === "summary" ? `summary(${x.i},${x.ok ? "ok" : "fail"})` : x.o).join(" ")
const shrinkOps = (ops: ReadonlyArray<Op>): ReadonlyArray<ReadonlyArray<Op>> => ops.map((_, i) => [...ops.slice(0, i), ...ops.slice(i + 1)])

// ---------------------------------------------------------------- running one

type How = "more" | "end" | "fail" | "ok" | "interrupt"
interface Pending { readonly who: string; readonly release: (how: How) => void }
type Kind = "loop" | "claude"
/** The prompt a user entry is (the ClaudeAgent harness records the text its session was given, steering joined). */
const promptOf = (text: string): string | undefined => /^P\d+/.exec(text)?.[0]

const runProgram = (kind: Kind, ops: ReadonlyArray<Op>) => Effect.gen(function* () {
  const pending: Array<Pending> = []
  const seen = new Map<string, Set<string>>()             // prompt → steering its own steps saw
  const covered = new Map<string, Set<string>>()          // summary → prompt texts it summarized (through summaries too)
  const coverOf = (messages: ReadonlyArray<Model.Entry>): Set<string> => {
    const out = new Set<string>()
    for (const m of messages) {
      const p = m.role === "user" ? promptOf(m.text) : undefined
      if (p) out.add(p)
      if (m.role === "summary") for (const t of covered.get(m.text) ?? []) out.add(t)
    }
    return out
  }
  const saw = (who: string, texts: ReadonlyArray<string>) => {
    const mine = seen.get(who) ?? new Set<string>()
    for (const t of texts) if (t.startsWith("[steering] ")) mine.add(t.slice("[steering] ".length))
    seen.set(who, mine)
  }
  const wait = (who: string) => new Promise<How>((resolve) => {
    const entry: Pending = { who, release: (how) => { const i = pending.indexOf(entry); if (i >= 0) pending.splice(i, 1); resolve(how) } }
    pending.push(entry)
  })
  let compactions = 0
  const model = Model.scripted((a) => Effect.gen(function* () {
    let who: string
    if (a.system.startsWith("Summarize")) {
      who = `S${++compactions}`
      covered.set(who, coverOf(a.messages))
    } else {
      let at = a.messages.length - 1
      while (at >= 0 && !(a.messages[at]!.role === "user" && /^P\d+$/.test((a.messages[at] as { text: string }).text))) at--
      who = (a.messages[at] as { text: string }).text
      saw(who, a.messages.slice(at + 1).flatMap((m) => m.role === "user" ? [m.text] : []))
    }
    let release: Pending | undefined
    const how = yield* Effect.callback<How>((resume) => {
      void wait(who).then((h) => resume(Effect.succeed(h)))
      release = pending.at(-1)
      return Effect.sync(() => release?.release("interrupt"))
    })
    if (how === "fail") return yield* Effect.fail("model failed" as const)
    if (who.startsWith("S")) return { text: who }
    return how === "more" ? { text: "", calls: [{ id: "c", name: "nope", params: {} }] } : { text: who }
  }))
  // the Claude Agent SDK, scripted: each run waits for its gate; "more" is an event (steering reaches the run at an event)
  let sessions = 0
  const query: ClaudeAgent.QueryFunction = ({ prompt }) => {
    const input = prompt[Symbol.asyncIterator]()
    let who: string | undefined
    let stopped = false
    async function* run(): AsyncGenerator<ClaudeAgent.SdkMessage> {
      const session = `s-${++sessions}`
      const first = await input.next()
      if (first.done) return
      const text = first.value.message.content
      const uuids: Array<string> = [first.value.uuid]
      if (text === "/compact") who = `S${++compactions}`
      else { who = text.split("\n\n")[0]!; saw(who, text.split("\n\n").slice(1)) }
      void (async () => { for (;;) { const m = await input.next(); if (m.done) return; uuids.push(m.value.uuid); saw(who!, [m.value.message.content]) } })()
      for (;;) {
        if (stopped) return
        const how = await wait(who)
        if (how === "interrupt") return
        if (how === "fail") { yield { type: "result", subtype: "error_during_execution", session_id: session, user_message_uuids: [...uuids] }; return }
        if (how === "more") { yield { type: "assistant", session_id: session, message: { content: [{ type: "text", text: "." }] } }; continue }
        yield { type: "result", subtype: "success", session_id: session, num_turns: 1, user_message_uuids: [...uuids], result: who }
      }
    }
    return Object.assign(run(), { interrupt: async () => { stopped = true; for (const q of pending.filter((q) => q.who === who)) q.release("interrupt") } })
  }
  const hosted = kind === "loop"
    ? ShemProvider.host(Harness.loop()).pipe(Layer.provide(model), Layer.provideMerge(ShemProvider.memory))
    : ShemProvider.host(ClaudeAgent.harness()).pipe(Layer.provide(ClaudeAgent.run),
      Layer.provide(Layer.merge(ClaudeAgent.layer(query), ClaudeAgent.memorySessions)), Layer.provideMerge(ShemProvider.memory))

  return yield* Effect.gen(function* () {
    const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
    const until = (cond: () => boolean) => Effect.gen(function* () {
      for (let i = 0; i < 2000 && !cond(); i++) yield* Effect.sleep("1 millis")
      if (!cond()) return yield* Effect.die("the harness did not settle")
    })
    type Open = { readonly name: string; readonly fiber: Fiber.Fiber<unknown, unknown>; readonly readable: Set<string> }
    const prompts: Array<Open> = []
    const compacts: Array<{ readonly fiber: Fiber.Fiber<unknown, unknown> }> = []
    const ended: Array<{ name: string; ok: boolean; at: number }> = []
    const failedReadable: Array<Set<string>> = []
    const steering: Array<{ text: string; at: number }> = []
    const interruptsAt: Array<number> = []
    let clock = 0, n = 0, s = 0
    const startedAt = new Map<string, number>()
    const settledPrompt = (name: string, fiber: Fiber.Fiber<unknown, unknown>) =>
      until(() => fiber.pollUnsafe() !== undefined || pending.some((p) => p.who === name))
    const reap = () => {
      for (const p of [...prompts]) {
        const exit = p.fiber.pollUnsafe()
        if (exit === undefined) continue
        prompts.splice(prompts.indexOf(p), 1)
        const ok = Exit.isSuccess(exit as Exit.Exit<unknown, unknown>)
        ended.push({ name: p.name, ok, at: ++clock })
        if (!ok) failedReadable.push(p.readable)
      }
    }
    const startPrompt = (name: string) => Effect.gen(function* () {
      // (what it could read: steering no ended prompt saw, when it starts alone)
      const readable = new Set<string>()
      if (prompts.length === 0) for (const st of steering) readable.add(st.text)
      startedAt.set(name, ++clock)
      const fiber = yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: name })))
      prompts.push({ name, fiber, readable })
      yield* settledPrompt(name, fiber)
      return fiber
    })
    for (const x of ops) {
      reap()
      if (x.o === "prompt") yield* startPrompt(`P${++n}`)
      else if (x.o === "step") {
        const open = prompts.filter((p) => pending.some((q) => q.who === p.name))
        if (open.length === 0) continue
        const p = open[x.i % open.length]!
        pending.find((q) => q.who === p.name)!.release(x.how)
        yield* Effect.sleep("2 millis")
        yield* settledPrompt(p.name, p.fiber)
        if (x.how !== "more") yield* until(() => p.fiber.pollUnsafe() !== undefined)
      } else if (x.o === "steer") {
        const text = `s${++s}`
        steering.push({ text, at: ++clock })
        for (const p of prompts) p.readable.add(text)
        yield* h.steer({ text })
      } else if (x.o === "compact") {
        const before = compactions
        compacts.push({ fiber: yield* Effect.forkChild(h.compact()) })
        yield* until(() => compactions > before)
        // (the SDK's compaction is told nothing: it summarizes the conversation as it stands)
        if (kind === "claude") covered.set(`S${compactions}`, coverOf(yield* h.history()))
      } else if (x.o === "summary") {
        const open = pending.filter((q) => q.who.startsWith("S"))
        if (open.length === 0) continue
        const q = open[x.i % open.length]!
        q.release(x.ok ? "ok" : "fail")
        yield* until(() => !pending.includes(q))
        yield* Effect.sleep("2 millis")
      } else {
        interruptsAt.push(++clock)
        yield* h.interrupt()
        yield* until(() => prompts.every((p) => p.fiber.pollUnsafe() !== undefined))
      }
    }
    // the end: every open prompt ends, every compaction answers, and one more prompt runs
    reap()
    for (const p of [...prompts]) {
      while (p.fiber.pollUnsafe() === undefined) {
        const q = pending.find((q) => q.who === p.name)
        if (q) q.release("end")
        yield* Effect.sleep("1 millis")
      }
    }
    for (const q of pending.filter((q) => q.who.startsWith("S"))) q.release("ok")
    for (const c of compacts) yield* Effect.exit(Fiber.join(c.fiber))
    reap()
    const last = yield* startPrompt("P0")
    yield* until(() => pending.some((q) => q.who === "P0"))
    pending.find((q) => q.who === "P0")!.release("end")
    yield* Fiber.join(last)
    reap()
    const history = yield* h.history()
    return { seen, covered, ended, failedReadable, steering, interruptsAt, startedAt, history }
  }).pipe(Effect.provide(hosted as never))
})

// ---------------------------------------------------------------- the reference

type Result = Effect.Success<ReturnType<typeof runProgram>>

const check = (kind: Kind) => (ops: ReadonlyArray<Op>): Effect.Effect<Failure | undefined> => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(runProgram(kind, ops) as unknown as Effect.Effect<Result>, "20 seconds"))
  if (Exit.isFailure(exit)) return fail(`the program did not run: ${String(exit.cause).slice(0, 400)}`)
  const r = exit.value
  // steering no step saw: lost only to an interrupt after it, or to a failed prompt that could read it
  const all = new Set([...r.seen.values()].flatMap((x) => [...x]))
  for (const st of r.steering) {
    if (all.has(st.text)) continue
    if (r.interruptsAt.some((a) => a > st.at)) continue
    if (r.failedReadable.some((x) => x.has(st.text))) continue
    return fail(`no turn saw the steering ${st.text}: ${JSON.stringify(Object.fromEntries([...r.seen].map(([k, v]) => [k, [...v]])))}`)
  }
  // steering a prompt took is not given again to one that started after it ended
  for (const e of r.ended) {
    if (!e.ok) continue
    for (const [name, mine] of r.seen) {
      if ((r.startedAt.get(name) ?? 0) <= e.at) continue
      const twice = [...(r.seen.get(e.name) ?? [])].filter((t) => mine.has(t))
      if (twice.length > 0) return fail(`${name} saw ${twice.join(",")}, which ${e.name} took before ${name} started`)
    }
  }
  // compactions: nothing both summarized and kept, nothing kept twice, nothing that ended lost
  const plain = r.history.flatMap((m) => m.role === "user" && promptOf(m.text) ? [promptOf(m.text)!] : [])
  const covered = new Set(r.history.flatMap((m) => m.role === "summary" ? [...(r.covered.get(m.text) ?? [])] : []))
  const both = plain.filter((t) => covered.has(t))
  if (both.length > 0) return fail(`${both.join(",")} summarized and kept after the summary: ${JSON.stringify(r.history)}`)
  const twice = plain.filter((t, i) => plain.indexOf(t) !== i)
  if (twice.length > 0) return fail(`${twice.join(",")} kept twice: ${JSON.stringify(r.history)}`)
  for (const e of r.ended) if (e.ok && !plain.includes(e.name) && !covered.has(e.name)) return fail(`${e.name} ended and is not in the conversation: ${JSON.stringify(r.history)}`)
  return undefined
})

finish(Effect.gen(function* () {
  for (const kind of ["loop", "claude"] as const) {
    yield* property(`${kind} harness bookkeeping: prompts, steering, compactions (no interrupts, no failures)`, programs(false, false), check(kind),
      { runs: runs(30), display: showOps, shrink: shrinkOps, limit: "900 seconds", size: 50 })
    yield* property(`${kind} harness bookkeeping: with failures`, programs(false, true), check(kind),
      { runs: runs(30), display: showOps, shrink: shrinkOps, limit: "900 seconds", size: 50 })
    yield* property(`${kind} harness bookkeeping: with interrupts and failures`, programs(true, true), check(kind),
      { runs: runs(30), display: showOps, shrink: shrinkOps, limit: "900 seconds", size: 50 })
  }
}))
