/**
 * Adversarial regressions, pass 88: each check is a bug an adversarial read
 * found (each failed before its fix). Both are in the native harness's root
 * bookkeeping (`Harness.ts`), which `ClaudeAgent.harness` copies (ADV88-3). Prints
 * `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, ClaudeAgent, Harness, Model, ShemProvider } from "../src/shem/index.js"
// (the bookkeeping helpers moved from `Harness` to internal/bookkeeping.ts in pass 89)
import * as Bookkeeping from "../src/shem/internal/bookkeeping.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "20 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV88-1
// Decision 184: "steering that no turn took survives the end of its prompt and joins the next prompt's first turn".
// Decision 186: a prompt that starts while others run starts after the steering given so far (theirs). Together
// they lose steering: P1 is in its last model turn when `s1` arrives, so no turn of P1 takes it; P2 starts while P1
// runs, so it starts past `s1` (Harness.ts `steeringStart`: `open > 1 ? steers.length`), and its reply's `steered`
// is its `seen`, which began at `steers.length`: P2 reports `s1` as read though no turn of it took it. When P2 ends
// last, `served.prompt` drops the steering up to `max(taken, steered)`, `s1` included, so no model turn ever sees
// it: not P1's, not P2's, not P3's (without P2, P3's first turn gets it).
const turns1: Array<{ readonly prompt: string | undefined; readonly steering: ReadonlyArray<string> }> = []
const model1 = Model.scripted((a) => {
  const last = a.messages.filter((m) => m.role === "user" && !m.text.startsWith("[steering]")).at(-1)
  const prompt = last && last.role === "user" ? last.text : undefined
  turns1.push({ prompt, steering: a.messages.flatMap((m) => m.role === "user" && m.text.startsWith("[steering]") ? [m.text] : []) })
  return Effect.as(Effect.sleep(prompt === "P1" ? "100 millis" : prompt === "P2" ? "300 millis" : "1 millis"), { text: prompt ?? "" })
})
const adv1 = check("ADV88-1 steering no turn took is not lost when a prompt that started after it ends last", Effect.gen(function* () {
  const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
  const p1 = yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "P1" })))
  yield* Effect.sleep("30 millis")
  yield* h.steer({ text: "s1" })                                              // during P1's one (last) turn
  yield* Effect.sleep("10 millis")
  const p2 = yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "P2" })))  // starts while P1 runs: past s1
  yield* Fiber.join(p1)
  yield* Fiber.join(p2)                                                       // P2 ends last
  yield* Ch.runDrain(h.prompt({ text: "P3" }))
  const given = turns1.filter((t) => t.steering.includes("[steering] s1")).length
  assert.ok(given >= 1, `no model turn saw the steering s1: ${JSON.stringify(turns1)}`)
}).pipe(Effect.provide(ShemProvider.host(Harness.native()).pipe(Layer.provide(model1), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV88-2
// `compact` replaces the history it summarized; what prompts add while it runs stays after the summary (decision
// 185). The root keeps one `sinceCompact` for every compaction running: an exchange added while compaction C1 runs,
// before C2 starts, is in the history C2 summarizes and also in `sinceCompact`; C1 ends first and keeps
// `sinceCompact` for C2 (others > 0), and C2 then writes `[its summary, ...sinceCompact]`: the exchange is both
// summarized and kept after the summary, twice in the conversation.
const summaries2: Array<string> = []
const model2 = Model.scripted((a) => {
  if (!a.system.startsWith("Summarize")) return { text: "answered" }
  const n = summaries2.length + 1
  summaries2.push(a.messages.map((m) => ("text" in m ? m.text : "")).join("|"))
  return Effect.as(Effect.sleep(n === 1 ? "100 millis" : "300 millis"), { text: `S${n}` })
})
const adv2 = check("ADV88-2 an exchange a later compaction summarized is not also kept after its summary", Effect.gen(function* () {
  const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
  yield* Ch.runDrain(h.prompt({ text: "before" }))
  const c1 = yield* Effect.forkChild(h.compact())       // summarizes "before"; ends first
  yield* Effect.sleep("20 millis")
  yield* Ch.runDrain(h.prompt({ text: "A" }))          // added while C1 runs
  const c2 = yield* Effect.forkChild(h.compact())       // summarizes "before" and "A"; ends last
  yield* Fiber.join(c1)
  yield* Fiber.join(c2)
  const history = yield* h.history()
  const summarizedA = summaries2[1]?.split("|").includes("A") ?? false
  const keptA = history.some((e) => e.role === "user" && e.text === "A")
  assert.ok(!(summarizedA && keptA), `"A" is in the last summary's input (${JSON.stringify(summaries2)}) and kept after it: ${JSON.stringify(history)}`)
}).pipe(Effect.provide(ShemProvider.host(Harness.native()).pipe(Layer.provide(model2), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV88-3
// ADV88-1 in `ClaudeAgent.harness`, which copies the bookkeeping (ClaudeAgent.ts `steeringStart`, `served.prompt`):
// P1's run yields no event after `s1` arrives (steering reaches a run only at its next event), so its reply's
// `steered` leaves `s1` untaken; P2 starts past it (`started: steers.length`), and its `steered` counts it; P2 ends
// last and `s1` is dropped: P3's prompt text does not carry it (without P2 it does: "P3\n\n[steering] s1").
const prompts3: Array<string> = []
let sessions3 = 0
const query3: ClaudeAgent.QueryFunction = ({ prompt, options = {} }) => {
  const session = (options.resume as string | undefined) ?? `s-${++sessions3}`
  const input = prompt[Symbol.asyncIterator]()
  async function* run(): AsyncGenerator<ClaudeAgent.SdkMessage> {
    const next = await input.next()
    if (next.done) return
    const text = next.value.message.content
    prompts3.push(text)
    await new Promise((resolve) => setTimeout(resolve, text.startsWith("P1") ? 100 : text.startsWith("P2") ? 300 : 1))
    yield { type: "result", subtype: "success", session_id: session, num_turns: 1, user_message_uuids: [next.value.uuid], result: text }
  }
  return Object.assign(run(), { interrupt: async () => undefined })
}
const adv3 = check("ADV88-3 ClaudeAgent: steering no run took is not lost when a prompt that started after it ends last", Effect.gen(function* () {
  const h = yield* Actor.create(Harness.Harness)({ instructions: "x", workspace: null })
  const p1 = yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "P1" })))
  yield* Effect.sleep("30 millis")
  yield* h.steer({ text: "s1" })
  yield* Effect.sleep("10 millis")
  const p2 = yield* Effect.forkChild(Ch.runDrain(h.prompt({ text: "P2" })))
  yield* Fiber.join(p1)
  yield* Fiber.join(p2)
  yield* Ch.runDrain(h.prompt({ text: "P3" }))
  assert.ok(prompts3.some((t) => t.includes("[steering] s1")), `no run was given the steering s1: ${JSON.stringify(prompts3)}`)
}).pipe(Effect.provide(ShemProvider.host(ClaudeAgent.harness()).pipe(Layer.provide(ClaudeAgent.run),
  Layer.provide(Layer.merge(ClaudeAgent.layer(query3), ClaudeAgent.memorySessions)), Layer.provideMerge(ShemProvider.memory)))))

// ---------------------------------------------------------------- ADV88-4
// The fixes change the root's bookkeeping (`took`, per-compaction `sinceCompacts`, a reply's `from`): a harness state
// stored before them (`taken`, one `sinceCompact`) still decodes, and is read as it meant: every steering index below
// `taken` was taken, and the one list belongs to each compaction open then.
const adv4 = check("ADV88-4 a harness root state stored before pass 88 decodes and keeps its meaning", Effect.sync(() => {
  const Old = Schema.Struct({ instructions: Schema.String, ...Bookkeeping.bookkeepingFields })
  const stored = { instructions: "x", history: [{ role: "user", text: "h" }], steers: ["a", "b", "c"], taken: 2, sinceCompact: [{ role: "user", text: "kept" }] }
  const state = Schema.decodeUnknownSync(Old)(stored)
  const reply = (steered: number): Harness.Reply => ({ text: "", turns: 1, transcript: [{ role: "user", text: "p" }], steered })
  // the last prompt ends, having read up to 2: "a" and "b" were taken (the old `taken`), "c" stays
  const ended = Bookkeeping.servedPrompt(state, { ok: true, key: "p1", result: reply(2) }, { prompt: { p1: 1 }, compact: { c1: 1 } })
  assert.deepEqual(ended.steers, ["c"], `steering left: ${JSON.stringify(ended)}`)
  assert.equal("taken" in ended || "sinceCompact" in ended, false, `the old fields go once read: ${JSON.stringify(ended)}`)
  // the compaction open before keeps the old list and the exchange ended since
  const compacted = Bookkeeping.servedCompact(ended, { ok: true, key: "c1", result: "S" }, { prompt: {}, compact: { c1: 1 } })
  assert.deepEqual(compacted.history, [{ role: "summary", text: "S" }, { role: "user", text: "kept" }, { role: "user", text: "p" }])
  assert.equal("sinceCompacts" in compacted, false, `no list is left: ${JSON.stringify(compacted)}`)
}))

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
  yield* adv2
  yield* adv3
  yield* adv4
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
